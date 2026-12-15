/**
 * Administrator views (scenario 5, Part 1 figure 5): region health and replication,
 * row counts read from the replica, catalog copy state, latest orders without personal
 * data, catalog publication and the audit log. Uses the pb_admin database role, which
 * cannot read personal data (no buyer_private, no ship_to_* columns).
 */
import { REGIONS, REGION_CODES } from '../config.js';
import { nodeQuery, nodeTx, readTx, writerOf, readerOf, routerState, catalogTx, setWriter } from '../db/router.js';
import { healthEvents } from './health.js';
import { HttpError } from '../lib/http.js';
import { audit } from './audit.js';

const ADMIN = { role: 'admin' };
/** Previous xact_commit samples per node, for writes/s and reads/s. */
const samples = new Map();

/**
 * Computes transactions per second from pg_stat_database since the previous sample.
 * @param {string} nodeName node name
 * @param {number} xacts current xact_commit + xact_rollback
 * @returns {number|null} rate per second, or null on the first sample
 */
function ratePerSecond(nodeName, xacts) {
  const prev = samples.get(nodeName);
  const now = Date.now();
  samples.set(nodeName, { xacts, at: now });
  if (!prev || now - prev.at < 500) return prev?.rate ?? null;
  const rate = Math.max(0, Math.round(((xacts - prev.xacts) * 1000) / (now - prev.at) * 10) / 10);
  samples.get(nodeName).rate = rate;
  return rate;
}

/**
 * Reads basic statistics of a node (role, connections, transactions/s).
 * @param {string} nodeName node name
 * @returns {Promise<object>} {node, up, inRecovery, connections, maxConnections, tps, error?}
 */
async function nodeStats(nodeName) {
  try {
    const { rows: [r] } = await nodeQuery(nodeName,
      `SELECT pg_is_in_recovery() AS in_recovery,
              (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database())::int AS connections,
              current_setting('max_connections')::int AS max_connections,
              (SELECT xact_commit + xact_rollback FROM pg_stat_database WHERE datname = current_database())::bigint AS xacts,
              EXTRACT(EPOCH FROM now() - pg_last_xact_replay_timestamp())::float AS replay_age_s,
              current_setting('synchronous_standby_names') AS sync_names`,
      [], { label: `node stats ${nodeName}`, timeoutMs: 2000 });
    return {
      node: nodeName, up: true, inRecovery: r.in_recovery, connections: r.connections, maxConnections: r.max_connections,
      tps: ratePerSecond(nodeName, Number(r.xacts)), replayAgeS: r.replay_age_s, synchronousStandbyNames: r.sync_names,
    };
  } catch (err) {
    return { node: nodeName, up: false, error: err.message };
  }
}

/**
 * Reads streaming replication state from a region's writer (pg_stat_replication).
 * @param {string} region region code
 * @returns {Promise<Array<object>>} standbys with state, sync_state and lag
 */
async function replicationOf(region) {
  const { rows } = await nodeQuery(writerOf(region),
    `SELECT application_name, client_addr::text, state, sync_state,
            EXTRACT(EPOCH FROM replay_lag)::float AS replay_lag_s,
            pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::bigint AS lag_bytes
       FROM pg_stat_replication`, [], { label: 'pg_stat_replication', timeoutMs: 2000 });
  return rows;
}

/**
 * Reads the logical replication subscription state on a region's writer.
 * @param {string} region region code
 * @returns {Promise<object|null>} {name, enabled, workerRunning, lastMsgAgeS}
 */
async function subscriptionOf(region) {
  const { rows: [r] } = await nodeQuery(writerOf(region),
    `SELECT s.subname, s.subenabled, st.pid IS NOT NULL AS worker_running,
            EXTRACT(EPOCH FROM now() - st.last_msg_receipt_time)::float AS last_msg_age_s
       FROM pg_subscription s LEFT JOIN pg_stat_subscription st ON st.subid = s.oid AND st.relid IS NULL
      LIMIT 1`, [], { label: 'pg_stat_subscription', timeoutMs: 2000 });
  return r ? { name: r.subname, enabled: r.subenabled, workerRunning: r.worker_running, lastMsgAgeS: r.last_msg_age_s } : null;
}

/**
 * Summarises the health of one region for the "All regions" list.
 * @param {string} region region code
 * @param {object} writer writer node stats
 * @param {object} reader reader node stats
 * @param {Array<object>} replication pg_stat_replication rows
 * @returns {{status: string, label: string}} status code and text
 */
function healthOf(region, writer, reader, replication) {
  if (!writer.up && !reader.up) return { status: 'down', label: 'Region down' };
  if (!writer.up) return { status: 'degraded', label: 'Primary down' };
  if (!reader.up) return { status: 'degraded', label: 'Replica down' };
  const standby = replication[0];
  if (!standby) return { status: 'degraded', label: 'Not replicating' };
  const lag = standby.replay_lag_s ?? 0;
  if (lag >= 1) return { status: 'lag', label: `Lag ${Math.round(lag)} s` };
  if (standby.sync_state !== 'sync') return { status: 'lag', label: 'Async' };
  return { status: 'healthy', label: 'Healthy' };
}

/**
 * Overview of all regions plus the catalog master.
 * @returns {Promise<object>} {regions: [...], catalog: {...}}
 */
export async function regionsOverview() {
  const catalogPromise = nodeQuery('catalog', 'SELECT max(version) AS version, max(version_id) AS version_id FROM catalog_version', [],
    { label: 'catalog master version', timeoutMs: 2000 }).then((r) => ({ up: true, ...r.rows[0] })).catch((err) => ({ up: false, error: err.message }));
  const regions = await Promise.all(REGION_CODES.map(async (region) => {
    const [writer, reader] = await Promise.all([nodeStats(writerOf(region)), nodeStats(readerOf(region))]);
    let replication = [];
    let catalogVersion = null;
    if (writer.up) {
      replication = await replicationOf(region).catch(() => []);
      catalogVersion = await nodeQuery(writerOf(region), 'SELECT max(version) AS v FROM catalog_version', [], { timeoutMs: 2000 })
        .then((r) => r.rows[0].v).catch(() => null);
    }
    return {
      region, name: REGIONS[region].name, countries: REGIONS[region].countries,
      writer, reader, replication, catalogVersion, health: healthOf(region, writer, reader, replication),
    };
  }));
  const catalog = await catalogPromise;
  const upToDate = regions.filter((r) => catalog.version && r.catalogVersion === catalog.version).length;
  return { regions, catalog: { ...catalog, regionsUpToDate: upToDate }, router: routerState().writers, events: healthEvents().slice(0, 15) };
}

/**
 * Detailed view of one region. Counts and latest orders are read from the replica.
 * The switch is written to the audit log.
 * @param {object} user token payload (admin)
 * @param {string} region region code
 * @param {string|null} from previously viewed region
 * @returns {Promise<object>} region details
 */
export async function regionDetail(user, region, from) {
  if (!REGIONS[region]) throw new HttpError(404, 'Unknown region');
  try {
    await audit(region, user, 'admin.region_switch', { from: from || null, to: region });
  } catch {
    // Region unreachable: record the switch in the admin's home region instead.
    await audit(user.region, user, 'admin.region_switch', { from: from || null, to: region, note: 'target region unreachable' }).catch(() => {});
  }
  const [writer, reader] = await Promise.all([nodeStats(writerOf(region)), nodeStats(readerOf(region))]);
  const [replication, subscription] = await Promise.all([
    writer.up ? replicationOf(region).catch(() => []) : [],
    writer.up ? subscriptionOf(region).catch(() => null) : null,
  ]);
  let data = null;
  let orders = [];
  let readFrom = null;
  try {
    const out = await readTx(region, ADMIN, 'region data (counts, catalog copy, latest orders)', async (c) => {
      const { rows: [counts] } = await c.query(
        `SELECT (SELECT count(*) FROM buyer)::int AS buyers,
                (SELECT count(*) FROM seller)::int AS sellers,
                (SELECT count(*) FROM listing)::int AS listings,
                (SELECT count(*) FROM customer_order WHERE created_at > now() - interval '30 days')::int AS orders_30d,
                (SELECT count(*) FROM seller_order WHERE created_at > now() - interval '30 days')::int AS seller_orders_30d,
                (SELECT count(*) FROM part)::int AS parts,
                (SELECT count(*) FROM vehicle_model)::int AS models,
                (SELECT max(version) FROM catalog_version) AS catalog_version,
                (SELECT max(published_at) FROM catalog_version) AS catalog_published_at,
                inet_server_addr()::text AS server_addr`);
      const { rows: latest } = await c.query(
        `SELECT o.order_id, o.status, o.currency, o.total_amount, o.seller_count, o.seller_regions, o.created_at,
                b.type AS buyer_type, b.country AS buyer_country, o.buyer_id
           FROM customer_order o JOIN buyer b ON b.buyer_id = o.buyer_id
          ORDER BY o.created_at DESC LIMIT 12`);
      return { counts, latest };
    }, { dbRole: 'admin' });
    data = out.counts;
    // Pseudonymous labels only, e.g. "Shop #FI-00872" (no names, no addresses).
    orders = out.latest.map((o) => ({
      ...o, buyer_country: o.buyer_country.trim(),
      buyer_label: `${o.buyer_type === 'workshop' ? 'Shop' : 'Buyer'} #${region}-${String(o.buyer_id % 100000).padStart(5, '0')}`,
      buyer_id: undefined,
    }));
  } catch (err) {
    data = { error: err.message };
  }
  readFrom = reader.up ? readerOf(region) : writerOf(region);
  return { region, name: REGIONS[region].name, countries: REGIONS[region].countries, writer, reader, replication, subscription, data, orders, readFrom };
}

/**
 * Publishes a new catalog version on the master and waits until every region's copy has
 * it (logical replication), reporting how long each region took.
 * @param {object} user token payload (admin)
 * @param {string} [note] description of the change
 * @returns {Promise<object>} {version, arrivals: [{region, ms|null}]}
 */
export async function publishCatalog(user, note) {
  const version = await catalogTx('INSERT catalog_version (master)', async (c) => {
    const { rows: [v] } = await c.query(
      `INSERT INTO catalog_version (version_id, version, note, part_count, model_count)
       SELECT COALESCE(max(version_id), 0) + 1,
              to_char(now(), 'YYYY-MM-DD') || '.' || (count(*) FILTER (WHERE version LIKE to_char(now(), 'YYYY-MM-DD') || '.%') + 1),
              $1, (SELECT count(*) FROM part), (SELECT count(*) FROM vehicle_model)
         FROM catalog_version
       RETURNING version_id, version, published_at`, [note || 'Catalog update']);
    await c.query('UPDATE fx_rate SET updated_at = now()');
    return v;
  }, { dbRole: 'admin' });
  const started = Date.now();
  const arrivals = await Promise.all(REGION_CODES.map(async (region) => {
    while (Date.now() - started < 10000) {
      try {
        const { rows: [r] } = await nodeQuery(writerOf(region), 'SELECT max(version_id) AS v FROM catalog_version', [], { timeoutMs: 1000 });
        if (r.v >= version.version_id) return { region, ms: Date.now() - started };
      } catch { /* region down: keep trying until the timeout */ }
      await new Promise((res) => setTimeout(res, 100));
    }
    return { region, ms: null };
  }));
  await audit(user.region, user, 'admin.catalog_publish', { version: version.version }).catch(() => {});
  return { version, arrivals };
}

/**
 * Reads the latest audit entries from every region.
 * @param {number} [limit=200] maximum rows in total
 * @returns {Promise<object>} {entries, unreachable}
 */
export async function auditLog(limit = 200) {
  const unreachable = [];
  const parts = await Promise.all(REGION_CODES.map(async (region) => {
    try {
      return await readTx(region, ADMIN, 'audit_log', async (c) => {
        const { rows } = await c.query('SELECT * FROM audit_log ORDER BY at DESC LIMIT $1', [limit]);
        return rows.map((r) => ({ ...r, stored_in: region }));
      }, { dbRole: 'admin' });
    } catch {
      unreachable.push(region);
      return [];
    }
  }));
  const entries = parts.flat().sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, limit);
  return { entries, unreachable };
}

/**
 * Lists the stock rows locked by each prepared transaction in a region (rows whose
 * current version has the prepared transaction as xmax).
 * @param {string} region region code
 * @returns {Promise<Array<object>>} [{gid, listing_id, title, quantity}]
 */
export async function lockedStock(region) {
  return nodeTx(writerOf(region), ADMIN, 'stock rows locked by prepared transactions', async (c) => {
    const { rows } = await c.query(
      `SELECT p.gid, s.listing_id, l.title, s.quantity
         FROM pg_prepared_xacts p
         JOIN stock s ON s.xmax = p.transaction
         JOIN listing l ON l.listing_id = s.listing_id
        WHERE p.gid LIKE 'pb:%'`);
    return rows;
  }, { dbRole: 'admin' });
}

/**
 * Manual failover (Part 1 section 12.1): promotes a region's replica to primary with
 * pg_promote(). Refused while the primary still answers, to avoid split brain. After the
 * promotion the new primary has no standby, so synchronous_standby_names is cleared, and
 * the router sends the region's writes to it.
 * @param {object} user token payload (admin)
 * @param {string} region region code
 * @returns {Promise<object>} {region, promoted, writer}
 */
export async function promoteReplica(user, region) {
  if (!REGIONS[region]) throw new HttpError(404, 'Unknown region');
  const lc = region.toLowerCase();
  const primary = `${lc}-primary`;
  const replica = `${lc}-replica`;
  if (writerOf(region) === replica) throw new HttpError(409, `${replica} has already been promoted`);
  const primaryAlive = await nodeQuery(primary, 'SELECT 1', [], { label: `probe ${primary}`, timeoutMs: 2000 }).then(() => true).catch(() => false);
  if (primaryAlive) {
    throw new HttpError(409, `${primary} is still reachable. Promotion refused to avoid two primaries (split brain). Stop the primary first.`);
  }
  await nodeQuery(replica, 'SELECT pg_promote(true, 30)', [], { label: `pg_promote() on ${replica}`, timeoutMs: 35000 });
  await nodeQuery(replica, "ALTER SYSTEM SET synchronous_standby_names = ''", [], { label: 'clear synchronous_standby_names', timeoutMs: 3000 });
  await nodeQuery(replica, 'SELECT pg_reload_conf()', [], { timeoutMs: 3000 });
  setWriter(region, replica);
  await audit(region, user, 'admin.promote_replica', { region, newPrimary: replica, oldPrimary: primary }).catch(() => {});
  return { region, promoted: replica, writer: replica };
}

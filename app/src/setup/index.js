/**
 * One-shot setup job (docker compose service `setup`). Idempotent: safe to run again.
 *
 * 1. Waits until all 9 database servers answer.
 * 2. Switches each regional primary to synchronous replication once its replica is
 *    streaming (doing this earlier would make every commit hang).
 * 3. Seeds the catalog master (if empty).
 * 4. Creates the logical replication subscription catalog_sub_<region> in each primary.
 * 5. Seeds each region (if empty).
 * 6. Waits until every subscription has copied the catalog and prints the gate checks.
 */
import { NODES, REGION_CODES, CATALOG_FROM_REGIONS, CATALOG_REPL_PASSWORD, DB_NAME } from '../config.js';
import { nodeQuery, closeAll } from '../db/router.js';
import { generateAll, seedCatalog, seedRegion } from '../seed/index.js';

/**
 * Prints a setup log line.
 * @param {...*} args values to print
 * @returns {void}
 */
const log = (...args) => console.log('[setup]', ...args);
/**
 * Waits for the given time.
 * @param {number} ms milliseconds
 * @returns {Promise<void>} resolves after the delay
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs a superuser statement on a node (setup is the only place that uses postgres).
 * @param {string} node node name
 * @param {string} sql SQL text
 * @param {Array} [params] parameters
 * @returns {Promise<Array<object>>} result rows
 */
async function su(node, sql, params = []) {
  const res = await nodeQuery(node, sql, params, { dbRole: 'superuser' });
  return res.rows;
}

/**
 * Retries a check until it returns a truthy value or the time runs out.
 * @param {string} what description for the log
 * @param {Function} check async () => value
 * @param {number} [timeoutMs=300000] maximum wait
 * @returns {Promise<*>} the check's value
 */
async function waitFor(what, check, timeoutMs = 300000) {
  const until = Date.now() + timeoutMs;
  let lastError;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}${lastError ? `: ${lastError.message}` : ''}`);
    await sleep(1000);
  }
}

/**
 * Enables synchronous replication on a region's primary once its replica streams.
 * @param {string} region region code
 * @returns {Promise<void>}
 */
async function enableSyncReplication(region) {
  const lc = region.toLowerCase();
  const primary = `${lc}-primary`;
  const standby = `${lc}_replica`;
  await waitFor(`${standby} streaming`, async () => {
    const rows = await su(primary, "SELECT 1 FROM pg_stat_replication WHERE application_name = $1 AND state = 'streaming'", [standby]);
    return rows.length > 0;
  });
  const [{ current }] = await su(primary, "SELECT current_setting('synchronous_standby_names') AS current");
  const wanted = `FIRST 1 (${standby})`;
  if (current !== wanted) {
    await su(primary, `ALTER SYSTEM SET synchronous_standby_names = '${wanted}'`);
    await su(primary, 'SELECT pg_reload_conf()');
    log(`${region}: synchronous_standby_names = '${wanted}'`);
  } else {
    log(`${region}: already synchronous`);
  }
}

/**
 * Creates the catalog subscription in a region's primary if it does not exist yet.
 * CREATE SUBSCRIPTION cannot run inside a transaction block, so it is a single statement.
 * @param {string} region region code
 * @returns {Promise<void>}
 */
async function ensureSubscription(region) {
  const name = `catalog_sub_${region.toLowerCase()}`;
  const primary = `${region.toLowerCase()}-primary`;
  const exists = await su(primary, 'SELECT 1 FROM pg_subscription WHERE subname = $1', [name]);
  if (exists.length > 0) {
    log(`${region}: subscription ${name} exists`);
    return;
  }
  const conn = `host=${CATALOG_FROM_REGIONS.host} port=${CATALOG_FROM_REGIONS.port} dbname=${DB_NAME} user=catalog_repl password=${CATALOG_REPL_PASSWORD}`;
  await su(primary, `CREATE SUBSCRIPTION ${name} CONNECTION '${conn}' PUBLICATION catalog_pub`);
  log(`${region}: created subscription ${name}`);
}

/**
 * Main setup flow.
 * @returns {Promise<void>}
 */
async function main() {
  log('waiting for database servers');
  await Promise.all(Object.keys(NODES).map((node) => waitFor(node, async () => (await su(node, 'SELECT 1 AS ok')).length > 0)));
  log('all 9 servers answer');

  for (const region of REGION_CODES) await enableSyncReplication(region);

  let generated = null;
  /**
   * Generates the mock data once (lazily, only if something needs seeding).
   * @returns {object} generated data
   */
  const generate = () => {
    if (!generated) {
      log('generating mock data (seeded PRNG)');
      generated = generateAll();
    }
    return generated;
  };

  const [{ n: catalogVersions }] = await su('catalog', 'SELECT count(*)::int AS n FROM catalog_version');
  if (catalogVersions === 0) {
    const counts = await seedCatalog(generate().catalogTables);
    log('catalog seeded', counts);
  } else {
    log('catalog already seeded');
  }

  for (const region of REGION_CODES) await ensureSubscription(region);

  for (const region of REGION_CODES) {
    const primary = `${region.toLowerCase()}-primary`;
    const [{ n }] = await su(primary, 'SELECT count(*)::int AS n FROM seller');
    if (n > 0) {
      log(`${region}: already seeded (${n} sellers)`);
      continue;
    }
    const g = generate();
    const counts = await seedRegion(region, g.regions[region], g.maxIds[region]);
    log(`${region}: seeded`, counts);
  }

  const [{ parts }] = await su('catalog', 'SELECT count(*)::int AS parts FROM part');
  for (const region of REGION_CODES) {
    const primary = `${region.toLowerCase()}-primary`;
    await waitFor(`${region} catalog copy`, async () => {
      const [row] = await su(primary, `SELECT (SELECT count(*) FROM pg_subscription_rel WHERE srsubstate <> 'r')::int AS syncing,
                                              (SELECT count(*) FROM part)::int AS parts`);
      return row.syncing === 0 && row.parts === parts;
    }, 180000);
  }
  log(`catalog copied to all regions (${parts} parts each)`);

  for (const region of REGION_CODES) {
    const primary = `${region.toLowerCase()}-primary`;
    const rep = await su(primary, 'SELECT application_name, state, sync_state FROM pg_stat_replication');
    const [counts] = await su(`${region.toLowerCase()}-replica`, `SELECT (SELECT count(*) FROM part)::int AS parts,
      (SELECT count(*) FROM listing)::int AS listings, (SELECT count(*) FROM customer_order)::int AS orders`);
    log(`${region}: replication ${rep.map((r) => `${r.application_name}=${r.state}/${r.sync_state}`).join(', ')}; replica sees`, counts);
  }
  log('done');
}

main()
  .then(() => closeAll())
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error('[setup] failed:', err);
    await closeAll();
    process.exit(1);
  });

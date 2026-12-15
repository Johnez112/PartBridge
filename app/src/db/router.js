/**
 * Regional database router (Part 1 section 6.1). The only module that creates pg pools.
 *
 * - readTx(region, ...)  reads from the region's replica, falls back to the writer node
 *   when the replica is unreachable, and routes a user's reads to the writer for 5 s
 *   after that user wrote to the region (read-your-writes).
 * - writeTx(region, ...) writes to the region's writer node (the primary, or the replica
 *   after it has been promoted).
 * - Every transaction sets app.role / app.user_id / app.buyer_id / app.seller_id with
 *   set_config(..., true) so that row-level security knows who is asking.
 * - Every transaction is recorded in the request's trace (AsyncLocalStorage), which the
 *   API returns and the frontend shows in the "Database activity" panel.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';
import { NODES, DB_NAME, DB_ROLES, REGION_CODES } from '../config.js';

// int8 -> Number (ids stay below 2^53), numeric -> Number (prices).
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

const SYNC_COMMIT_LEVELS = new Set(['on', 'off', 'local', 'remote_write', 'remote_apply']);
const READ_YOUR_WRITES_MS = 5000;

const pools = new Map();
const traceStore = new AsyncLocalStorage();

/** Runtime state per node: reachability and whether it is in recovery (a standby). */
const nodeState = Object.fromEntries(
  Object.keys(NODES).map((name) => [name, { up: null, inRecovery: null, lastOkAt: null, lastError: null, downSince: null }]),
);

/** Current writer node per region. Starts as the primary; changed by detectWriters() or promotion. */
const writers = Object.fromEntries(REGION_CODES.map((code) => [code, `${code.toLowerCase()}-primary`]));

/** userKey -> { region -> timestamp of last write } for read-your-writes. */
const recentWrites = new Map();

/**
 * Returns (and lazily creates) the pg pool for a node and database role.
 * @param {string} nodeName node name, e.g. 'fi-replica'
 * @param {'app'|'admin'|'superuser'} dbRole database login role
 * @returns {pg.Pool} connection pool
 */
export function getPool(nodeName, dbRole = 'app') {
  const key = `${nodeName}:${dbRole}`;
  let pool = pools.get(key);
  if (!pool) {
    const node = NODES[nodeName];
    if (!node) throw new Error(`unknown node ${nodeName}`);
    const creds = DB_ROLES[dbRole];
    pool = new pg.Pool({
      host: node.host,
      port: node.port,
      database: DB_NAME,
      user: creds.user,
      password: creds.password,
      max: dbRole === 'superuser' ? 3 : 10,
      connectionTimeoutMillis: 2000,
      idleTimeoutMillis: 30000,
      application_name: `partbridge-${dbRole}`,
    });
    // An idle client losing its connection (node stopped) must not crash the process.
    pool.on('error', (err) => markNode(nodeName, false, err));
    pools.set(key, pool);
  }
  return pool;
}

/**
 * Records the result of contacting a node (used by the router and the health monitor).
 * @param {string} nodeName node name
 * @param {boolean} ok whether the node answered
 * @param {Error} [err] error when it did not
 * @returns {void}
 */
export function markNode(nodeName, ok, err) {
  const s = nodeState[nodeName];
  if (!s) return;
  if (ok) {
    s.up = true;
    s.lastOkAt = Date.now();
    s.lastError = null;
    s.downSince = null;
  } else {
    if (s.up !== false) s.downSince = Date.now();
    s.up = false;
    s.lastError = err ? err.message : 'unreachable';
  }
}

/**
 * Updates whether a node is in recovery (standby) according to pg_is_in_recovery().
 * @param {string} nodeName node name
 * @param {boolean} inRecovery value of pg_is_in_recovery()
 * @returns {void}
 */
export function setInRecovery(nodeName, inRecovery) {
  if (nodeState[nodeName]) nodeState[nodeName].inRecovery = inRecovery;
}

/**
 * Returns a snapshot of the router's view of every node.
 * @returns {object} node name -> state, plus the current writer per region
 */
export function routerState() {
  return { nodes: structuredClone(nodeState), writers: { ...writers } };
}

/**
 * Tells whether both nodes of a region are known to be unreachable (router or health
 * monitor saw them fail and nothing has answered since).
 * @param {string} region region code
 * @returns {boolean} true when the whole region is down
 */
export function regionKnownDown(region) {
  const lc = region.toLowerCase();
  return nodeState[`${lc}-primary`].up === false && nodeState[`${lc}-replica`].up === false;
}

/**
 * Returns the node that currently accepts writes in a region.
 * @param {string} region region code
 * @returns {string} node name
 */
export function writerOf(region) {
  return writers[region];
}

/**
 * Returns the node used for reads in a region (the standby that is not the writer).
 * @param {string} region region code
 * @returns {string} node name
 */
export function readerOf(region) {
  const lc = region.toLowerCase();
  const writer = writers[region];
  return writer === `${lc}-primary` ? `${lc}-replica` : `${lc}-primary`;
}

/**
 * Makes a node the writer of its region (after promotion or at startup detection).
 * @param {string} region region code
 * @param {string} nodeName node that is not in recovery
 * @returns {void}
 */
export function setWriter(region, nodeName) {
  writers[region] = nodeName;
}

/**
 * On startup: for every region, checks which node is not in recovery and uses it as the
 * writer (a replica may have been promoted before the app restarted).
 * @returns {Promise<object>} region -> writer node name
 */
export async function detectWriters() {
  await Promise.all(REGION_CODES.map(async (region) => {
    const lc = region.toLowerCase();
    // Check the replica first: if it is not in recovery it has been promoted, and it stays
    // the writer even if the old primary is running again (avoids split brain).
    for (const nodeName of [`${lc}-replica`, `${lc}-primary`]) {
      try {
        const { rows } = await getPool(nodeName, 'admin').query('SELECT pg_is_in_recovery() AS r');
        markNode(nodeName, true);
        setInRecovery(nodeName, rows[0].r);
        if (!rows[0].r) {
          writers[region] = nodeName;
          break;
        }
      } catch (err) {
        markNode(nodeName, false, err);
      }
    }
  }));
  return { ...writers };
}

// ------------------------------------------------------------------ tracing

/**
 * Runs a function with a fresh trace collector (one per API request).
 * @param {Function} fn async function to run
 * @returns {Promise<*>} the function's result
 */
export function runWithTrace(fn) {
  return traceStore.run({ entries: [] }, fn);
}

/**
 * Returns the trace entries collected so far in the current request.
 * @returns {Array<object>} [{region, node, role, op, ms, note}]
 */
export function currentTrace() {
  return traceStore.getStore()?.entries ?? [];
}

/**
 * Adds an entry to the current request's trace (no-op outside a request).
 * @param {object} entry {region, node, role, op, ms, note}
 * @returns {void}
 */
export function addTrace(entry) {
  const store = traceStore.getStore();
  if (store) store.entries.push({ at: Date.now(), ...entry });
}

/**
 * Describes a node's role for the trace: primary/replica/catalog, or 'promoted' for a
 * replica that has become the writer.
 * @param {string} nodeName node name
 * @returns {string} role label
 */
function roleLabel(nodeName) {
  const node = NODES[nodeName];
  if (node.kind === 'replica' && writers[node.region] === nodeName) return 'promoted';
  return node.kind;
}

// ------------------------------------------------------------------ transactions

/**
 * Builds the set_config statement that tells row-level security who is asking.
 * @param {object} ctx {role, userId, buyerId, sellerId}
 * @returns {{text: string, values: string[]}} parameterised query
 */
function contextQuery(ctx = {}) {
  return {
    text: `SELECT set_config('app.role', $1, true), set_config('app.user_id', $2, true),
                  set_config('app.buyer_id', $3, true), set_config('app.seller_id', $4, true)`,
    values: [ctx.role ?? '', String(ctx.userId ?? ''), String(ctx.buyerId ?? ''), String(ctx.sellerId ?? '')],
  };
}

/**
 * Runs fn inside BEGIN/COMMIT on one node, with the RLS context set and an optional
 * synchronous_commit level. Rolls back on error. Records a trace entry.
 * @param {string} nodeName node to use
 * @param {object} ctx RLS context {role, userId, buyerId, sellerId}
 * @param {string} label operation name shown in the trace
 * @param {Function} fn async (client) => result
 * @param {object} [opts] {dbRole, syncCommit, note, lockTimeout}
 * @returns {Promise<*>} fn's result
 */
export async function nodeTx(nodeName, ctx, label, fn, opts = {}) {
  const { dbRole = 'app', syncCommit, note, lockTimeout } = opts;
  const node = NODES[nodeName];
  const started = performance.now();
  let client;
  let broken = false;
  try {
    client = await getPool(nodeName, dbRole).connect();
  } catch (err) {
    markNode(nodeName, false, err);
    addTrace({ region: node.region, node: nodeName, role: roleLabel(nodeName), op: label, ms: Math.round(performance.now() - started), note: `unreachable: ${err.message}`, error: true });
    err.nodeUnreachable = true;
    throw err;
  }
  try {
    await client.query('BEGIN');
    await client.query(contextQuery(ctx));
    if (syncCommit) {
      if (!SYNC_COMMIT_LEVELS.has(syncCommit)) throw new Error(`bad synchronous_commit ${syncCommit}`);
      await client.query(`SET LOCAL synchronous_commit = ${syncCommit}`);
    }
    if (lockTimeout) await client.query(`SET LOCAL lock_timeout = '${Number(lockTimeout)}ms'`);
    const result = await fn(client);
    await client.query('COMMIT');
    markNode(nodeName, true);
    addTrace({
      region: node.region, node: nodeName, role: roleLabel(nodeName), op: label,
      ms: Math.round(performance.now() - started),
      note: [note, syncCommit ? `synchronous_commit=${syncCommit}` : null].filter(Boolean).join(' · ') || undefined,
    });
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { /* connection may be gone */ }
    if (isConnectionError(err)) {
      broken = true;
      markNode(nodeName, false, err);
      err.nodeUnreachable = true;
    }
    addTrace({ region: node.region, node: nodeName, role: roleLabel(nodeName), op: label, ms: Math.round(performance.now() - started), note: `error: ${err.message}`, error: true });
    throw err;
  } finally {
    client.release(broken);
  }
}

/**
 * Tells whether an error means the node itself is unreachable (as opposed to an SQL error).
 * @param {Error} err error thrown by pg
 * @returns {boolean} true for network / shutdown errors
 */
export function isConnectionError(err) {
  if (!err) return false;
  const codes = ['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'EHOSTUNREACH', '57P01', '57P02', '57P03', '08006', '08001', '08003'];
  return codes.includes(err.code) || /timeout exceeded when trying to connect|Connection terminated/i.test(err.message);
}

/**
 * Key that identifies a user for read-your-writes tracking.
 * @param {object} ctx RLS context
 * @returns {string|null} key or null for anonymous/system calls
 */
function userKey(ctx) {
  return ctx?.userId ? String(ctx.userId) : null;
}

/**
 * Remembers that a user just wrote to a region, so their reads go to the writer for 5 s.
 * @param {object} ctx RLS context
 * @param {string} region region code
 * @returns {void}
 */
export function noteWrite(ctx, region) {
  const key = userKey(ctx);
  if (!key) return;
  const regions = recentWrites.get(key) || {};
  regions[region] = Date.now();
  recentWrites.set(key, regions);
}

/**
 * Tells whether a user's reads in a region must go to the writer (read-your-writes).
 * @param {object} ctx RLS context
 * @param {string} region region code
 * @returns {boolean} true within 5 s of the user's last write there
 */
function mustReadWriter(ctx, region) {
  const key = userKey(ctx);
  const at = key && recentWrites.get(key)?.[region];
  return Boolean(at && Date.now() - at < READ_YOUR_WRITES_MS);
}

/**
 * Read transaction in a region: replica first, writer as fallback.
 * @param {string} region region code
 * @param {object} ctx RLS context
 * @param {string} label operation name for the trace
 * @param {Function} fn async (client) => result
 * @param {object} [opts] {dbRole, preferWriter}
 * @returns {Promise<*>} fn's result
 */
export async function readTx(region, ctx, label, fn, opts = {}) {
  const reader = readerOf(region);
  const writer = writerOf(region);
  if (opts.preferWriter || mustReadWriter(ctx, region)) {
    return nodeTx(writer, ctx, label, fn, { ...opts, note: 'read-your-writes: reading the writer' });
  }
  if (nodeState[reader].up === false) {
    // Known to be down (router or health monitor): go straight to the writer.
    return nodeTx(writer, ctx, label, fn, { ...opts, note: `${reader} down, read from ${writer}` });
  }
  try {
    return await nodeTx(reader, ctx, label, fn, opts);
  } catch (err) {
    if (!err.nodeUnreachable) throw err;
    return nodeTx(writer, ctx, label, fn, { ...opts, note: `${reader} unreachable, fell back to ${writer}` });
  }
}

/**
 * Write transaction in a region, on the writer node.
 * @param {string} region region code
 * @param {object} ctx RLS context
 * @param {string} label operation name for the trace
 * @param {Function} fn async (client) => result
 * @param {object} [opts] {dbRole, syncCommit ('on' | 'remote_apply' | 'local' ...), lockTimeout}
 * @returns {Promise<*>} fn's result
 */
export async function writeTx(region, ctx, label, fn, opts = {}) {
  const result = await nodeTx(writerOf(region), ctx, label, fn, opts);
  noteWrite(ctx, region);
  return result;
}

/**
 * Transaction on the catalog master.
 * @param {string} label operation name for the trace
 * @param {Function} fn async (client) => result
 * @param {object} [opts] {dbRole}
 * @returns {Promise<*>} fn's result
 */
export function catalogTx(label, fn, opts = {}) {
  return nodeTx('catalog', {}, label, fn, opts);
}

/**
 * Runs a single statement on a node outside an explicit transaction (needed for
 * statements such as CREATE SUBSCRIPTION or ALTER SYSTEM). Records a trace entry.
 * @param {string} nodeName node name
 * @param {string} text SQL
 * @param {Array} [values] parameters
 * @param {object} [opts] {dbRole, label, timeoutMs}
 * @returns {Promise<pg.QueryResult>} query result
 */
export async function nodeQuery(nodeName, text, values = [], opts = {}) {
  const { dbRole = 'admin', label, timeoutMs } = opts;
  const node = NODES[nodeName];
  const started = performance.now();
  try {
    const query = getPool(nodeName, dbRole).query(text, values);
    const result = timeoutMs ? await withTimeout(query, timeoutMs, `${nodeName} did not answer in ${timeoutMs} ms`) : await query;
    markNode(nodeName, true);
    if (label) addTrace({ region: node.region, node: nodeName, role: roleLabel(nodeName), op: label, ms: Math.round(performance.now() - started) });
    return result;
  } catch (err) {
    if (isConnectionError(err) || err.timeout) markNode(nodeName, false, err);
    if (label) addTrace({ region: node.region, node: nodeName, role: roleLabel(nodeName), op: label, ms: Math.round(performance.now() - started), note: `error: ${err.message}`, error: true });
    throw err;
  }
}

/**
 * Rejects if a promise does not settle within the given time.
 * @param {Promise} promise promise to wait for
 * @param {number} ms timeout in milliseconds
 * @param {string} message error message on timeout
 * @returns {Promise<*>} the promise's value
 */
export function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(message);
      err.timeout = true;
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Closes every pool (used by scripts and the setup job before exiting).
 * @returns {Promise<void>}
 */
export async function closeAll() {
  await Promise.all([...pools.values()].map((p) => p.end().catch(() => {})));
  pools.clear();
}

// ------------------------------------------------------------------ two-phase commit branches

const GID_PATTERN = /^pb:[A-Z]{2}:\d+:[A-Z]{2}$/;

/**
 * Opens a 2PC branch: a transaction on a region's writer that is left open until the
 * coordinator calls prepare() (PREPARE TRANSACTION) or rollback().
 * @param {string} region participant region
 * @param {object} ctx RLS context (normally role 'system')
 * @param {string} label description for the trace
 * @param {object} [opts] {syncCommit, lockTimeout}
 * @returns {Promise<object>} {client, region, nodeName, step(label, fn), prepare(gid), rollback()}
 */
export async function openBranch(region, ctx, label, opts = {}) {
  const nodeName = writerOf(region);
  const node = NODES[nodeName];
  const started = performance.now();
  let client;
  try {
    client = await getPool(nodeName, 'app').connect();
    await client.query('BEGIN');
    await client.query(contextQuery(ctx));
    if (opts.syncCommit) {
      if (!SYNC_COMMIT_LEVELS.has(opts.syncCommit)) throw new Error(`bad synchronous_commit ${opts.syncCommit}`);
      await client.query(`SET LOCAL synchronous_commit = ${opts.syncCommit}`);
    }
    if (opts.lockTimeout) await client.query(`SET LOCAL lock_timeout = '${Number(opts.lockTimeout)}ms'`);
  } catch (err) {
    if (client) client.release(true);
    if (isConnectionError(err) || !client) {
      markNode(nodeName, false, err);
      err.nodeUnreachable = true;
    }
    addTrace({ region, node: nodeName, role: roleLabel(nodeName), op: `BEGIN ${label}`, ms: Math.round(performance.now() - started), note: `error: ${err.message}`, error: true });
    throw err;
  }
  markNode(nodeName, true);
  addTrace({ region, node: nodeName, role: roleLabel(nodeName), op: `BEGIN ${label}`, ms: Math.round(performance.now() - started), note: opts.lockTimeout ? `lock_timeout=${opts.lockTimeout}ms` : undefined });
  let finished = false;

  return {
    client,
    region,
    nodeName,
    /**
     * Runs one step inside the branch and records it in the trace.
     * @param {string} stepLabel description
     * @param {Function} fn async (client) => result
     * @returns {Promise<*>} fn's result
     */
    async step(stepLabel, fn) {
      const t = performance.now();
      try {
        const out = await fn(client);
        addTrace({ region, node: nodeName, role: roleLabel(nodeName), op: stepLabel, ms: Math.round(performance.now() - t) });
        return out;
      } catch (err) {
        addTrace({ region, node: nodeName, role: roleLabel(nodeName), op: stepLabel, ms: Math.round(performance.now() - t), note: `error: ${err.message}`, error: true });
        throw err;
      }
    },
    /**
     * Ends the branch with PREPARE TRANSACTION. The prepared transaction survives the
     * connection, so the connection goes back to the pool.
     * @param {string} gid global transaction id 'pb:<coord>:<txid>:<participant>'
     * @returns {Promise<void>}
     */
    async prepare(gid) {
      if (!GID_PATTERN.test(gid)) throw new Error(`invalid gid ${gid}`);
      const t = performance.now();
      try {
        // PREPARE TRANSACTION takes no parameters; the gid is built by server code only.
        await client.query(`PREPARE TRANSACTION '${gid}'`);
        finished = true;
        client.release();
        addTrace({ region, node: nodeName, role: roleLabel(nodeName), op: `PREPARE TRANSACTION '${gid}'`, ms: Math.round(performance.now() - t), note: 'vote: yes', twopc: 'prepare' });
      } catch (err) {
        finished = true;
        client.release(isConnectionError(err));
        addTrace({ region, node: nodeName, role: roleLabel(nodeName), op: `PREPARE TRANSACTION '${gid}'`, ms: Math.round(performance.now() - t), note: `vote: no (${err.message})`, error: true });
        throw err;
      }
    },
    /**
     * Rolls back the branch if it has not been prepared yet.
     * @returns {Promise<void>}
     */
    async rollback() {
      if (finished) return;
      finished = true;
      let broken = false;
      try { await client.query('ROLLBACK'); } catch { broken = true; }
      client.release(broken);
      addTrace({ region, node: nodeName, role: roleLabel(nodeName), op: 'ROLLBACK (branch not prepared)', ms: 0 });
    },
  };
}

/**
 * Finishes a prepared transaction with COMMIT PREPARED or ROLLBACK PREPARED on the
 * region's writer. Must run as pb_app, the role that prepared it.
 * @param {string} region participant region
 * @param {string} gid global transaction id
 * @param {boolean} commit true = COMMIT PREPARED, false = ROLLBACK PREPARED
 * @param {string} [note] extra trace note
 * @returns {Promise<void>}
 */
export async function finishPrepared(region, gid, commit, note) {
  if (!GID_PATTERN.test(gid)) throw new Error(`invalid gid ${gid}`);
  const nodeName = writerOf(region);
  const started = performance.now();
  const op = `${commit ? 'COMMIT' : 'ROLLBACK'} PREPARED '${gid}'`;
  try {
    await getPool(nodeName, 'app').query(op);
    markNode(nodeName, true);
    addTrace({ region, node: nodeName, role: roleLabel(nodeName), op, ms: Math.round(performance.now() - started), note, twopc: commit ? 'commit' : 'rollback' });
  } catch (err) {
    if (isConnectionError(err)) markNode(nodeName, false, err);
    addTrace({ region, node: nodeName, role: roleLabel(nodeName), op, ms: Math.round(performance.now() - started), note: `error: ${err.message}`, error: true });
    throw err;
  }
}

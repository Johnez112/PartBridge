/**
 * Health monitor (Part 1 section 12.1, requirement R4).
 *
 * Every 3 s every node is probed and the router's view of the cluster is updated, so
 * reads skip unreachable replicas. When a region's replica has been unreachable for more
 * than 10 s, its primary is switched to asynchronous replication
 * (synchronous_standby_names = '') so that commits stop waiting for the missing standby.
 * When the replica streams again, synchronous mode is restored.
 *
 * The monitor never promotes a replica by itself; failover is a manual admin action
 * (POST /api/admin/regions/:code/promote). In production Patroni + etcd do this.
 */
import { NODES, REGION_CODES } from '../config.js';
import { nodeQuery, markNode, setInRecovery, routerState, writerOf, setWriter } from '../db/router.js';

const PROBE_MS = 3000;
const ASYNC_AFTER_MS = 10000;
const MAX_EVENTS = 50;

/** Recent health events shown in the admin view. */
const events = [];
/** Regions that the monitor switched to asynchronous mode (so it knows to switch back). */
const switchedToAsync = new Set();

/**
 * Records a health event (also printed to the app log).
 * @param {string} region region code
 * @param {string} message description
 * @returns {void}
 */
function event(region, message) {
  events.unshift({ at: new Date().toISOString(), region, message });
  events.length = Math.min(events.length, MAX_EVENTS);
  console.log(`[health] ${region}: ${message}`);
}

/**
 * Returns recent health events, newest first.
 * @returns {Array<object>} [{at, region, message}]
 */
export function healthEvents() {
  return events.slice();
}

/**
 * Probes one node: reachable, and whether it is in recovery.
 * @param {string} nodeName node name
 * @returns {Promise<boolean>} true if the node answered
 */
async function probe(nodeName) {
  try {
    const { rows: [r] } = await nodeQuery(nodeName, 'SELECT pg_is_in_recovery() AS r', [], { timeoutMs: 1500 });
    markNode(nodeName, true);
    setInRecovery(nodeName, r.r);
    return true;
  } catch (err) {
    markNode(nodeName, false, err);
    return false;
  }
}

/**
 * Sets synchronous_standby_names on a region's writer and reloads the configuration.
 * @param {string} region region code
 * @param {string} value '' (asynchronous) or "FIRST 1 (xx_replica)"
 * @returns {Promise<void>}
 */
async function setSyncStandby(region, value) {
  const writer = writerOf(region);
  // ALTER SYSTEM takes no parameters; the value is built from fixed names only.
  await nodeQuery(writer, `ALTER SYSTEM SET synchronous_standby_names = '${value}'`, [], { timeoutMs: 3000 });
  await nodeQuery(writer, 'SELECT pg_reload_conf()', [], { timeoutMs: 3000 });
}

/**
 * Checks one region and switches between synchronous and asynchronous replication.
 * @param {string} region region code
 * @returns {Promise<void>}
 */
async function checkRegion(region) {
  const lc = region.toLowerCase();
  const primary = `${lc}-primary`;
  const replica = `${lc}-replica`;
  const state = routerState().nodes;

  // A replica that is no longer in recovery has been promoted: make it the writer and
  // never switch back to the old primary automatically (that would be split brain).
  if (state[replica].up && state[replica].inRecovery === false && writerOf(region) !== replica) {
    setWriter(region, replica);
    event(region, `${replica} is not in recovery: using it as the writer`);
  }
  const writer = writerOf(region);
  if (writer !== primary || !state[primary].up) return; // promoted or primary down: nothing to switch

  const { rows: [{ names }] } = await nodeQuery(primary, "SELECT current_setting('synchronous_standby_names') AS names", [], { timeoutMs: 1500 });
  const replicaDownFor = state[replica].up === false && state[replica].downSince ? Date.now() - state[replica].downSince : 0;

  if (names && replicaDownFor > ASYNC_AFTER_MS) {
    await setSyncStandby(region, '');
    switchedToAsync.add(region);
    event(region, `${replica} unreachable for ${Math.round(replicaDownFor / 1000)} s: ${primary} switched to asynchronous replication`);
    return;
  }
  if (!names && state[replica].up) {
    const { rows } = await nodeQuery(primary,
      "SELECT 1 FROM pg_stat_replication WHERE application_name = $1 AND state = 'streaming'", [`${lc}_replica`], { timeoutMs: 1500 });
    if (rows.length > 0) {
      await setSyncStandby(region, `FIRST 1 (${lc}_replica)`);
      switchedToAsync.delete(region);
      event(region, `${replica} streaming again: synchronous replication restored`);
    }
  }
}

/**
 * Runs one monitoring round over all nodes and regions.
 * @returns {Promise<void>}
 */
export async function monitorOnce() {
  await Promise.all(Object.keys(NODES).map(probe));
  await Promise.all(REGION_CODES.map((r) => checkRegion(r).catch((err) => event(r, `check failed: ${err.message}`))));
}

/**
 * Starts the monitor loop (every 3 s).
 * @returns {void}
 */
export function startHealthMonitor() {
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try { await monitorOnce(); } finally { running = false; }
  }, PROBE_MS).unref();
}

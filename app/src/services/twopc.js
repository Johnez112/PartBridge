/**
 * Two-phase commit coordinator (Part 1 section 13, requirement R8).
 *
 * 1. A twopc_log row with decision 'pending' is committed in the coordinator region.
 * 2. Participant regions are visited in a fixed global order (FI, NO, PL, SE). Each
 *    branch does its work with lock_timeout 5 s and ends with
 *    PREPARE TRANSACTION 'pb:<coord>:<txid>:<participant>'.
 * 3. When every branch is prepared the decision 'commit' is written: the commit point.
 * 4. COMMIT PREPARED in every region.
 * Any failure before the commit point: decision 'abort' and ROLLBACK PREPARED.
 *
 * Recovery (startup and every 30 s, or the admin "Run recovery" button) reads
 * pg_prepared_xacts in every region and finishes each 'pb:%' transaction according to the
 * coordinator's log; no decision means abort (presumed abort).
 */
import { LOCK_ORDER, REGION_CODES, ALLOW_FAULT_INJECTION } from '../config.js';
import { writeTx, openBranch, finishPrepared, nodeQuery, writerOf, noteWrite, addTrace } from '../db/router.js';

/**
 * Reads the fault-injection request from an HTTP request (only when enabled).
 * @param {object} req Express request
 * @returns {string|null} fault name, e.g. 'stop-after-prepare', 'fail-in-PL'
 */
export function faultOf(req) {
  if (!ALLOW_FAULT_INJECTION) return null;
  const f = req.get('x-fault');
  return f ? String(f).trim() : null;
}

/**
 * Commits a new row in the coordinator's decision log.
 * @param {string} coordinator coordinator region
 * @param {string} kind 'checkout' | 'ship'
 * @param {string[]} participants participant regions
 * @param {number|null} orderId related customer order
 * @returns {Promise<number>} txid
 */
async function logBegin(coordinator, kind, participants, orderId) {
  return writeTx(coordinator, { role: 'system' }, "twopc_log: INSERT decision = 'pending'", async (c) => {
    const { rows: [r] } = await c.query(
      `INSERT INTO twopc_log (coordinator_region, participants, kind, order_id) VALUES ($1, $2, $3, $4) RETURNING txid`,
      [coordinator, participants, kind, orderId]);
    return r.txid;
  }, { syncCommit: 'on' });
}

/**
 * Writes the decision for a distributed transaction (the commit point when 'commit').
 * @param {string} coordinator coordinator region
 * @param {number} txid transaction id
 * @param {'commit'|'abort'} decision decision
 * @param {string} [note] reason for an abort
 * @returns {Promise<void>}
 */
async function logDecision(coordinator, txid, decision, note) {
  await writeTx(coordinator, { role: 'system' }, `twopc_log: decision = '${decision}'${decision === 'commit' ? ' (commit point)' : ''}`, (c) => c.query(
    `UPDATE twopc_log SET decision = $2, decided_at = now(), note = COALESCE($3, note)
      WHERE txid = $1 AND decision = 'pending'`, [txid, decision, note ?? null]), { syncCommit: 'on' });
}

/**
 * Marks a distributed transaction as finished in every participant.
 * @param {string} coordinator coordinator region
 * @param {number} txid transaction id
 * @returns {Promise<void>}
 */
async function logCompleted(coordinator, txid) {
  await writeTx(coordinator, { role: 'system' }, 'twopc_log: completed', (c) => c.query(
    'UPDATE twopc_log SET completed_at = now() WHERE txid = $1', [txid]), { syncCommit: 'on' });
}

/**
 * Runs work in several regions atomically. With one participant a normal local
 * transaction is used; with more, two-phase commit.
 * @param {object} spec
 * @param {string} spec.coordinator coordinator region (holds the decision log)
 * @param {string} spec.kind 'checkout' | 'ship'
 * @param {object} spec.ctx RLS context for the branches (role 'system')
 * @param {Map<string, Function>} spec.branches region -> async (branch, {txid}) => void
 * @param {number|null} [spec.orderId] related order id for the log
 * @param {string|null} [spec.fault] fault injection
 * @returns {Promise<object>} {mode: 'local'|'2pc', txid, decision, inDoubt?}
 */
export async function runDistributed({ coordinator, kind, ctx, branches, orderId = null, fault = null }) {
  const participants = LOCK_ORDER.filter((r) => branches.has(r));

  if (participants.length === 1 && !fault) {
    const region = participants[0];
    await writeTx(region, ctx, `local transaction (${kind}, single region)`, async (client) => {
      const branch = { client, region, nodeName: writerOf(region), step: (_label, fn) => fn(client) };
      await branches.get(region)(branch, { txid: null });
    }, { syncCommit: 'on', lockTimeout: 5000 });
    return { mode: 'local', txid: null, decision: 'commit', participants };
  }

  const txid = await logBegin(coordinator, kind, participants, orderId);
  const prepared = [];
  let open = null;
  try {
    for (const region of participants) {
      open = await openBranch(region, ctx, `2PC branch ${region} (tx ${txid})`, { syncCommit: 'on', lockTimeout: 5000 });
      await branches.get(region)(open, { txid });
      if (fault === `fail-in-${region}`) throw Object.assign(new Error(`Injected failure in region ${region}`), { status: 500 });
      const gid = `pb:${coordinator}:${txid}:${region}`;
      await open.prepare(gid);
      prepared.push({ region, gid });
      open = null;
    }
  } catch (err) {
    if (open) await open.rollback();
    await logDecision(coordinator, txid, 'abort', err.message).catch(() => {});
    for (const p of prepared) {
      await finishPrepared(p.region, p.gid, false, 'abort').catch(() => { /* recovery will roll it back */ });
    }
    await logCompleted(coordinator, txid).catch(() => {});
    err.twopc = { txid, decision: 'abort' };
    throw err;
  }

  if (fault === 'stop-after-prepare') {
    addTrace({ region: coordinator, node: 'app', role: 'coordinator', op: 'SIMULATED CRASH after PREPARE', ms: 0, note: 'no decision written; branches stay in doubt and keep their locks', error: true });
    return { mode: '2pc', txid, decision: 'pending', inDoubt: true, participants };
  }

  await logDecision(coordinator, txid, 'commit');
  for (const r of participants) noteWrite(ctx, r);

  if (fault === 'stop-after-decision') {
    addTrace({ region: coordinator, node: 'app', role: 'coordinator', op: 'SIMULATED CRASH after commit decision', ms: 0, note: 'recovery will COMMIT PREPARED', error: true });
    return { mode: '2pc', txid, decision: 'commit', inDoubt: true, participants };
  }

  let allDone = true;
  for (const p of prepared) {
    try {
      await finishPrepared(p.region, p.gid, true);
    } catch {
      allDone = false; // decision is commit: recovery finishes it when the region is back
    }
  }
  if (allDone) await logCompleted(coordinator, txid);
  return { mode: '2pc', txid, decision: 'commit', inDoubt: !allDone, participants };
}

/**
 * Parses a PartBridge gid.
 * @param {string} gid 'pb:<coord>:<txid>:<participant>'
 * @returns {{coordinator: string, txid: number, participant: string}|null} parts or null
 */
function parseGid(gid) {
  const m = /^pb:([A-Z]{2}):(\d+):([A-Z]{2})$/.exec(gid);
  return m ? { coordinator: m[1], txid: Number(m[2]), participant: m[3] } : null;
}

/**
 * Lists prepared (in-doubt) transactions in every region with the coordinator's decision
 * and the stock rows they keep locked.
 * @returns {Promise<object>} {prepared: [...], unreachable: [...], pendingLog: [...]}
 */
export async function listInDoubt() {
  const prepared = [];
  const unreachable = [];
  await Promise.all(REGION_CODES.map(async (region) => {
    try {
      const { rows } = await nodeQuery(writerOf(region),
        `SELECT gid, prepared, owner, EXTRACT(EPOCH FROM now() - prepared)::int AS age_s
           FROM pg_prepared_xacts WHERE gid LIKE 'pb:%' ORDER BY prepared`, [], { label: 'pg_prepared_xacts', timeoutMs: 2000 });
      for (const r of rows) prepared.push({ region, ...r, ...parseGid(r.gid) });
    } catch (err) {
      unreachable.push({ region, error: err.message });
    }
  }));
  const decisions = await coordinatorDecisions(prepared);
  const pendingLog = [];
  await Promise.all(REGION_CODES.map(async (region) => {
    try {
      const { rows } = await nodeQuery(writerOf(region),
        `SELECT txid, coordinator_region, participants, kind, decision, order_id, note, created_at, decided_at
           FROM twopc_log WHERE completed_at IS NULL ORDER BY created_at DESC LIMIT 50`, [], { dbRole: 'admin', label: 'twopc_log (not completed)', timeoutMs: 2000 });
      pendingLog.push(...rows);
    } catch { /* reported above */ }
  }));
  return {
    prepared: prepared.map((p) => ({ ...p, decision: decisions.get(`${p.coordinator}:${p.txid}`) ?? 'unknown' })),
    unreachable,
    pendingLog,
  };
}

/**
 * Looks up the coordinator decision for each prepared transaction.
 * @param {Array<object>} prepared parsed prepared transactions
 * @returns {Promise<Map<string, string>>} 'coord:txid' -> decision ('none' if no log row)
 */
async function coordinatorDecisions(prepared) {
  const byCoord = new Map();
  for (const p of prepared) {
    if (!p.coordinator) continue;
    if (!byCoord.has(p.coordinator)) byCoord.set(p.coordinator, new Set());
    byCoord.get(p.coordinator).add(p.txid);
  }
  const out = new Map();
  await Promise.all([...byCoord].map(async ([coord, ids]) => {
    try {
      const { rows } = await nodeQuery(writerOf(coord), 'SELECT txid, decision FROM twopc_log WHERE txid = ANY($1)', [[...ids]],
        { dbRole: 'admin', label: 'twopc_log decisions', timeoutMs: 2000 });
      const found = new Map(rows.map((r) => [r.txid, r.decision]));
      for (const id of ids) out.set(`${coord}:${id}`, found.get(id) ?? 'none');
    } catch {
      for (const id of ids) out.set(`${coord}:${id}`, 'unreachable');
    }
  }));
  return out;
}

/**
 * Resolves in-doubt transactions: decision 'commit' -> COMMIT PREPARED; 'abort' or no
 * decision -> ROLLBACK PREPARED (presumed abort). A 'pending' decision is first turned
 * into 'abort' in the log so a late coordinator cannot commit afterwards.
 * @param {number} [minAgeSeconds=60] only transactions prepared at least this long ago
 * @returns {Promise<Array<object>>} actions taken [{gid, region, action, error?}]
 */
export async function recoverInDoubt(minAgeSeconds = 60) {
  const { prepared } = await listInDoubt();
  const actions = [];
  for (const p of prepared) {
    if (p.age_s < minAgeSeconds || !p.coordinator) continue;
    if (p.decision === 'unreachable') {
      actions.push({ gid: p.gid, region: p.region, action: 'skipped', error: 'coordinator region unreachable' });
      continue;
    }
    if (p.decision === 'pending') {
      await logDecision(p.coordinator, p.txid, 'abort', 'presumed abort by recovery').catch(() => {});
    }
    const commit = p.decision === 'commit';
    try {
      await finishPrepared(p.region, p.gid, commit, `recovery: decision ${p.decision}`);
      actions.push({ gid: p.gid, region: p.region, action: commit ? 'COMMIT PREPARED' : 'ROLLBACK PREPARED', decision: p.decision });
    } catch (err) {
      actions.push({ gid: p.gid, region: p.region, action: 'failed', error: err.message });
    }
  }
  // Close log rows whose branches are all gone.
  const remaining = await listInDoubt();
  const stillPrepared = new Set(remaining.prepared.map((p) => `${p.coordinator}:${p.txid}`));
  for (const row of remaining.pendingLog) {
    const key = `${row.coordinator_region}:${row.txid}`;
    const ageS = (Date.now() - new Date(row.created_at).getTime()) / 1000;
    if (!stillPrepared.has(key) && ageS >= minAgeSeconds) {
      if (row.decision === 'pending') await logDecision(row.coordinator_region, row.txid, 'abort', 'presumed abort by recovery').catch(() => {});
      await logCompleted(row.coordinator_region, row.txid).catch(() => {});
    }
  }
  return actions;
}

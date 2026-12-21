/**
 * Two-phase commit coordinator, tested against a fake database router.
 * Run with: node --experimental-test-module-mocks --test test/unit/twopc.test.js
 *
 * The fake records every call in `events`, so the tests can assert the protocol order:
 * log 'pending' -> branches in lock order -> PREPARE each -> decision -> COMMIT PREPARED.
 */
import { test, describe, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

/** Shared state of the fake router. */
const fake = {
  events: [],
  prepared: new Map(),      // `${region}|${gid}` -> {region, gid, age_s}
  log: new Map(),           // txid -> {coordinator_region, decision, completed}
  nextTxid: 42,
  failFinish: new Set(),    // regions whose COMMIT/ROLLBACK PREPARED fails
  failPrepare: new Set(),   // regions whose PREPARE fails
};

/**
 * Resets the fake between tests.
 * @returns {void}
 */
function resetFake() {
  fake.events = [];
  fake.prepared.clear();
  fake.log.clear();
  fake.nextTxid = 42;
  fake.failFinish.clear();
  fake.failPrepare.clear();
}

mock.module('../../src/db/router.js', {
  namedExports: {
    writerOf: (region) => `${region.toLowerCase()}-primary`,
    noteWrite: (_ctx, region) => fake.events.push(`noteWrite ${region}`),
    addTrace: (t) => fake.events.push(`trace ${t.op}`),
    /** Fake writeTx: runs fn with a recording client. */
    async writeTx(region, _ctx, label, fn) {
      const client = {
        async query(text, params = []) {
          if (/INSERT INTO twopc_log/.test(text)) {
            const txid = fake.nextTxid++;
            fake.log.set(txid, { coordinator_region: region, decision: 'pending', completed: false, participants: params[1], kind: params[2], note: null });
            fake.events.push(`log begin ${txid}`);
            return { rows: [{ txid }] };
          }
          if (/SET decision/.test(text)) {
            const [txid, decision, note] = params;
            const row = fake.log.get(txid);
            if (row && row.decision === 'pending') { row.decision = decision; row.note = note ?? row.note; }
            fake.events.push(`log decision ${txid} ${decision}`);
            return { rowCount: 1, rows: [] };
          }
          if (/SET completed_at/.test(text)) {
            fake.log.get(params[0]).completed = true;
            fake.events.push(`log completed ${params[0]}`);
            return { rowCount: 1, rows: [] };
          }
          fake.events.push(`${region} local: ${text.trim().slice(0, 30)}`);
          return { rows: [], rowCount: 0 };
        },
      };
      fake.events.push(`writeTx ${region} [${label}]`);
      return fn(client);
    },
    /** Fake openBranch: a branch that records prepare/rollback. */
    async openBranch(region) {
      fake.events.push(`open ${region}`);
      return {
        region,
        client: { query: async () => ({ rows: [] }) },
        step: (_l, f) => f(),
        async prepare(gid) {
          if (fake.failPrepare.has(region)) throw new Error(`prepare failed in ${region}`);
          fake.prepared.set(`${region}|${gid}`, { region, gid, age_s: 0 });
          fake.events.push(`prepare ${region} ${gid}`);
        },
        async rollback() { fake.events.push(`branch rollback ${region}`); },
      };
    },
    /** Fake finishPrepared. */
    async finishPrepared(region, gid, commit) {
      if (fake.failFinish.has(region)) throw new Error(`${region} unreachable`);
      fake.prepared.delete(`${region}|${gid}`);
      fake.events.push(`${commit ? 'commit' : 'rollback'} prepared ${region} ${gid}`);
    },
    /** Fake nodeQuery for recovery: answers the three queries listInDoubt() sends. */
    async nodeQuery(nodeName, text, values) {
      const region = nodeName.split('-')[0].toUpperCase();
      if (/pg_prepared_xacts/.test(text)) {
        return { rows: [...fake.prepared.values()].filter((p) => p.region === region).map((p) => ({ gid: p.gid, prepared: new Date(), owner: 'pb_app', age_s: p.age_s })) };
      }
      if (/SELECT txid, decision FROM twopc_log/.test(text)) {
        return { rows: values[0].filter((id) => fake.log.has(id) && fake.log.get(id).coordinator_region === region).map((id) => ({ txid: id, decision: fake.log.get(id).decision })) };
      }
      if (/completed_at IS NULL/.test(text)) {
        return { rows: [...fake.log].filter(([, r]) => r.coordinator_region === region && !r.completed).map(([txid, r]) => ({ txid, coordinator_region: r.coordinator_region, participants: r.participants, kind: r.kind, decision: r.decision, order_id: null, note: r.note, created_at: new Date(Date.now() - 3_600_000), decided_at: null })) };
      }
      throw new Error(`unexpected query: ${text}`);
    },
  },
});

const { runDistributed, recoverInDoubt, listInDoubt, faultOf } = await import('../../src/services/twopc.js');

const ctx = { role: 'system' };
/** Builds a branches Map whose callbacks record their execution. */
const branches = (...regions) => new Map(regions.map((r) => [r, async (_b, { txid }) => { fake.events.push(`work ${r} tx=${txid}`); }]));
const idx = (pattern) => fake.events.findIndex((e) => pattern.test(e));
const has = (pattern) => idx(pattern) >= 0;

beforeEach(resetFake);

describe('faultOf', () => {
  test('is disabled unless ALLOW_FAULT_INJECTION=true', () => {
    const req = { get: () => 'stop-after-prepare' };
    assert.equal(faultOf(req), null);
  });
});

describe('runDistributed: single region', () => {
  test('uses a plain local transaction, no 2PC log, no PREPARE', async () => {
    const res = await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI') });
    assert.deepEqual(res, { mode: 'local', txid: null, decision: 'commit', participants: ['FI'] });
    assert.ok(has(/local transaction \(checkout, single region\)/));
    assert.ok(has(/work FI tx=null/));
    assert.ok(!has(/log begin/) && !has(/prepare /));
  });
  test('a fault request forces the 2PC path even with one participant', async () => {
    const res = await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI'), fault: 'stop-after-prepare' });
    assert.equal(res.mode, '2pc');
    assert.equal(res.inDoubt, true);
  });
});

describe('runDistributed: successful 2PC', () => {
  test('follows the protocol order and returns a committed result', async () => {
    const res = await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL'), orderId: 1 });
    assert.deepEqual(res, { mode: '2pc', txid: 42, decision: 'commit', inDoubt: false, participants: ['FI', 'PL'] });

    const order = [/log begin 42/, /work FI tx=42/, /prepare FI pb:FI:42:FI/, /work PL tx=42/, /prepare PL pb:FI:42:PL/,
      /log decision 42 commit/, /commit prepared FI/, /commit prepared PL/, /log completed 42/];
    const positions = order.map(idx);
    assert.ok(positions.every((p) => p >= 0), `missing step: ${JSON.stringify(positions)}\n${fake.events.join('\n')}`);
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b), 'steps out of order');
  });
  test('commit decision is written only after every branch is prepared', async () => {
    await runDistributed({ coordinator: 'SE', kind: 'checkout', ctx, branches: branches('FI', 'NO', 'PL') });
    const lastPrepare = Math.max(...fake.events.map((e, i) => (/^prepare /.test(e) ? i : -1)));
    assert.ok(idx(/log decision 42 commit/) > lastPrepare);
    assert.ok(idx(/commit prepared/) > idx(/log decision 42 commit/));
  });
  test('participants are visited in global lock order regardless of map insertion order', async () => {
    const res = await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('SE', 'PL', 'FI', 'NO') });
    assert.deepEqual(res.participants, ['FI', 'NO', 'PL', 'SE']);
    const opens = fake.events.filter((e) => e.startsWith('open ')).map((e) => e.slice(5));
    assert.deepEqual(opens, ['FI', 'NO', 'PL', 'SE']);
  });
  test('gid format matches what recovery parses: pb:<coord>:<txid>:<participant>', async () => {
    await runDistributed({ coordinator: 'SE', kind: 'ship', ctx, branches: branches('FI', 'PL') });
    for (const e of fake.events.filter((x) => x.startsWith('prepare '))) assert.match(e, /pb:SE:42:(FI|PL)$/);
  });
  test('each call gets a fresh txid', async () => {
    const a = await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL') });
    const b = await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL') });
    assert.notEqual(a.txid, b.txid);
  });
  test('nothing stays prepared and the log row is completed', async () => {
    await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL') });
    assert.equal(fake.prepared.size, 0);
    assert.equal(fake.log.get(42).completed, true);
    assert.equal(fake.log.get(42).decision, 'commit');
  });
});

describe('runDistributed: failures before the commit point', () => {
  test('a failing branch aborts everything and earlier prepared branches are rolled back', async () => {
    const b = branches('FI', 'PL');
    b.set('PL', async () => { throw Object.assign(new Error('out of stock'), { status: 409 }); });
    await assert.rejects(runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: b }), (err) => {
      assert.equal(err.message, 'out of stock');
      assert.equal(err.status, 409);
      assert.deepEqual(err.twopc, { txid: 42, decision: 'abort' });
      return true;
    });
    assert.ok(has(/log decision 42 abort/));
    assert.ok(!has(/log decision 42 commit/));
    assert.ok(has(/rollback prepared FI pb:FI:42:FI/), 'FI was prepared and must be rolled back');
    assert.ok(has(/branch rollback PL/), 'the open PL branch must be rolled back');
    assert.ok(!has(/^commit prepared/));
    assert.equal(fake.prepared.size, 0);
    assert.equal(fake.log.get(42).decision, 'abort');
    assert.equal(fake.log.get(42).completed, true);
  });
  test('the first branch failing leaves nothing prepared', async () => {
    const b = branches('FI', 'PL');
    b.set('FI', async () => { throw new Error('boom'); });
    await assert.rejects(runDistributed({ coordinator: 'PL', kind: 'checkout', ctx, branches: b }), /boom/);
    assert.ok(!has(/^prepare /));
    assert.ok(!has(/open PL/), 'later regions are never touched');
  });
  test('PREPARE failing counts as a failure of that branch', async () => {
    fake.failPrepare.add('PL');
    await assert.rejects(runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL') }), /prepare failed in PL/);
    assert.ok(has(/rollback prepared FI/));
    assert.equal(fake.log.get(42).decision, 'abort');
  });
  test('injected fail-in-<REGION> aborts after that branch did its work', async () => {
    await assert.rejects(
      runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL'), fault: 'fail-in-PL' }),
      /Injected failure in region PL/);
    assert.ok(has(/work PL/), 'the branch ran before the failure was injected');
    assert.ok(!has(/prepare PL/));
    assert.ok(has(/rollback prepared FI/));
  });
  test('a failed rollback of a prepared branch is tolerated (recovery will finish it)', async () => {
    const b = branches('FI', 'PL');
    b.set('PL', async () => { throw new Error('boom'); });
    fake.failFinish.add('FI');
    await assert.rejects(runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: b }), /boom/);
    assert.equal(fake.prepared.size, 1, 'FI stays prepared until recovery');
    assert.equal(fake.log.get(42).decision, 'abort');
  });
});

describe('runDistributed: crash simulations', () => {
  test('stop-after-prepare: branches stay prepared, no decision is written', async () => {
    const res = await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL'), fault: 'stop-after-prepare' });
    assert.equal(res.decision, 'pending');
    assert.equal(res.inDoubt, true);
    assert.equal(fake.prepared.size, 2);
    assert.equal(fake.log.get(42).decision, 'pending');
    assert.ok(!has(/^commit prepared/) && !has(/^rollback prepared/));
  });
  test('stop-after-decision: commit is decided but not applied', async () => {
    const res = await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL'), fault: 'stop-after-decision' });
    assert.equal(res.decision, 'commit');
    assert.equal(res.inDoubt, true);
    assert.equal(fake.log.get(42).decision, 'commit');
    assert.equal(fake.prepared.size, 2);
    assert.ok(!has(/^commit prepared/));
  });
  test('COMMIT PREPARED failing after the decision keeps decision=commit and reports in-doubt', async () => {
    fake.failFinish.add('PL');
    const res = await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL') });
    assert.equal(res.decision, 'commit');
    assert.equal(res.inDoubt, true);
    assert.ok(has(/commit prepared FI/), 'reachable regions are still committed');
    assert.equal(fake.prepared.size, 1);
    assert.equal(fake.log.get(42).completed, false, 'log row is not completed while a branch is pending');
  });
});

describe('recovery', () => {
  test('after stop-after-prepare, recovery rolls back (presumed abort) and closes the log', async () => {
    await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL'), fault: 'stop-after-prepare' });
    for (const p of fake.prepared.values()) p.age_s = 120;
    const actions = await recoverInDoubt(60);
    assert.equal(actions.length, 2);
    assert.ok(actions.every((a) => a.action === 'ROLLBACK PREPARED'));
    assert.equal(fake.prepared.size, 0);
    assert.equal(fake.log.get(42).decision, 'abort', 'a pending decision is turned into abort so a late coordinator cannot commit');
    assert.equal(fake.log.get(42).completed, true);
  });
  test('after stop-after-decision, recovery commits what the coordinator decided', async () => {
    await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL'), fault: 'stop-after-decision' });
    for (const p of fake.prepared.values()) p.age_s = 120;
    const actions = await recoverInDoubt(60);
    assert.ok(actions.every((a) => a.action === 'COMMIT PREPARED' && a.decision === 'commit'));
    assert.equal(fake.prepared.size, 0);
    assert.equal(fake.log.get(42).decision, 'commit');
  });
  test('young transactions are left alone', async () => {
    await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL'), fault: 'stop-after-prepare' });
    for (const p of fake.prepared.values()) p.age_s = 10;
    assert.deepEqual(await recoverInDoubt(60), []);
    assert.equal(fake.prepared.size, 2);
  });
  test('minAgeSeconds = 0 recovers immediately (admin "Run recovery" button)', async () => {
    await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL'), fault: 'stop-after-prepare' });
    const actions = await recoverInDoubt(0);
    assert.equal(actions.length, 2);
    assert.equal(fake.prepared.size, 0);
  });
  test('a prepared transaction with no coordinator log row is rolled back (presumed abort)', async () => {
    fake.prepared.set('PL|pb:FI:999:PL', { region: 'PL', gid: 'pb:FI:999:PL', age_s: 500 });
    const actions = await recoverInDoubt(60);
    assert.equal(actions.length, 1);
    assert.equal(actions[0].action, 'ROLLBACK PREPARED');
    assert.equal(fake.prepared.size, 0);
  });
  test('transactions not created by PartBridge are ignored', async () => {
    fake.prepared.set('PL|other-app-gid', { region: 'PL', gid: 'other-app-gid', age_s: 500 });
    const actions = await recoverInDoubt(60);
    assert.deepEqual(actions, [], 'gid does not match pb:<REGION>:<txid>:<REGION>');
    assert.equal(fake.prepared.size, 1);
  });
  test('a failing region is reported, others are still recovered', async () => {
    await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL'), fault: 'stop-after-prepare' });
    fake.failFinish.add('PL');
    const actions = await recoverInDoubt(0);
    assert.equal(actions.find((a) => a.region === 'FI').action, 'ROLLBACK PREPARED');
    const pl = actions.find((a) => a.region === 'PL');
    assert.equal(pl.action, 'failed');
    assert.match(pl.error, /unreachable/);
  });
  test('listInDoubt reports the coordinator decision for each prepared branch', async () => {
    await runDistributed({ coordinator: 'FI', kind: 'checkout', ctx, branches: branches('FI', 'PL'), fault: 'stop-after-decision' });
    const { prepared, unreachable } = await listInDoubt();
    assert.equal(unreachable.length, 0);
    assert.equal(prepared.length, 2);
    assert.ok(prepared.every((p) => p.decision === 'commit' && p.coordinator === 'FI' && p.txid === 42));
  });
});

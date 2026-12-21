import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createRng, weightedSampler, fillPattern } from '../../src/seed/prng.js';

const take = (rng, n) => Array.from({ length: n }, () => rng.next());

describe('createRng', () => {
  test('same seed gives the same sequence (reproducible mock data)', () => {
    assert.deepEqual(take(createRng(2026), 50), take(createRng(2026), 50));
  });
  test('different seeds give different sequences', () => {
    assert.notDeepEqual(take(createRng(1), 10), take(createRng(2), 10));
  });
  test('golden values pin the algorithm so data stays identical across installs', () => {
    const a = take(createRng(1), 3);
    // Mulberry32 with seed 1: first output is 0.6270739405881613.
    assert.ok(Math.abs(a[0] - 0.6270739405881613) < 1e-12, `got ${a[0]}`);
  });
  test('next() is in [0, 1)', () => {
    for (const x of take(createRng(7), 5000)) assert.ok(x >= 0 && x < 1);
  });
  test('output is roughly uniform', () => {
    const xs = take(createRng(99), 20000);
    const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
    assert.ok(Math.abs(mean - 0.5) < 0.02, `mean ${mean}`);
  });
  test('negative and fractional seeds are coerced like unsigned 32-bit', () => {
    assert.deepEqual(take(createRng(-1), 5), take(createRng(0xffffffff), 5));
  });

  test('int(min, max) is inclusive on both ends and stays in range', () => {
    const rng = createRng(5);
    const seen = new Set();
    for (let i = 0; i < 2000; i += 1) {
      const v = rng.int(3, 6);
      assert.ok(Number.isInteger(v) && v >= 3 && v <= 6);
      seen.add(v);
    }
    assert.deepEqual([...seen].sort(), [3, 4, 5, 6]);
  });
  test('int(n, n) is constant', () => {
    assert.equal(createRng(1).int(4, 4), 4);
  });
  test('float(min, max) stays in [min, max)', () => {
    const rng = createRng(8);
    for (let i = 0; i < 1000; i += 1) {
      const v = rng.float(2, 3);
      assert.ok(v >= 2 && v < 3);
    }
  });
  test('chance(0) never and chance(1) always', () => {
    const rng = createRng(3);
    for (let i = 0; i < 500; i += 1) {
      assert.equal(rng.chance(0), false);
      assert.equal(rng.chance(1), true);
    }
  });
  test('chance(p) is close to p', () => {
    const rng = createRng(11);
    let hits = 0;
    for (let i = 0; i < 20000; i += 1) if (rng.chance(0.3)) hits += 1;
    assert.ok(Math.abs(hits / 20000 - 0.3) < 0.02);
  });
  test('pick returns an element of the array', () => {
    const rng = createRng(4);
    const arr = ['a', 'b', 'c'];
    for (let i = 0; i < 100; i += 1) assert.ok(arr.includes(rng.pick(arr)));
  });
  test('weighted never returns a zero-weight element and follows the weights', () => {
    const rng = createRng(12);
    const items = [{ k: 'never', w: 0 }, { k: 'a', w: 1 }, { k: 'b', w: 3 }];
    const counts = { never: 0, a: 0, b: 0 };
    for (let i = 0; i < 20000; i += 1) counts[rng.weighted(items, (x) => x.w).k] += 1;
    assert.equal(counts.never, 0);
    assert.ok(Math.abs(counts.b / counts.a - 3) < 0.4, JSON.stringify(counts));
  });
  test('shuffle returns a permutation and does not mutate the input', () => {
    const rng = createRng(21);
    const input = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const copy = input.slice();
    const out = rng.shuffle(input);
    assert.deepEqual(input, copy);
    assert.deepEqual([...out].sort((x, y) => x - y), copy);
    assert.notDeepEqual(out, copy, 'a 10-element shuffle should change the order with this seed');
  });
  test('shuffle handles empty and single-element arrays', () => {
    const rng = createRng(1);
    assert.deepEqual(rng.shuffle([]), []);
    assert.deepEqual(rng.shuffle([9]), [9]);
  });
});

describe('weightedSampler', () => {
  test('follows the weights and skips zero-weight items', () => {
    const rng = createRng(31);
    const sample = weightedSampler(['x', 'y', 'z'], (s) => ({ x: 0, y: 1, z: 4 }[s]));
    const counts = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < 20000; i += 1) counts[sample(rng)] += 1;
    assert.equal(counts.x, 0);
    assert.ok(Math.abs(counts.z / counts.y - 4) < 0.5, JSON.stringify(counts));
  });
  test('a single item is always returned', () => {
    const sample = weightedSampler(['only'], () => 2);
    const rng = createRng(1);
    for (let i = 0; i < 50; i += 1) assert.equal(sample(rng), 'only');
  });
});

describe('fillPattern', () => {
  test('LLL-NNN produces three letters, a dash and three digits', () => {
    const rng = createRng(77);
    for (let i = 0; i < 200; i += 1) assert.match(fillPattern(rng, 'LLL-NNN'), /^[A-Z]{3}-\d{3}$/);
  });
  test('never uses the letters I, O or Q (confusable with 1 and 0)', () => {
    const rng = createRng(78);
    for (let i = 0; i < 500; i += 1) assert.doesNotMatch(fillPattern(rng, 'LLLLLL'), /[IOQ]/);
  });
  test('keeps literal characters', () => {
    assert.match(fillPattern(createRng(1), 'AB NN'), /^AB \d\d$/);
  });
});

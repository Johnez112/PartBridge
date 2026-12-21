import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buyerRef } from '../../src/lib/pseudonym.js';

test('has the form B-<region>-<8 base36 chars>', () => {
  assert.match(buyerRef(1_000_000_007, 'FI'), /^B-FI-[0-9A-Z]{8}$/);
  assert.match(buyerRef(4_000_000_001, 'PL'), /^B-PL-[0-9A-Z]{8}$/);
});
test('is stable for the same buyer', () => {
  assert.equal(buyerRef(123, 'FI'), buyerRef(123, 'FI'));
});
test('differs between buyers', () => {
  const refs = new Set();
  for (let i = 1; i <= 2000; i += 1) refs.add(buyerRef(1_000_000_000 + i, 'FI'));
  assert.equal(refs.size, 2000, 'no collisions among 2000 buyers');
});
test('does not leak the buyer id', () => {
  const id = 1_000_004_242;
  assert.ok(!buyerRef(id, 'FI').includes(String(id)));
});

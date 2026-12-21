import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeOe } from '../../src/lib/oe.js';

test('uppercases and strips spaces, dashes and dots', () => {
  assert.equal(normalizeOe('0b5 - 300.044 a'), '0B5300044A');
  assert.equal(normalizeOe('wal-123'), 'WAL123');
});
test('leaves other characters alone', () => {
  assert.equal(normalizeOe('A/B_1'), 'A/B_1');
});
test('null, undefined and empty give an empty string', () => {
  assert.equal(normalizeOe(null), '');
  assert.equal(normalizeOe(undefined), '');
  assert.equal(normalizeOe(''), '');
  assert.equal(normalizeOe(' - . '), '');
});
test('numbers are accepted', () => {
  assert.equal(normalizeOe(12345), '12345');
});
test('is idempotent', () => {
  const once = normalizeOe('0b5-300 044.a');
  assert.equal(normalizeOe(once), once);
});
test('different writings of the same OE number match', () => {
  assert.equal(normalizeOe('0B5 300 044 A'), normalizeOe('0b5-300-044-a'));
});

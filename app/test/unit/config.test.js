import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  REGIONS, REGION_CODES, LOCK_ORDER, COUNTRY_REGION, EU_COUNTRIES, NODES, regionOfId, COMMISSION_RATE,
} from '../../src/config.js';

describe('regionOfId', () => {
  test('maps id = region_no * 1e9 + sequence to the region', () => {
    assert.equal(regionOfId(1_000_000_001), 'FI');
    assert.equal(regionOfId(2_000_000_999), 'SE');
    assert.equal(regionOfId(3_123_456_789), 'NO');
    assert.equal(regionOfId(4_000_000_000), 'PL');
  });
  test('accepts numeric strings', () => {
    assert.equal(regionOfId('4000000042'), 'PL');
  });
  test('returns undefined for ids outside any region', () => {
    assert.equal(regionOfId(42), undefined);
    assert.equal(regionOfId(5_000_000_001), undefined);
    assert.equal(regionOfId(NaN), undefined);
    assert.equal(regionOfId(undefined), undefined);
  });
});

describe('static configuration', () => {
  test('every country belongs to exactly one region', () => {
    const all = Object.values(REGIONS).flatMap((r) => r.countries);
    assert.equal(new Set(all).size, all.length);
    assert.equal(all.length, 9);
    for (const [code, region] of Object.entries(COUNTRY_REGION)) {
      assert.ok(REGIONS[region].countries.includes(code));
    }
  });
  test('home regions follow the README', () => {
    const expected = { FI: 'FI', EE: 'FI', SE: 'SE', DK: 'SE', NO: 'NO', IS: 'NO', PL: 'PL', LT: 'PL', LV: 'PL' };
    assert.deepEqual(COUNTRY_REGION, expected);
  });
  test('region numbers are 1..4 and unique', () => {
    assert.deepEqual(Object.values(REGIONS).map((r) => r.no).sort(), [1, 2, 3, 4]);
  });
  test('2PC lock order is alphabetical and covers every region', () => {
    assert.deepEqual(LOCK_ORDER, [...REGION_CODES].sort());
  });
  test('NO and IS are outside the EU customs union', () => {
    assert.ok(!EU_COUNTRIES.has('NO'));
    assert.ok(!EU_COUNTRIES.has('IS'));
    for (const c of ['FI', 'EE', 'SE', 'DK', 'PL', 'LT', 'LV']) assert.ok(EU_COUNTRIES.has(c), c);
  });
  test('there is a catalog node plus a primary and replica per region', () => {
    assert.equal(Object.keys(NODES).length, 1 + REGION_CODES.length * 2);
    for (const code of REGION_CODES) {
      assert.equal(NODES[`${code.toLowerCase()}-primary`].kind, 'primary');
      assert.equal(NODES[`${code.toLowerCase()}-replica`].kind, 'replica');
      assert.ok(Number.isInteger(NODES[`${code.toLowerCase()}-primary`].port));
    }
  });
  test('commission is a sensible fraction', () => {
    assert.ok(COMMISSION_RATE > 0 && COMMISSION_RATE < 1);
  });
});

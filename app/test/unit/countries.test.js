import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { countryInfo, listCountries, paymentMethods } from '../../src/lib/countries.js';
import { COUNTRY_REGION, REGIONS } from '../../src/config.js';

describe('countryInfo', () => {
  test('returns facts for Finland', () => {
    const fi = countryInfo('FI');
    assert.equal(fi.code, 'FI');
    assert.equal(fi.region, 'FI');
    assert.equal(fi.currency, 'EUR');
    assert.equal(fi.vatRate, 25.5);
    assert.ok(fi.carriers.length > 0);
  });
  test('throws for an unknown country', () => {
    assert.throws(() => countryInfo('XX'), /unknown country XX/);
  });
  test('country data agrees with the region configuration', () => {
    for (const c of listCountries()) {
      assert.equal(c.region, COUNTRY_REGION[c.code], `${c.code} region`);
      assert.ok(REGIONS[c.region].currencies.includes(c.currency), `${c.code} currency ${c.currency} not in region ${c.region}`);
    }
  });
});

describe('listCountries', () => {
  test('lists all nine countries', () => {
    assert.deepEqual(listCountries().map((c) => c.code).sort(), ['DK', 'EE', 'FI', 'IS', 'LT', 'LV', 'NO', 'PL', 'SE']);
  });
  test('VAT rates are plausible percentages', () => {
    for (const c of listCountries()) assert.ok(c.vatRate >= 0 && c.vatRate < 40, `${c.code} ${c.vatRate}`);
  });
});

describe('paymentMethods', () => {
  test('private buyers get the local methods', () => {
    assert.deepEqual(paymentMethods('SE', 'private'), ['swish', 'card']);
    assert.ok(paymentMethods('PL', 'private').includes('blik'));
    assert.ok(paymentMethods('NO', 'private').includes('vipps'));
  });
  test('workshops additionally get invoice, listed first', () => {
    const list = paymentMethods('FI', 'workshop');
    assert.equal(list[0], 'invoice');
    assert.deepEqual(list.slice(1), paymentMethods('FI', 'private'));
  });
  test('private buyers never get invoice', () => {
    for (const c of Object.keys(COUNTRY_REGION)) assert.ok(!paymentMethods(c, 'private').includes('invoice'), c);
  });
  test('unknown countries fall back to card', () => {
    assert.deepEqual(paymentMethods('XX', 'private'), ['card']);
  });
  test('every country offers card', () => {
    for (const c of Object.keys(COUNTRY_REGION)) assert.ok(paymentMethods(c, 'private').includes('card'), c);
  });
});

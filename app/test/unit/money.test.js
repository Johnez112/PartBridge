import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { roundMoney, convert, rateBetween, vatIncluded } from '../../src/lib/money.js';

const RATES = { EUR: 1, SEK: 11.2, DKK: 7.46, NOK: 11.6, ISK: 150, PLN: 4.27 };

describe('roundMoney', () => {
  test('rounds to 2 decimals for normal currencies', () => {
    assert.equal(roundMoney(10.126, 'EUR'), 10.13);
    assert.equal(roundMoney(10.124, 'SEK'), 10.12);
  });
  test('rounds ISK to whole units', () => {
    assert.equal(roundMoney(1499.6, 'ISK'), 1500);
    assert.equal(roundMoney(1499.4, 'ISK'), 1499);
  });
  test('keeps zero amounts as zero', () => {
    assert.equal(roundMoney(0, 'EUR'), 0);
    assert.equal(roundMoney(0, 'ISK'), 0);
  });
});

describe('convert', () => {
  test('same currency is only rounded', () => {
    assert.equal(convert(12.345, 'EUR', 'EUR', RATES), 12.35);
    assert.equal(convert(12.345, 'XXX', 'XXX', {}), 12.35, 'no rates needed for identical currencies');
  });
  test('EUR to other currencies uses units per EUR', () => {
    assert.equal(convert(100, 'EUR', 'SEK', RATES), 1120);
    assert.equal(convert(100, 'EUR', 'PLN', RATES), 427);
    assert.equal(convert(100, 'EUR', 'ISK', RATES), 15000);
  });
  test('other currency to EUR divides by the rate', () => {
    assert.equal(convert(1120, 'SEK', 'EUR', RATES), 100);
    assert.equal(convert(150, 'ISK', 'EUR', RATES), 1);
  });
  test('cross rates go through EUR', () => {
    assert.equal(convert(112, 'SEK', 'PLN', RATES), 42.7);
  });
  test('result in ISK has no decimals', () => {
    assert.ok(Number.isInteger(convert(33.33, 'EUR', 'ISK', RATES)));
  });
  test('round trip stays within one minor unit', () => {
    for (const cur of ['SEK', 'DKK', 'NOK', 'PLN']) {
      const there = convert(250, 'EUR', cur, RATES);
      const back = convert(there, cur, 'EUR', RATES);
      assert.ok(Math.abs(back - 250) <= 0.01, `${cur}: ${back}`);
    }
  });
  test('missing rate throws a clear error', () => {
    assert.throws(() => convert(1, 'EUR', 'GBP', RATES), /missing fx rate EUR\/GBP/);
    assert.throws(() => convert(1, 'GBP', 'EUR', RATES), /missing fx rate GBP\/EUR/);
  });
});

describe('rateBetween', () => {
  test('is 1 for the same currency, even without rates', () => {
    assert.equal(rateBetween('EUR', 'EUR', {}), 1);
  });
  test('returns units of target per unit of source, 6 decimals', () => {
    assert.equal(rateBetween('EUR', 'SEK', RATES), 11.2);
    assert.equal(rateBetween('SEK', 'EUR', RATES), Math.round((1 / 11.2) * 1e6) / 1e6);
  });
  test('a rate and its inverse multiply to about 1', () => {
    assert.ok(Math.abs(rateBetween('SEK', 'PLN', RATES) * rateBetween('PLN', 'SEK', RATES) - 1) < 1e-4);
  });
});

describe('vatIncluded', () => {
  test('extracts VAT from a gross amount', () => {
    assert.equal(vatIncluded(125.5, 25.5, 'EUR'), 25.5);
    assert.equal(vatIncluded(124, 24, 'PLN'), 24);
  });
  test('0 % VAT gives 0', () => {
    assert.equal(vatIncluded(100, 0, 'EUR'), 0);
  });
  test('net + VAT equals gross (within rounding)', () => {
    const gross = 199;
    const vat = vatIncluded(gross, 25.5, 'EUR');
    assert.ok(Math.abs((gross - vat) * 1.255 - gross) < 0.02);
  });
});

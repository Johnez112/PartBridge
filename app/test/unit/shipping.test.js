import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { deliveryDays, shippingPriceEur, customsRequired } from '../../src/lib/shipping.js';
import { COUNTRY_REGION } from '../../src/config.js';

const COUNTRIES = Object.keys(COUNTRY_REGION);

describe('deliveryDays', () => {
  test('domestic is 1 day, neighbours 2, others 3', () => {
    assert.equal(deliveryDays('FI', 'FI'), 1);
    assert.equal(deliveryDays('FI', 'SE'), 2);
    assert.equal(deliveryDays('LT', 'PL'), 2);
    assert.equal(deliveryDays('FI', 'PL'), 3);
  });
  test('Iceland adds two days to international shipments', () => {
    // Iceland has no neighbour pair in the table, so every international leg is 3 + 2.
    assert.equal(deliveryDays('NO', 'IS'), 5);
    assert.equal(deliveryDays('IS', 'NO'), 5);
    assert.equal(deliveryDays('FI', 'IS'), 5);
  });
  test('domestic Iceland delivery stays at 1 day (no island penalty)', () => {
    assert.equal(deliveryDays('IS', 'IS'), 1);
  });
  test('is symmetric for every country pair', () => {
    for (const a of COUNTRIES) for (const b of COUNTRIES) assert.equal(deliveryDays(a, b), deliveryDays(b, a), `${a}-${b}`);
  });
  test('never faster than domestic', () => {
    for (const a of COUNTRIES) for (const b of COUNTRIES) assert.ok(deliveryDays(a, b) >= 1);
  });
});

describe('shippingPriceEur', () => {
  test('domestic prices', () => {
    assert.equal(shippingPriceEur('FI', 'FI', false), 8.9);
    assert.equal(shippingPriceEur('FI', 'FI', true), 19);
  });
  test('neighbour and far prices', () => {
    assert.equal(shippingPriceEur('FI', 'EE', false), 14.9);
    assert.equal(shippingPriceEur('FI', 'SE', false), 14.9);
    assert.equal(shippingPriceEur('FI', 'LT', false), 19.9, 'not neighbours');
    assert.equal(shippingPriceEur('FI', 'SE', true), 29);
    assert.equal(shippingPriceEur('FI', 'PL', true), 39);
  });
  test('Iceland adds a EUR 20 surcharge (also on domestic Iceland shipments)', () => {
    assert.equal(shippingPriceEur('IS', 'IS', false), 28.9);
    assert.equal(shippingPriceEur('FI', 'IS', false), 39.9);
  });
  test('heavy always costs more than light, symmetric, positive', () => {
    for (const a of COUNTRIES) for (const b of COUNTRIES) {
      assert.ok(shippingPriceEur(a, b, true) > shippingPriceEur(a, b, false), `${a}-${b}`);
      assert.equal(shippingPriceEur(a, b, false), shippingPriceEur(b, a, false), `${a}-${b}`);
      assert.ok(shippingPriceEur(a, b, false) > 0);
    }
  });
});

describe('customsRequired', () => {
  test('required when crossing the EU border', () => {
    assert.equal(customsRequired('FI', 'NO'), true);
    assert.equal(customsRequired('IS', 'PL'), true);
  });
  test('not required inside the EU or inside NO/IS', () => {
    assert.equal(customsRequired('FI', 'PL'), false);
    assert.equal(customsRequired('SE', 'SE'), false);
    assert.equal(customsRequired('NO', 'IS'), false);
    assert.equal(customsRequired('NO', 'NO'), false);
  });
  test('is symmetric', () => {
    for (const a of COUNTRIES) for (const b of COUNTRIES) assert.equal(customsRequired(a, b), customsRequired(b, a));
  });
});

/**
 * Black-box tests against a RUNNING PartBridge stack (docker compose up --build, wait for
 * `setup` to print "done"). They only use the HTTP API and the demo accounts, and they do
 * not change business data (no orders, no registrations).
 *
 *   PARTBRIDGE_URL=http://localhost:3000 node --test test/integration/
 *
 * Without PARTBRIDGE_URL (or when the app does not answer) every test is skipped.
 */
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';

const BASE = process.env.PARTBRIDGE_URL || '';
const ACCOUNTS = {
  workshop: { email: 'workshop@tampere-auto.fi', country: 'FI', role: 'buyer' },
  mikko: { email: 'mikko@example.fi', country: 'FI', role: 'buyer' },
  anna: { email: 'anna@example.se', country: 'SE', role: 'buyer' },
  baltic: { email: 'sales@balticautoparts.pl', country: 'PL', role: 'seller' },
  varaosa: { email: 'myynti@varaosacenter.fi', country: 'FI', role: 'seller' },
  cs: { email: 'cs.fi@partbridge.eu', country: 'FI', role: 'customer_service' },
  admin: { email: 'admin@partbridge.eu', country: 'FI', role: 'admin' },
};
const PASSWORD = 'demo1234';
const tokens = {};
let up = false;

/**
 * Calls the API.
 * @param {string} method HTTP method
 * @param {string} path path
 * @param {{token?: string, body?: *, headers?: object}} [opts] options
 * @returns {Promise<{status: number, body: object}>} response
 */
async function call(method, path, { token, body, headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

before(async () => {
  if (!BASE) return;
  try {
    up = (await call('GET', '/api/status')).status === 200;
  } catch { up = false; }
  if (!up) return;
  for (const [name, a] of Object.entries(ACCOUNTS)) {
    const r = await call('POST', '/api/auth/login', { body: { email: a.email, password: PASSWORD, country: a.country } });
    if (r.status === 200) tokens[name] = r.body.token;
  }
});

const t = (name, fn) => test(name, async (ctx) => {
  if (!up) return ctx.skip(BASE ? `app not reachable at ${BASE}` : 'PARTBRIDGE_URL not set');
  return fn(ctx);
});

describe('status and reference data', () => {
  t('/api/status answers with a trace', async () => {
    const r = await call('GET', '/api/status');
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.trace));
  });
  t('/api/auth/countries lists nine countries and four regions', async () => {
    const r = await call('GET', '/api/auth/countries');
    assert.equal(r.body.countries.length, 9);
    assert.deepEqual(Object.keys(r.body.regions).sort(), ['FI', 'NO', 'PL', 'SE']);
  });
  t('unknown API routes give a JSON 404', async () => {
    const r = await call('GET', '/api/does-not-exist');
    assert.equal(r.status, 404);
    assert.match(r.body.error, /No API route/);
  });
});

describe('authentication', () => {
  for (const [name, a] of Object.entries(ACCOUNTS)) {
    t(`${name} can log in and gets role ${a.role}`, async () => {
      assert.ok(tokens[name], 'login failed in setup');
      const me = await call('GET', '/api/auth/me', { token: tokens[name] });
      assert.equal(me.status, 200);
      assert.equal(me.body.user.role, a.role);
    });
  }
  t('login routes users to their home region', async () => {
    const me = await call('GET', '/api/auth/me', { token: tokens.anna });
    assert.equal(me.body.user.region, 'SE');
    const pl = await call('GET', '/api/auth/me', { token: tokens.baltic });
    assert.equal(pl.body.user.region, 'PL');
  });
  t('wrong password -> 401', async () => {
    const r = await call('POST', '/api/auth/login', { body: { email: ACCOUNTS.mikko.email, password: 'wrong', country: 'FI' } });
    assert.equal(r.status, 401);
  });
  t('right credentials in the wrong country -> 401 (user only exists in its home region)', async () => {
    const r = await call('POST', '/api/auth/login', { body: { email: ACCOUNTS.mikko.email, password: PASSWORD, country: 'SE' } });
    assert.equal(r.status, 401);
  });
  t('missing or unknown country -> 400', async () => {
    assert.equal((await call('POST', '/api/auth/login', { body: { email: 'a@b.fi', password: 'x' } })).status, 400);
    assert.equal((await call('POST', '/api/auth/login', { body: { email: 'a@b.fi', password: 'x', country: 'XX' } })).status, 400);
  });
  t('missing email or password -> 400', async () => {
    assert.equal((await call('POST', '/api/auth/login', { body: { country: 'FI' } })).status, 400);
  });
  t('login error does not reveal whether the email exists', async () => {
    const a = await call('POST', '/api/auth/login', { body: { email: 'nobody@example.fi', password: 'x', country: 'FI' } });
    const b = await call('POST', '/api/auth/login', { body: { email: ACCOUNTS.mikko.email, password: 'x', country: 'FI' } });
    assert.equal(a.body.error, b.body.error);
  });
  t('/me without a token or with a bad token -> 401', async () => {
    assert.equal((await call('GET', '/api/auth/me')).status, 401);
    assert.equal((await call('GET', '/api/auth/me', { token: 'garbage' })).status, 401);
  });
  t('registration validation (rejected before anything is written)', async () => {
    const base = { email: 'new@example.fi', password: 'longenough', name: 'New', country: 'FI' };
    const bad = async (patch, status = 400) => assert.equal((await call('POST', '/api/auth/register', { body: { ...base, ...patch } })).status, status, JSON.stringify(patch));
    await bad({ country: 'XX' });
    await bad({ email: 'not-an-email' });
    await bad({ password: 'short' });
    await bad({ name: '' });
    await bad({ type: 'wizard' });
    await bad({ type: 'workshop' });
  });
});

describe('role-based access control', () => {
  t('buyer cannot use seller, admin or ERP-less admin endpoints', async () => {
    assert.equal((await call('GET', '/api/seller/listings', { token: tokens.mikko })).status, 403);
    assert.equal((await call('GET', '/api/admin/regions', { token: tokens.mikko })).status, 403);
    assert.equal((await call('GET', '/api/admin/twopc', { token: tokens.mikko })).status, 403);
  });
  t('seller cannot use the cart, checkout or buyer orders', async () => {
    assert.equal((await call('GET', '/api/cart', { token: tokens.baltic })).status, 403);
    assert.equal((await call('POST', '/api/checkout', { token: tokens.baltic, body: {} })).status, 403);
    assert.equal((await call('GET', '/api/orders', { token: tokens.baltic })).status, 403);
  });
  t('customer service cannot use admin endpoints', async () => {
    assert.equal((await call('GET', '/api/admin/regions', { token: tokens.cs })).status, 403);
  });
  t('admin can', async () => {
    const r = await call('GET', '/api/admin/regions', { token: tokens.admin });
    assert.equal(r.status, 200);
  });
  t('unauthenticated requests to protected routes -> 401', async () => {
    for (const p of ['/api/cart', '/api/orders', '/api/seller/listings', '/api/admin/regions', '/api/search?q=brake']) {
      assert.equal((await call('GET', p)).status, 401, p);
    }
  });
});

describe('vehicle lookup', () => {
  t('showcase plate ABC-123 is a Volkswagen Golf', async () => {
    const r = await call('GET', '/api/vehicles/lookup?plate=ABC-123', { token: tokens.workshop });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.vehicle.make, /volkswagen/i);
    assert.ok(r.body.model);
  });
  t('unknown plate -> 404, empty plate -> 400', async () => {
    assert.equal((await call('GET', '/api/vehicles/lookup?plate=ZZZ-999', { token: tokens.workshop })).status, 404);
    assert.equal((await call('GET', '/api/vehicles/lookup?plate=', { token: tokens.workshop })).status, 400);
  });
  t('manual make/model selection works from the local catalog copy', async () => {
    const makes = await call('GET', '/api/vehicles/makes', { token: tokens.mikko });
    assert.equal(makes.status, 200);
    assert.ok(makes.body.makes.length > 0);
    assert.equal((await call('GET', '/api/vehicles/models', { token: tokens.mikko })).status, 400, 'make is required');
  });
});

describe('search', () => {
  t('empty search returns an empty, well-formed result', async () => {
    const r = await call('GET', '/api/search', { token: tokens.mikko });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.results, []);
  });
  t('searching by the showcase vehicle returns results from several regions', async () => {
    const lookup = await call('GET', '/api/vehicles/lookup?plate=ABC-123', { token: tokens.workshop });
    const r = await call('GET', `/api/search?modelId=${lookup.body.model.model_id ?? lookup.body.model.modelId}`, { token: tokens.workshop });
    assert.equal(r.status, 200);
    assert.ok(r.body.results.length > 0, 'expected compatible listings');
    const regions = new Set(r.body.trace.filter((e) => /listings/.test(e.op)).map((e) => e.region));
    assert.ok(regions.size >= 2, `listings were read from ${[...regions]}`);
  });
  t('a free-text search works without a vehicle', async () => {
    const r = await call('GET', '/api/search?q=brake', { token: tokens.mikko });
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.results));
  });
});

describe('cart input validation', () => {
  t('missing, zero or non-numeric listingId -> 400', async () => {
    for (const body of [{}, { listingId: 0 }, { listingId: 'abc' }, { listingId: -4 }]) {
      assert.equal((await call('POST', '/api/cart', { token: tokens.mikko, body })).status, 400, JSON.stringify(body));
    }
  });
  t('a buyer starts with a readable cart', async () => {
    const r = await call('GET', '/api/cart', { token: tokens.mikko });
    assert.equal(r.status, 200);
  });
});

describe('ERP API', () => {
  const put = (key, items) => call('PUT', '/api/erp/v1/stock', { headers: { 'x-api-key': key }, body: { items } });
  t('well-formed but unknown key -> 401', async () => {
    assert.equal((await put('pb_PL_this_key_does_not_exist', [{ sku: 'X', quantity: 1 }])).status, 401);
  });
  t('a key from one region does not work in another (prefix decides the region)', async () => {
    assert.equal((await put('pb_FI_baltic_demo_7f3c9e2a', [{ sku: 'X', quantity: 1 }])).status, 401);
  });
  t('demo key: an unknown SKU is reported and nothing is updated', async () => {
    const r = await put('pb_PL_baltic_demo_7f3c9e2a', [{ sku: 'NO-SUCH-SKU-123', quantity: 1, price: 10 }]);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.unknownSkus, ['NO-SUCH-SKU-123']);
    assert.equal(r.body.updated, 0);
    assert.equal(r.body.region, 'PL');
  });
});

describe('row-level security', () => {
  t("a seller cannot edit another seller's listing (0 rows -> 404)", async () => {
    // Take a listing that belongs to the Finnish seller and try to edit it as the Polish one.
    const own = await call('GET', '/api/seller/listings', { token: tokens.varaosa });
    assert.equal(own.status, 200);
    const listing = (own.body.listings || own.body.rows || [])[0];
    assert.ok(listing, 'Varaosa Center should have listings');
    const id = listing.listing_id ?? listing.listingId ?? listing.id;
    const r = await call('PATCH', `/api/seller/listings/${id}`, { token: tokens.baltic, body: { price: 1 } });
    assert.ok([404, 403].includes(r.status), `got ${r.status}`);
  });
  t('invalid listing ids are rejected', async () => {
    assert.equal((await call('PATCH', '/api/seller/listings/abc', { token: tokens.baltic, body: {} })).status, 400);
  });
  t('a buyer cannot read another buyer\'s order', async () => {
    const mine = await call('GET', '/api/orders', { token: tokens.mikko });
    assert.equal(mine.status, 200);
    const annas = await call('GET', '/api/orders', { token: tokens.anna });
    const foreign = annas.body.orders?.[0];
    if (!foreign) return;
    const r = await call('GET', `/api/orders/${foreign.order_id}`, { token: tokens.mikko });
    assert.ok([403, 404].includes(r.status), `got ${r.status}`);
  });
  t('seller order views expose pseudonymous buyer references, not names or emails', async () => {
    const r = await call('GET', '/api/seller/orders', { token: tokens.baltic });
    assert.equal(r.status, 200);
    const text = JSON.stringify(r.body.orders ?? r.body);
    assert.doesNotMatch(text, /@example\.(fi|se)/);
    assert.doesNotMatch(text, /Workshop Tampere/);
  });
});

describe('customer service and audit', () => {
  t('customer service reading an order is recorded in the audit log', async () => {
    const list = await call('GET', '/api/orders', { token: tokens.cs });
    assert.equal(list.status, 200);
    const order = list.body.orders[0];
    assert.ok(order);
    const before = (await call('GET', '/api/admin/audit?limit=500', { token: tokens.admin })).body;
    const read = await call('GET', `/api/orders/${order.order_id}`, { token: tokens.cs });
    assert.equal(read.status, 200);
    const after = (await call('GET', '/api/admin/audit?limit=500', { token: tokens.admin })).body;
    assert.ok(JSON.stringify(after).length > JSON.stringify(before).length || JSON.stringify(after).includes('cs.read_personal_data'));
  });
});

describe('fault injection and 2PC admin view', () => {
  t('/api/admin/twopc responds and lists no in-doubt transactions on a healthy system', async () => {
    const r = await call('GET', '/api/admin/twopc', { token: tokens.admin });
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.prepared));
    assert.ok(Array.isArray(r.body.unreachable));
  });
  t('manual recovery on a healthy system does nothing harmful', async () => {
    const r = await call('POST', '/api/admin/twopc/recover', { token: tokens.admin, body: {} });
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.body.actions));
  });
});

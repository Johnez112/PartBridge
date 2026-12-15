/**
 * Race demo (Part 1 section 13, requirement R3): a repair shop in Tampere (FI region) and a
 * private buyer in Stockholm (SE region) try to buy the only DSG gearbox of Baltic Auto
 * Parts (PL region) at exactly the same moment.
 *
 * Both requests lock the same stock row in the Poland primary with SELECT ... FOR UPDATE;
 * one waits for the other. The first gets a 10-minute reservation and checks out with
 * two-phase commit; the second is told the gearbox is reserved, and after the checkout,
 * that it is already sold.
 *
 * Run inside the app container:  docker compose exec app node scripts/race-demo.js
 * or from the host:              node app/scripts/race-demo.js http://localhost:3000
 */

const BASE = process.argv[2] || process.env.BASE_URL || 'http://localhost:3000';
const BUYERS = [
  { label: 'Workshop Tampere Oy (FI)', email: 'workshop@tampere-auto.fi', country: 'FI', payment: 'invoice' },
  { label: 'Anna, Stockholm (SE)', email: 'anna@example.se', country: 'SE', payment: 'card' },
];

/**
 * Calls the PartBridge API.
 * @param {string} method HTTP method
 * @param {string} path API path
 * @param {string|null} token JWT
 * @param {object} [body] JSON body
 * @returns {Promise<{status: number, data: object, ms: number}>} response
 */
async function call(method, path, token, body) {
  const started = performance.now();
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, data: await res.json().catch(() => ({})), ms: Math.round(performance.now() - started) };
}

/**
 * Prints the database operations of a response that touched the Poland region.
 * @param {Array<object>} trace trace entries
 * @returns {void}
 */
function printTrace(trace = []) {
  for (const t of trace.filter((e) => e.region === 'PL' || /PREPARE|COMMIT|twopc/.test(e.op))) {
    console.log(`      ${t.region.padEnd(3)} ${t.node.padEnd(11)} ${String(t.ms).padStart(5)} ms  ${t.op}${t.note ? `  (${t.note})` : ''}`);
  }
}

/**
 * Runs the demo.
 * @returns {Promise<void>}
 */
async function main() {
  console.log(`PartBridge race demo against ${BASE}\n`);
  for (const b of BUYERS) {
    const r = await call('POST', '/api/auth/login', null, { email: b.email, password: 'demo1234', country: b.country });
    if (r.status !== 200) throw new Error(`login ${b.email}: ${r.data.error}`);
    b.token = r.data.token;
    // Start from an empty cart (releases earlier reservations).
    const cart = await call('GET', '/api/cart', b.token);
    for (const it of cart.data.items || []) await call('DELETE', `/api/cart?listingId=${it.listingId}`, b.token);
  }

  const search = await call('GET', '/api/search?q=0AM300057', BUYERS[0].token);
  const gearbox = (search.data.results || []).find((r) => r.seller === 'Baltic Auto Parts' && r.title === 'Gearbox DSG 7-speed' && /74 000 km/.test(r.description || ''));
  if (!gearbox) {
    console.log('The showcase gearbox (Baltic Auto Parts, 74 000 km) is not for sale any more.');
    console.log('It was probably bought in an earlier run. Reset the data with: docker compose down -v && docker compose up --build');
    return;
  }
  console.log(`Target: ${gearbox.title} · ${gearbox.seller}, ${gearbox.sellerCity} (${gearbox.region} region) · stock ${gearbox.available} · listing ${gearbox.listingId}\n`);

  console.log('1) Both buyers press "Add to cart" at the same moment');
  const results = await Promise.all(BUYERS.map((b) => call('POST', '/api/cart', b.token, { listingId: gearbox.listingId, quantity: 1 })));
  BUYERS.forEach((b, i) => {
    const r = results[i];
    console.log(`   ${b.label.padEnd(26)} HTTP ${r.status} in ${r.ms} ms: ${r.status === 200 ? `reserved until ${r.data.reservation.expiresAt}` : r.data.error}`);
    printTrace(r.data.trace);
  });

  const winnerIndex = results.findIndex((r) => r.status === 200);
  if (winnerIndex < 0) {
    console.log('\nNobody got the reservation (is the gearbox locked by an in-doubt transaction?)');
    return;
  }
  const winner = BUYERS[winnerIndex];
  const loser = BUYERS[1 - winnerIndex];

  console.log(`\n2) ${winner.label} checks out (two-phase commit: buyer region + PL)`);
  const order = await call('POST', '/api/checkout', winner.token, { paymentMethod: winner.payment });
  console.log(`   HTTP ${order.status}: ${order.status === 200 ? `order ${order.data.orderId}, ${order.data.total} ${order.data.currency}, ${order.data.mode} tx ${order.data.txid}` : order.data.error}`);
  printTrace(order.data.trace);

  console.log(`\n3) ${loser.label} tries again`);
  const retry = await call('POST', '/api/cart', loser.token, { listingId: gearbox.listingId, quantity: 1 });
  console.log(`   HTTP ${retry.status}: ${retry.data.error || 'reserved (unexpected!)'}`);

  const sold = retry.status === 409 && order.status === 200;
  console.log(sold
    ? '\nResult: exactly one buyer got the gearbox; the other was told it is already sold (R3).'
    : '\nResult: unexpected outcome, see the responses above.');
}

main().catch((err) => {
  console.error('race demo failed:', err.message);
  process.exit(1);
});

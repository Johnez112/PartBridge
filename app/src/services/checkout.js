/**
 * Checkout across regions (scenario 4, Part 1 figure 4) and the answer to the Part 1
 * feedback on payments and information sharing:
 *
 * - The buyer pays the whole order once, in their own currency. payment lives in the
 *   buyer region and stores only the payment provider's reference (PCI DSS).
 * - In the same distributed transaction every seller gets a seller_order (+ lines) in the
 *   seller's region, with only the shipping data needed and a pseudonymous buyer reference
 *   (GDPR data minimisation), and a payout in the seller's currency: gross, 8 % commission,
 *   net and the exchange rate at order time (fx_rate is replicated to every region).
 * - Stock rows are locked FOR UPDATE in listing_id order and availability is re-checked,
 *   so a unique part can never be sold twice (R3); 2PC makes the order all-or-nothing (R8).
 * - Shipments from EU countries to NO/IS are flagged for customs (Part 1 section 11.2).
 */
import { randomBytes } from 'node:crypto';
import { regionOfId, COMMISSION_RATE } from '../config.js';
import { readTx, writeTx, addTrace } from '../db/router.js';
import { HttpError } from '../lib/http.js';
import { rlsContext, systemContext } from '../lib/auth.js';
import { convert, rateBetween, roundMoney } from '../lib/money.js';
import { buyerRef } from '../lib/pseudonym.js';
import { loadCart } from './cart.js';
import { runDistributed } from './twopc.js';

/**
 * Allocates ids from a region's pb_id_seq (ids carry the region, so rows in other
 * regions can reference them before they exist).
 * @param {string} region region code
 * @param {number} n how many ids
 * @returns {Promise<number[]>} ids
 */
async function allocateIds(region, n) {
  if (n === 0) return [];
  return writeTx(region, { role: 'system' }, `nextval(pb_id_seq) x ${n}`, async (c) => {
    const { rows } = await c.query('SELECT nextval(\'pb_id_seq\') AS id FROM generate_series(1, $1)', [n]);
    return rows.map((r) => r.id);
  }, { syncCommit: 'local' });
}

/**
 * Mock payment provider call (Stripe/Klarna/Vipps... in production).
 * @param {string} action 'authorize' | 'void'
 * @param {number} amount amount
 * @param {string} currency currency
 * @param {string} [reference] existing reference (void)
 * @returns {string} provider reference
 */
function mockPsp(action, amount, currency, reference) {
  const ref = reference || `psp_mock_${randomBytes(8).toString('hex')}`;
  addTrace({ region: 'EXT', node: 'payment-provider', role: 'external API', op: `${action} ${amount.toFixed(2)} ${currency}`, ms: 0, note: ref });
  return ref;
}

/**
 * Builds the work for one seller region: lock stock, re-check availability, decrement,
 * delete the buyer's reservations, insert seller_order, seller_order_line and payout.
 * @param {object} p parameters
 * @returns {Function} async (branch) => void
 */
function sellerBranch({ user, shipments, orderId, ids, shipTo, rates }) {
  return async (branch) => {
    const items = shipments.flatMap((s) => s.items).sort((a, b) => a.listingId - b.listingId);
    const listingIds = items.map((i) => i.listingId);
    const locked = await branch.step(`SELECT stock FOR UPDATE (${listingIds.length} rows, listing_id order)`, async (c) => {
      const { rows } = await c.query(
        `SELECT st.listing_id, st.warehouse_id, st.quantity, l.status, l.price, l.title
           FROM stock st JOIN listing l ON l.listing_id = st.listing_id
          WHERE st.listing_id = ANY($1)
          ORDER BY st.listing_id, st.warehouse_id
          FOR UPDATE OF st`, [listingIds]);
      return new Map(rows.map((r) => [r.listing_id, r]));
    });
    await branch.step('re-check availability, UPDATE stock, DELETE reservation', async (c) => {
      const { rows: held } = await c.query(
        `SELECT listing_id, sum(quantity)::int AS q FROM reservation
          WHERE listing_id = ANY($1) AND expires_at > now() AND buyer_id <> $2 GROUP BY listing_id`, [listingIds, user.buyerId]);
      const others = new Map(held.map((r) => [r.listing_id, r.q]));
      for (const it of items) {
        const row = locked.get(it.listingId);
        if (!row || row.status !== 'active' || row.quantity === 0) {
          throw new HttpError(409, `${it.title} is already sold`, { code: 'sold', listingId: it.listingId });
        }
        if (row.quantity - (others.get(it.listingId) || 0) < it.quantity) {
          throw new HttpError(409, `Not enough stock for ${it.title}`, { code: 'insufficient', listingId: it.listingId });
        }
        if (Number(row.price) !== Number(it.sellerPrice)) {
          throw new HttpError(409, `The price of ${it.title} has changed, please check your cart`, { code: 'price_changed', listingId: it.listingId });
        }
        const { rows: [s] } = await c.query(
          `UPDATE stock SET quantity = quantity - $3, updated_at = now()
            WHERE listing_id = $1 AND warehouse_id = $2 RETURNING quantity`, [it.listingId, row.warehouse_id, it.quantity]);
        if (s.quantity === 0) {
          await c.query("UPDATE listing SET status = 'sold_out', updated_at = now() WHERE listing_id = $1", [it.listingId]);
        }
      }
      await c.query('DELETE FROM reservation WHERE listing_id = ANY($1) AND buyer_id = $2', [listingIds, user.buyerId]);
    });
    await branch.step(`INSERT seller_order + lines + payout (${shipments.length})`, async (c) => {
      for (const s of shipments) {
        const soId = ids.sellerOrder.get(s.sellerId);
        const shippingSeller = convert(s.shippingEur, 'EUR', s.sellerCurrency, rates);
        const gross = roundMoney(s.items.reduce((a, i) => a + i.sellerPrice * i.quantity, 0) + shippingSeller, s.sellerCurrency);
        const commission = roundMoney(gross * COMMISSION_RATE, s.sellerCurrency);
        await c.query(
          `INSERT INTO seller_order (seller_order_id, order_id, delivery_id, seller_id, buyer_ref, buyer_region,
             ship_to_name, ship_to_postal_code, ship_to_city, ship_to_country, status, total_amount, currency,
             carrier, customs_required)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'new', $11, $12, $13, $14)`,
          [soId, orderId, ids.delivery.get(s.sellerId), s.sellerId, buyerRef(user.buyerId, user.region), user.region,
            shipTo.name, shipTo.postalCode, shipTo.city, user.country, gross, s.sellerCurrency, s.carrier, s.customsRequired]);
        for (const it of s.items) {
          await c.query(
            `INSERT INTO seller_order_line (seller_order_id, listing_id, title, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)`,
            [soId, it.listingId, it.title, it.quantity, it.sellerPrice]);
        }
        await c.query(
          `INSERT INTO payout (seller_order_id, seller_id, gross_amount, commission_rate, commission_amount, net_amount,
             currency, buyer_amount, buyer_currency, fx_rate)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [soId, s.sellerId, gross, COMMISSION_RATE, commission, roundMoney(gross - commission, s.sellerCurrency),
            s.sellerCurrency, roundMoney(s.subtotal + s.shipping, user.currency), user.currency,
            rateBetween(user.currency, s.sellerCurrency, rates)]);
      }
    });
  };
}

/**
 * Builds the work for the buyer region: customer_order, order_line, payment, delivery,
 * and clearing the cart.
 * @param {object} p parameters
 * @returns {Function} async (branch, {txid}) => void
 */
function buyerBranch({ user, cart, orderId, ids, paymentMethod, pspRef }) {
  return async (branch, { txid }) => {
    const sm = cart.summary;
    await branch.step('INSERT customer_order + order_line', async (c) => {
      await c.query(
        `INSERT INTO customer_order (order_id, buyer_id, status, currency, parts_amount, shipping_amount, vat_amount,
           total_amount, seller_count, seller_regions, twopc_txid)
         VALUES ($1, $2, 'paid', $3, $4, $5, $6, $7, $8, $9, $10)`,
        [orderId, user.buyerId, user.currency, sm.parts, sm.shipping, sm.vat, sm.total, cart.shipments.length, sm.sellerRegions, txid]);
      for (const s of cart.shipments) {
        for (const it of s.items) {
          await c.query(
            `INSERT INTO order_line (order_id, listing_id, seller_id, title, quantity, price, seller_price, seller_currency)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [orderId, it.listingId, s.sellerId, it.title, it.quantity, it.unitPrice, it.sellerPrice, it.sellerCurrency]);
        }
      }
    });
    await branch.step(`INSERT payment (PSP reference only) + delivery x ${cart.shipments.length}`, async (c) => {
      await c.query(
        `INSERT INTO payment (order_id, method, status, amount, currency, psp_reference) VALUES ($1, $2, 'authorized', $3, $4, $5)`,
        [orderId, paymentMethod, sm.total, user.currency, pspRef]);
      for (const s of cart.shipments) {
        await c.query(
          `INSERT INTO delivery (delivery_id, order_id, seller_id, seller_order_id, seller_name, from_country, to_country,
             carrier, est_days, shipping_amount, customs_required, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending')`,
          [ids.delivery.get(s.sellerId), orderId, s.sellerId, ids.sellerOrder.get(s.sellerId), s.seller, s.fromCountry,
            user.country, s.carrier, s.deliveryDays, s.shipping, s.customsRequired]);
      }
    });
    await branch.step('DELETE cart_item', (c) => c.query('DELETE FROM cart_item WHERE buyer_id = $1', [user.buyerId]));
  };
}

/**
 * Places an order for everything in the buyer's cart.
 * @param {object} user token payload (buyer)
 * @param {object} body {paymentMethod}
 * @param {string|null} fault fault injection
 * @returns {Promise<object>} {orderId, txid, mode, decision, total, currency, regions}
 */
export async function placeOrder(user, body, fault) {
  const cart = await loadCart(user, { fromWriter: true });
  if (cart.items.length === 0) throw new HttpError(400, 'Your cart is empty');
  if (cart.items.some((i) => i.unavailable)) throw new HttpError(409, cart.warning || 'Some items are not available');
  const paymentMethod = body?.paymentMethod;
  if (!cart.paymentMethods.includes(paymentMethod)) throw new HttpError(400, 'Choose a payment method');

  const shipTo = await readTx(user.region, rlsContext(user), 'buyer_private (ship-to data)', async (c) => {
    const { rows: [b] } = await c.query('SELECT full_name, company_name, postal_code, city FROM buyer_private WHERE buyer_id = $1', [user.buyerId]);
    return { name: b?.company_name || b?.full_name || user.name, postalCode: b?.postal_code ?? null, city: b?.city ?? null };
  });

  // Ids are allocated up front in the region that will own each row.
  const [orderId, ...deliveryIds] = await allocateIds(user.region, 1 + cart.shipments.length);
  const ids = { delivery: new Map(), sellerOrder: new Map() };
  cart.shipments.forEach((s, i) => ids.delivery.set(s.sellerId, deliveryIds[i]));
  const bySellerRegion = new Map();
  for (const s of cart.shipments) {
    if (!bySellerRegion.has(s.region)) bySellerRegion.set(s.region, []);
    bySellerRegion.get(s.region).push(s);
  }
  for (const [region, list] of bySellerRegion) {
    const soIds = await allocateIds(region, list.length);
    list.forEach((s, i) => ids.sellerOrder.set(s.sellerId, soIds[i]));
  }

  const pspRef = mockPsp('authorize', cart.summary.total, user.currency);

  const branches = new Map();
  for (const [region, list] of bySellerRegion) {
    branches.set(region, sellerBranch({ user, shipments: list, orderId, ids, shipTo, rates: cart.rates }));
  }
  const buyerWork = buyerBranch({ user, cart, orderId, ids, paymentMethod, pspRef });
  const sellerWork = branches.get(user.region);
  branches.set(user.region, sellerWork
    ? async (branch, info) => { await sellerWork(branch, info); await buyerWork(branch, info); }
    : buyerWork);

  try {
    const result = await runDistributed({
      coordinator: user.region, kind: 'checkout', ctx: systemContext(user), branches, orderId, fault,
    });
    return {
      orderId, ...result, total: cart.summary.total, currency: user.currency,
      sellerRegions: cart.summary.sellerRegions, buyerRegion: user.region,
    };
  } catch (err) {
    mockPsp('void', cart.summary.total, user.currency, pspRef);
    throw err;
  }
}

/**
 * Returns the region of an order id, checking it belongs to the user's region.
 * @param {object} user token payload
 * @param {number} orderId order id
 * @returns {string} region code
 */
export function orderRegion(user, orderId) {
  const region = regionOfId(orderId);
  if (!region || region !== user.region) throw new HttpError(404, 'Order not found');
  return region;
}

/**
 * Shopping cart with stock reservations (Part 1 section 13).
 *
 * Adding to the cart:
 * 1. In the seller region's primary: lock the stock row (SELECT ... FOR UPDATE), compute
 *    available = quantity - other buyers' active reservations, insert a reservation that
 *    expires in 10 minutes. synchronous_commit = remote_apply, so the replicas that serve
 *    searches see the hold at once.
 * 2. Write cart_item in the buyer's region. If that fails the reservation simply expires,
 *    so no distributed transaction is needed here.
 */
import { regionOfId } from '../config.js';
import { readTx, writeTx } from '../db/router.js';
import { HttpError } from '../lib/http.js';
import { rlsContext, systemContext } from '../lib/auth.js';
import { convert, roundMoney, vatIncluded } from '../lib/money.js';
import { deliveryDays, shippingPriceEur, customsRequired } from '../lib/shipping.js';
import { countryInfo, paymentMethods } from '../lib/countries.js';
import { fxRates } from './catalog.js';

export const RESERVATION_MINUTES = 10;
/** Shipments with an item worth at least this much (EUR) go as freight. */
const HEAVY_EUR = 300;

/**
 * Reserves stock for a buyer in the seller's region and puts the listing in the cart.
 * @param {object} user token payload (buyer)
 * @param {number} listingId listing id (its region is encoded in the id)
 * @param {number} quantity wanted quantity
 * @returns {Promise<object>} {reservationId, expiresAt, region}
 */
export async function addToCart(user, listingId, quantity) {
  const qty = Number(quantity) || 1;
  if (!Number.isInteger(qty) || qty < 1 || qty > 99) throw new HttpError(400, 'Quantity must be 1–99');
  const sellerRegion = regionOfId(listingId);
  if (!sellerRegion) throw new HttpError(404, 'Unknown listing');

  // Locking stock is coordinator code, so it runs as 'system' (the buyer id is kept).
  const reservation = await writeTx(sellerRegion, systemContext(user), 'reserve: SELECT stock FOR UPDATE + INSERT reservation', async (c) => {
    const { rows: stock } = await c.query(
      `SELECT st.listing_id, st.warehouse_id, st.quantity, l.status, l.title
         FROM stock st JOIN listing l ON l.listing_id = st.listing_id
        WHERE st.listing_id = $1
        ORDER BY st.warehouse_id
        FOR UPDATE OF st`, [listingId]);
    if (stock.length === 0) throw new HttpError(404, 'This listing is no longer available');
    if (stock[0].status === 'sold_out' || stock[0].quantity === 0) throw new HttpError(409, `${stock[0].title} is already sold`, { code: 'sold' });
    if (stock[0].status !== 'active') throw new HttpError(404, 'This listing is no longer available');
    const { rows: [{ others }] } = await c.query(
      `SELECT COALESCE(sum(quantity), 0)::int AS others FROM reservation
        WHERE listing_id = $1 AND expires_at > now() AND buyer_id <> $2`, [listingId, user.buyerId]);
    const inStock = stock[0].quantity;
    const available = inStock - others;
    if (available < qty) {
      if (inStock === 0) throw new HttpError(409, `${stock[0].title} is already sold`, { code: 'sold' });
      if (others > 0 && available <= 0) throw new HttpError(409, `${stock[0].title} is reserved by another buyer right now`, { code: 'reserved' });
      throw new HttpError(409, `Only ${available} of ${stock[0].title} available`, { code: 'insufficient', available });
    }
    await c.query('DELETE FROM reservation WHERE listing_id = $1 AND buyer_id = $2', [listingId, user.buyerId]);
    const { rows: [r] } = await c.query(
      `INSERT INTO reservation (listing_id, warehouse_id, buyer_id, quantity, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5)) RETURNING reservation_id, expires_at`,
      [listingId, stock[0].warehouse_id, user.buyerId, qty, RESERVATION_MINUTES]);
    return r;
  }, { syncCommit: 'remote_apply', lockTimeout: 5000 });

  await writeTx(user.region, rlsContext(user), 'cart_item upsert', (c) => c.query(
    `INSERT INTO cart_item (buyer_id, listing_id, quantity, reservation_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (buyer_id, listing_id) DO UPDATE SET quantity = EXCLUDED.quantity,
       reservation_id = EXCLUDED.reservation_id, added_at = now()`,
    [user.buyerId, listingId, qty, reservation.reservation_id]));

  return { reservationId: reservation.reservation_id, expiresAt: reservation.expires_at, region: sellerRegion };
}

/**
 * Removes a listing from the cart and releases its reservation.
 * @param {object} user token payload (buyer)
 * @param {number} listingId listing id
 * @returns {Promise<void>}
 */
export async function removeFromCart(user, listingId) {
  await writeTx(user.region, rlsContext(user), 'delete cart_item', (c) => c.query(
    'DELETE FROM cart_item WHERE buyer_id = $1 AND listing_id = $2', [user.buyerId, listingId]));
  const sellerRegion = regionOfId(listingId);
  if (sellerRegion) {
    await writeTx(sellerRegion, rlsContext(user), 'release reservation', (c) => c.query(
      'DELETE FROM reservation WHERE listing_id = $1 AND buyer_id = $2', [listingId, user.buyerId]), { syncCommit: 'remote_apply' })
      .catch(() => { /* the reservation expires on its own */ });
  }
}

/**
 * Reads the listing details of cart items from their sellers' regions (in parallel).
 * @param {object} user token payload
 * @param {Array<object>} items cart_item rows
 * @returns {Promise<{details: Map<number, object>, unavailableRegions: string[]}>} listing id -> details
 */
async function listingDetails(user, items) {
  const byRegion = new Map();
  for (const it of items) {
    const r = regionOfId(it.listing_id);
    if (!byRegion.has(r)) byRegion.set(r, []);
    byRegion.get(r).push(it.listing_id);
  }
  const details = new Map();
  const unavailableRegions = [];
  await Promise.all([...byRegion].map(async ([region, ids]) => {
    try {
      const rows = await readTx(region, rlsContext(user), `cart listings (${ids.length})`, async (c) => {
        const { rows: r } = await c.query(
          `SELECT l.listing_id, l.title, l.description, l.condition, l.price, l.currency, l.status, l.part_id,
                  s.seller_id, s.company, s.city AS seller_city, s.country AS seller_country, s.currency AS seller_currency,
                  w.warehouse_id, w.country AS wh_country, w.city AS wh_city, st.quantity AS in_stock,
                  (SELECT max(expires_at) FROM reservation r WHERE r.listing_id = l.listing_id AND r.buyer_id = $2
                     AND r.expires_at > now()) AS reserved_until,
                  p.oe_display
             FROM listing l JOIN seller s ON s.seller_id = l.seller_id
             JOIN stock st ON st.listing_id = l.listing_id
             JOIN warehouse w ON w.warehouse_id = st.warehouse_id
             LEFT JOIN part p ON p.part_id = l.part_id
            WHERE l.listing_id = ANY($1)`, [ids, user.buyerId]);
        return r;
      });
      for (const row of rows) {
        details.set(row.listing_id, {
          ...row, region, currency: row.currency.trim(), seller_country: row.seller_country.trim(),
          wh_country: row.wh_country.trim(), seller_currency: row.seller_currency.trim(),
        });
      }
    } catch (err) {
      unavailableRegions.push(region);
    }
  }));
  return { details, unavailableRegions };
}

/**
 * Loads the cart with prices in the buyer's currency, grouped into one shipment per seller,
 * with shipping, VAT and totals (Part 1 figure 4).
 * @param {object} user token payload (buyer)
 * @param {object} [opts] {fromWriter: read the cart from the primary}
 * @returns {Promise<object>} {items, shipments, summary, paymentMethods, warning}
 */
export async function loadCart(user, opts = {}) {
  const items = await readTx(user.region, rlsContext(user), 'cart_item', async (c) => {
    const { rows } = await c.query('SELECT * FROM cart_item WHERE buyer_id = $1 ORDER BY added_at', [user.buyerId]);
    return rows;
  }, { preferWriter: opts.fromWriter });
  const rates = await fxRates(user.region);
  const { details, unavailableRegions } = items.length ? await listingDetails(user, items) : { details: new Map(), unavailableRegions: [] };
  const country = countryInfo(user.country);
  const cur = user.currency;

  const shipmentsBySeller = new Map();
  const outItems = [];
  for (const it of items) {
    const d = details.get(it.listing_id);
    if (!d) {
      outItems.push({ listingId: it.listing_id, quantity: it.quantity, unavailable: true, region: regionOfId(it.listing_id) });
      continue;
    }
    const unit = convert(d.price, d.currency, cur, rates);
    const item = {
      listingId: d.listing_id, region: d.region, title: d.title, description: d.description, condition: d.condition,
      oe: d.oe_display, quantity: it.quantity, unitPrice: unit, lineTotal: roundMoney(unit * it.quantity, cur),
      sellerPrice: d.price, sellerCurrency: d.currency, inStock: d.in_stock, reservedUntil: d.reserved_until,
      status: d.status, warehouseId: d.warehouse_id,
      heavy: convert(d.price, d.currency, 'EUR', rates) >= HEAVY_EUR,
    };
    outItems.push(item);
    if (!shipmentsBySeller.has(d.seller_id)) {
      shipmentsBySeller.set(d.seller_id, {
        sellerId: d.seller_id, seller: d.company, sellerCity: d.seller_city, sellerCountry: d.seller_country,
        sellerCurrency: d.seller_currency, region: d.region, fromCountry: d.wh_country, fromCity: d.wh_city, items: [],
      });
    }
    shipmentsBySeller.get(d.seller_id).items.push(item);
  }

  const shipments = [...shipmentsBySeller.values()].map((s) => {
    const heavy = s.items.some((i) => i.heavy);
    const priceEur = shippingPriceEur(s.fromCountry, user.country, heavy);
    return {
      ...s,
      carrier: countryInfo(s.fromCountry).carriers[0],
      deliveryDays: deliveryDays(s.fromCountry, user.country),
      shipping: convert(priceEur, 'EUR', cur, rates),
      shippingEur: priceEur,
      customsRequired: customsRequired(s.fromCountry, user.country),
      subtotal: roundMoney(s.items.reduce((a, i) => a + i.lineTotal, 0), cur),
    };
  });
  const parts = roundMoney(shipments.reduce((a, s) => a + s.subtotal, 0), cur);
  const shipping = roundMoney(shipments.reduce((a, s) => a + s.shipping, 0), cur);
  const total = roundMoney(parts + shipping, cur);
  const reservedUntil = outItems.map((i) => i.reservedUntil).filter(Boolean).sort()[0] ?? null;
  return {
    items: outItems,
    shipments,
    summary: {
      currency: cur, itemCount: outItems.reduce((a, i) => a + i.quantity, 0), parts, shipping, total,
      vatRate: country.vatRate, vat: vatIncluded(total, country.vatRate, cur),
      sellerRegions: [...new Set(shipments.map((s) => s.region))],
    },
    reservedUntil,
    paymentMethods: paymentMethods(user.country, user.buyerType),
    rates,
    warning: unavailableRegions.length ? `Region ${unavailableRegions.join(', ')} is not reachable; its items cannot be shown` : null,
  };
}

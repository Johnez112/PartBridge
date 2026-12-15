/**
 * Seller features: own listings (RLS: a seller sees and changes only their own rows),
 * CSV product import (scenario 3, Part 1 figure 3) and seller orders with shipping
 * through a cross-region 2PC (scenario 6).
 */
import { randomInt } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import { regionOfId } from '../config.js';
import { readTx, writeTx } from '../db/router.js';
import { HttpError } from '../lib/http.js';
import { rlsContext, systemContext } from '../lib/auth.js';
import { normalizeOe } from '../lib/oe.js';
import { runDistributed } from './twopc.js';

const MAX_IMPORT_ROWS = 20000;

/**
 * Lists the seller's own listings with stock.
 * @param {object} user token payload (seller)
 * @param {object} q {q, status, limit, offset}
 * @returns {Promise<object>} {listings, total, seller}
 */
export async function listOwnListings(user, q) {
  const limit = Math.min(Number(q.limit) || 50, 200);
  const offset = Math.max(Number(q.offset) || 0, 0);
  return readTx(user.region, rlsContext(user), 'own listings (RLS seller_id)', async (c) => {
    const params = [user.sellerId, (q.q || '').trim(), q.status || null, limit, offset];
    const where = `l.seller_id = $1 AND ($2 = '' OR l.title ILIKE '%' || $2 || '%' OR l.sku ILIKE $2 || '%' OR p.oe_number LIKE upper($2) || '%')
                   AND ($3::text IS NULL OR l.status = $3)`;
    const { rows } = await c.query(
      `SELECT l.listing_id, l.sku, l.title, l.description, l.condition, l.price, l.currency, l.status, l.updated_at,
              p.oe_display, p.name AS part_name, COALESCE(sum(st.quantity), 0)::int AS quantity,
              (SELECT COALESCE(sum(r.quantity), 0) FROM reservation r WHERE r.listing_id = l.listing_id AND r.expires_at > now())::int AS reserved
         FROM listing l LEFT JOIN part p ON p.part_id = l.part_id LEFT JOIN stock st ON st.listing_id = l.listing_id
        WHERE ${where}
        GROUP BY l.listing_id, p.oe_display, p.name
        ORDER BY l.updated_at DESC
        LIMIT $4 OFFSET $5`, params);
    const { rows: [{ n }] } = await c.query(
      `SELECT count(*)::int AS n FROM listing l LEFT JOIN part p ON p.part_id = l.part_id WHERE ${where}`, params.slice(0, 3));
    const { rows: [seller] } = await c.query('SELECT seller_id, company, city, country, currency FROM seller WHERE seller_id = $1', [user.sellerId]);
    return { listings: rows.map((r) => ({ ...r, currency: r.currency.trim() })), total: n, seller };
  });
}

/**
 * Updates price, quantity or status of one of the seller's listings. Row-level security
 * makes another seller's listing invisible, so the update touches 0 rows -> 404.
 * synchronous_commit = remote_apply: the new price is visible on the replica (and so in
 * buyers' searches) as soon as the call returns (R2).
 * @param {object} user token payload (seller)
 * @param {number} listingId listing id
 * @param {object} body {price, quantity, status}
 * @returns {Promise<object>} updated listing
 */
export async function updateListing(user, listingId, body) {
  if (regionOfId(listingId) !== user.region) throw new HttpError(404, 'Listing not found');
  const price = body.price === undefined ? null : Number(body.price);
  const quantity = body.quantity === undefined ? null : Number(body.quantity);
  const status = body.status ?? null;
  if (price !== null && !(price > 0)) throw new HttpError(400, 'Price must be a positive number');
  if (quantity !== null && !(Number.isInteger(quantity) && quantity >= 0)) throw new HttpError(400, 'Quantity must be a whole number >= 0');
  if (status !== null && !['active', 'inactive'].includes(status)) throw new HttpError(400, 'Status must be active or inactive');
  return writeTx(user.region, rlsContext(user), 'UPDATE listing (policy seller_own_listings)', async (c) => {
    const { rows } = await c.query(
      `UPDATE listing SET price = COALESCE($2, price), status = COALESCE($3, status), updated_at = now()
        WHERE listing_id = $1 RETURNING listing_id, sku, title, price, currency, status`, [listingId, price, status]);
    if (rows.length === 0) throw new HttpError(404, 'Listing not found');
    let qty = null;
    if (quantity !== null) {
      const { rows: s } = await c.query(
        `UPDATE stock SET quantity = $2, updated_at = now() WHERE listing_id = $1 RETURNING quantity`, [listingId, quantity]);
      qty = s[0]?.quantity ?? null;
      if (quantity > 0 && !status) await c.query("UPDATE listing SET status = 'active' WHERE listing_id = $1 AND status = 'sold_out'", [listingId]);
      if (quantity === 0) await c.query("UPDATE listing SET status = 'sold_out' WHERE listing_id = $1", [listingId]);
    }
    return { ...rows[0], quantity: qty };
  }, { syncCommit: 'remote_apply' });
}

// ------------------------------------------------------------------ CSV import

/**
 * Parses CSV text (comma or semicolon separated, header row required).
 * @param {string} csv file content
 * @returns {Array<object>} rows with lowercase column names
 */
function parseCsv(csv) {
  if (typeof csv !== 'string' || !csv.trim()) throw new HttpError(400, 'The file is empty');
  let records;
  try {
    records = parse(csv, {
      columns: (header) => header.map((h) => h.trim().toLowerCase().replace(/\s+/g, '_')),
      skip_empty_lines: true, trim: true, bom: true, delimiter: [',', ';'], relax_column_count: true,
    });
  } catch (err) {
    throw new HttpError(400, `The file is not valid CSV: ${err.message}`);
  }
  if (records.length > MAX_IMPORT_ROWS) throw new HttpError(400, `At most ${MAX_IMPORT_ROWS} rows per file`);
  return records;
}

/**
 * Validates import rows against the catalog copy, the seller's warehouses and existing SKUs.
 * @param {object} user token payload (seller)
 * @param {string} csv file content
 * @returns {Promise<object>} {rows, summary, seller}
 */
export async function validateImport(user, csv) {
  const records = parseCsv(csv);
  const oes = [...new Set(records.map((r) => normalizeOe(r.oe_number ?? r.oe)).filter(Boolean))];
  const skus = records.map((r) => (r.sku || '').trim()).filter(Boolean);
  const ref = await readTx(user.region, rlsContext(user), `validate ${records.length} rows: catalog copy, warehouses, SKUs`, async (c) => {
    const { rows: parts } = await c.query(
      `SELECT p.part_id, p.oe_number, p.oe_display, p.name, (SELECT count(*) FROM compatibility c WHERE c.part_id = p.part_id)::int AS models
         FROM part p WHERE p.oe_number = ANY($1)`, [oes]);
    const { rows: warehouses } = await c.query('SELECT warehouse_id, name, city FROM warehouse WHERE seller_id = $1 ORDER BY warehouse_id', [user.sellerId]);
    const { rows: existing } = await c.query('SELECT sku FROM listing WHERE seller_id = $1 AND sku = ANY($2)', [user.sellerId, skus]);
    const { rows: [seller] } = await c.query('SELECT seller_id, company, currency, country FROM seller WHERE seller_id = $1', [user.sellerId]);
    return { parts, warehouses, existing: new Set(existing.map((e) => e.sku)), seller };
  });
  if (ref.warehouses.length === 0) throw new HttpError(400, 'Your company has no warehouse');
  const partByOe = new Map(ref.parts.map((p) => [p.oe_number, p]));
  const seen = new Set();

  const rows = records.map((r, i) => {
    const errors = [];
    const warnings = [];
    const sku = (r.sku || '').trim();
    const oeRaw = (r.oe_number ?? r.oe ?? '').trim();
    const part = partByOe.get(normalizeOe(oeRaw));
    const qtyText = String(r.quantity ?? r.qty ?? '').trim();
    const quantity = /^-?\d+$/.test(qtyText) ? Number(qtyText) : NaN;
    const priceText = String(r.price ?? '').replace(/\s/g, '').replace(',', '.');
    const price = /^\d+(\.\d{1,2})?$/.test(priceText) ? Number(priceText) : NaN;
    const condition = String(r.condition || 'new').trim().toLowerCase();
    const mileage = r.mileage_km ? Number(String(r.mileage_km).replace(/\s/g, '')) : null;
    const whText = String(r.warehouse || '').trim().toLowerCase();
    const warehouse = whText
      ? ref.warehouses.find((w) => String(w.warehouse_id) === whText || w.name.toLowerCase() === whText || w.city.toLowerCase() === whText)
      : ref.warehouses[0];

    if (!sku) errors.push('SKU missing');
    else if (seen.has(sku)) errors.push('Duplicate SKU in file');
    seen.add(sku);
    if (!oeRaw) errors.push('OE number missing');
    else if (!part) errors.push('OE number not in catalogue');
    if (Number.isNaN(quantity) || quantity < 0) errors.push('Invalid quantity');
    if (Number.isNaN(price) || price <= 0) errors.push('Invalid price');
    if (!['new', 'used'].includes(condition)) errors.push('Condition must be new or used');
    if (!warehouse) errors.push(`Unknown warehouse "${r.warehouse}"`);
    if (mileage !== null && Number.isNaN(mileage)) errors.push('Invalid mileage');
    if (!r.title && part) warnings.push('Title taken from catalogue');
    if (condition === 'used' && !mileage) warnings.push('Mileage missing for used part');

    return {
      line: i + 2, sku, oe: oeRaw, title: r.title || part?.name || '', condition, quantity: Number.isNaN(quantity) ? qtyText : quantity,
      price: Number.isNaN(price) ? r.price : price, description: r.description || null, mileageKm: Number.isNaN(mileage) ? null : mileage,
      partId: part?.part_id ?? null, models: part?.models ?? 0, warehouseId: warehouse?.warehouse_id ?? null,
      action: ref.existing.has(sku) ? 'update' : 'new',
      status: errors.length ? 'error' : warnings.length ? 'warning' : 'ok', errors, warnings,
    };
  });
  const summary = {
    total: rows.length,
    ready: rows.filter((r) => r.status !== 'error').length,
    ok: rows.filter((r) => r.status === 'ok').length,
    warnings: rows.filter((r) => r.status === 'warning').length,
    errors: rows.filter((r) => r.status === 'error').length,
    updates: rows.filter((r) => r.status !== 'error' && r.action === 'update').length,
  };
  return { rows, summary, seller: ref.seller };
}

/**
 * Publishes the valid rows of an import in ONE transaction on the seller region's primary:
 * upsert listing by (seller_id, sku), upsert stock. remote_apply makes the new listings
 * visible on the replica immediately. Rows with errors are skipped.
 * @param {object} user token payload (seller)
 * @param {string} csv file content
 * @returns {Promise<object>} {published, inserted, updated, skipped, summary}
 */
export async function publishImport(user, csv) {
  const { rows, summary, seller } = await validateImport(user, csv);
  const good = rows.filter((r) => r.status !== 'error');
  if (good.length === 0) throw new HttpError(400, 'No valid rows to publish');
  const currency = seller.currency.trim();
  const result = await writeTx(user.region, rlsContext(user), `publish ${good.length} listings (upsert by sku) + stock`, async (c) => {
    const { rows: listed } = await c.query(
      `INSERT INTO listing (seller_id, part_id, sku, title, description, condition, price, currency, mileage_km, status)
       SELECT $1, u.part_id, u.sku, u.title, u.description, u.condition, u.price, $2, u.mileage_km, u.status
         FROM unnest($3::int[], $4::text[], $5::text[], $6::text[], $7::text[], $8::numeric[], $9::int[], $10::text[])
              AS u(part_id, sku, title, description, condition, price, mileage_km, status)
       ON CONFLICT (seller_id, sku) DO UPDATE
          SET part_id = EXCLUDED.part_id, title = EXCLUDED.title, description = EXCLUDED.description,
              condition = EXCLUDED.condition, price = EXCLUDED.price, mileage_km = EXCLUDED.mileage_km,
              status = EXCLUDED.status, updated_at = now()
       RETURNING listing_id, sku, (xmax = 0) AS inserted`,
      [user.sellerId, currency, good.map((r) => r.partId), good.map((r) => r.sku), good.map((r) => r.title),
        good.map((r) => r.description), good.map((r) => r.condition), good.map((r) => r.price), good.map((r) => r.mileageKm),
        good.map((r) => (r.quantity > 0 ? 'active' : 'sold_out'))]);
    const idBySku = new Map(listed.map((l) => [l.sku, l.listing_id]));
    await c.query(
      `INSERT INTO stock (listing_id, warehouse_id, quantity)
       SELECT * FROM unnest($1::bigint[], $2::bigint[], $3::int[])
       ON CONFLICT (listing_id, warehouse_id) DO UPDATE SET quantity = EXCLUDED.quantity, updated_at = now()`,
      [good.map((r) => idBySku.get(r.sku)), good.map((r) => r.warehouseId), good.map((r) => r.quantity)]);
    return { inserted: listed.filter((l) => l.inserted).length, updated: listed.filter((l) => !l.inserted).length };
  }, { syncCommit: 'remote_apply' });
  return { published: good.length, ...result, skipped: rows.length - good.length, summary };
}

/**
 * Quotes a value for CSV output.
 * @param {*} v value
 * @returns {string} CSV field
 */
function csvField(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Builds a sample import file with real OE numbers from the catalog copy and a few
 * deliberately broken rows, so the validation step has something to show.
 * @param {object} user token payload (seller)
 * @returns {Promise<string>} CSV text
 */
export async function sampleCsv(user) {
  const { parts, seller } = await readTx(user.region, rlsContext(user), 'sample CSV: parts from catalog copy', async (c) => {
    const { rows } = await c.query(
      `SELECT oe_display, name, category FROM part
        WHERE oe_number IN ('5Q0615123', '0AM300057', '04L130277AC', '5G0941005', '3Q0907275B')
           OR part_id IN (SELECT part_id FROM part ORDER BY md5(part_id::text) LIMIT 8)
        ORDER BY name`);
    const { rows: [s] } = await c.query('SELECT company, currency FROM seller WHERE seller_id = $1', [user.sellerId]);
    return { parts: rows, seller: s };
  });
  const factor = { EUR: 1, PLN: 4.27, SEK: 11.2, NOK: 11.6, DKK: 7.46, ISK: 150 }[seller.currency.trim()] || 1;
  const prefix = seller.company.split(/\s+/).map((w) => w[0]).join('').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'IMP';
  const lines = [['sku', 'oe_number', 'title', 'condition', 'quantity', 'price', 'mileage_km', 'description']];
  let n = 50100;
  for (const p of parts) {
    const used = /Gearbox|Headlight|Door|caliper|injector/i.test(p.name);
    const priceEur = p.name.includes('Gearbox') ? 780 : p.name.includes('Headlight') ? 150 : 25 + (n % 9) * 12;
    lines.push([`${prefix}-${n}`, p.oe_display, p.name, used ? 'used' : 'new', used ? 1 : (n % 7) + 2,
      (Math.round(priceEur * factor * 100) / 100).toFixed(2), used && n % 3 ? 40000 + (n % 11) * 9000 : '', used ? 'Tested, good condition' : 'New']);
    n += 1;
  }
  // Deliberately broken rows (validation demo).
  lines.push([`${prefix}-${n++}`, '', 'Door mirror, right', 'used', 1, (210).toFixed(2), 61000, 'OE number missing']);
  lines.push([`${prefix}-${n++}`, '1K0199262', 'Engine mount', 'used', -1, (150).toFixed(2), 88000, 'Negative quantity']);
  lines.push([`${prefix}-${n++}`, 'XX9999999', 'Unknown part', 'new', 3, (99).toFixed(2), '', 'OE number not in catalogue']);
  lines.push([`${prefix}-${n++}`, '3Q0907275B', 'Wheel speed sensor', 'new', 12, 'abc', '', 'Invalid price']);
  lines.push([`${prefix}-${n++}`, '5Q0615123', 'Brake caliper, front left', 'refurbished', 1, (199).toFixed(2), '', 'Unknown condition']);
  return `${lines.map((l) => l.map(csvField).join(',')).join('\n')}\n`;
}

// ------------------------------------------------------------------ seller orders

/**
 * Lists the seller's orders with lines and payouts (seller region only; the seller never
 * touches the buyer's region).
 * @param {object} user token payload (seller)
 * @param {object} q {status}
 * @returns {Promise<object>} {orders, payouts}
 */
export async function listSellerOrders(user, q) {
  return readTx(user.region, rlsContext(user), 'seller_order + lines + payout (RLS seller_id)', async (c) => {
    const { rows: orders } = await c.query(
      `SELECT so.*, p.gross_amount, p.commission_rate, p.commission_amount, p.net_amount, p.buyer_amount,
              p.buyer_currency, p.fx_rate, p.status AS payout_status,
              (SELECT json_agg(json_build_object('listingId', l.listing_id, 'title', l.title, 'quantity', l.quantity, 'unitPrice', l.unit_price))
                 FROM seller_order_line l WHERE l.seller_order_id = so.seller_order_id) AS lines
         FROM seller_order so LEFT JOIN payout p ON p.seller_order_id = so.seller_order_id
        WHERE so.seller_id = $1 AND ($2::text IS NULL OR so.status = $2)
        ORDER BY so.created_at DESC LIMIT 100`, [user.sellerId, q.status || null]);
    const { rows: [payouts] } = await c.query(
      `SELECT currency, sum(net_amount) FILTER (WHERE status = 'pending') AS pending,
              sum(net_amount) FILTER (WHERE status = 'paid') AS paid,
              sum(commission_amount) FILTER (WHERE status <> 'cancelled') AS commission
         FROM payout WHERE seller_id = $1 GROUP BY currency`, [user.sellerId]);
    return { orders: orders.map((o) => ({ ...o, currency: o.currency.trim(), ship_to_country: o.ship_to_country.trim() })), payouts: payouts ?? null };
  });
}

/**
 * Marks a seller order as shipped. Updates seller_order in the seller's region and the
 * matching delivery (+ order status) in the buyer's region atomically: 2PC when the
 * regions differ, a local transaction otherwise.
 * @param {object} user token payload (seller)
 * @param {number} sellerOrderId seller order id
 * @param {object} body {carrier, trackingCode}
 * @param {string|null} fault fault injection
 * @returns {Promise<object>} {sellerOrderId, trackingCode, mode, txid}
 */
export async function shipSellerOrder(user, sellerOrderId, body, fault) {
  if (regionOfId(sellerOrderId) !== user.region) throw new HttpError(404, 'Order not found');
  const so = await readTx(user.region, rlsContext(user), 'seller_order (RLS seller_id)', async (c) => {
    const { rows } = await c.query('SELECT seller_order_id, order_id, delivery_id, buyer_region, status, carrier FROM seller_order WHERE seller_order_id = $1', [sellerOrderId]);
    return rows[0];
  }, { preferWriter: true });
  if (!so) throw new HttpError(404, 'Order not found');
  if (so.status !== 'new') throw new HttpError(409, `Order is already ${so.status}`);
  const carrier = (body?.carrier || so.carrier || 'Posti').slice(0, 40);
  const trackingCode = (body?.trackingCode || `${carrier.slice(0, 2).toUpperCase()}${randomInt(100000000, 999999999)}${user.country}`).slice(0, 60);

  const branches = new Map();
  /**
   * Seller-side update (merged with the buyer side when both live in the same region).
   * @param {object} branch 2PC branch
   * @returns {Promise<void>}
   */
  const sellerSide = (branch) => branch.step('UPDATE seller_order SET status = shipped', async (c) => {
    const res = await c.query(
      `UPDATE seller_order SET status = 'shipped', carrier = $2, tracking_code = $3, shipped_at = now()
        WHERE seller_order_id = $1 AND status = 'new'`, [sellerOrderId, carrier, trackingCode]);
    if (res.rowCount === 0) throw new HttpError(409, 'Order was changed by someone else');
  });
  /**
   * Buyer-side update: delivery row and the order's overall status.
   * @param {object} branch 2PC branch
   * @returns {Promise<void>}
   */
  const buyerSide = (branch) => branch.step('UPDATE delivery + customer_order status', async (c) => {
    await c.query(
      `UPDATE delivery SET status = 'shipped', carrier = $2, tracking_code = $3, shipped_at = now() WHERE delivery_id = $1`,
      [so.delivery_id, carrier, trackingCode]);
    await c.query(
      `UPDATE customer_order o SET status = CASE
          WHEN NOT EXISTS (SELECT 1 FROM delivery d WHERE d.order_id = o.order_id AND d.status = 'pending') THEN 'shipped'
          ELSE 'partially_shipped' END
        WHERE o.order_id = $1 AND o.status IN ('paid', 'partially_shipped')`, [so.order_id]);
  });
  if (so.buyer_region === user.region) {
    branches.set(user.region, async (b) => { await sellerSide(b); await buyerSide(b); });
  } else {
    branches.set(user.region, sellerSide);
    branches.set(so.buyer_region, buyerSide);
  }
  const result = await runDistributed({ coordinator: user.region, kind: 'ship', ctx: systemContext(user), branches, orderId: so.order_id, fault });
  return { sellerOrderId, trackingCode, carrier, buyerRegion: so.buyer_region, ...result };
}

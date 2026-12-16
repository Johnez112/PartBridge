/**
 * ERP integration API (Part 1 section 5.1): a seller's inventory system updates stock and
 * prices with an API key. The key prefix names the seller's region (pb_<REGION>_...), so
 * the call goes straight to that region's primary. The key can change only the listings
 * of its own seller (row-level security with role 'erp') and cannot read any customer data.
 *
 *   PUT /api/erp/v1/stock
 *   X-Api-Key: pb_PL_...
 *   { "items": [ { "sku": "BAP-10421", "quantity": 0, "price": 199.00 } ] }
 */
import { createHash } from 'node:crypto';
import { Router } from 'express';
import { REGIONS } from '../config.js';
import { writeTx } from '../db/router.js';
import { api, HttpError } from '../lib/http.js';

export const erpRouter = Router();
const MAX_ITEMS = 5000;

/**
 * Validates the request body of a stock update.
 * @param {object} body {items: [{sku, quantity?, price?}]}
 * @returns {Array<{sku: string, quantity: number|null, price: number|null}>} items
 */
function parseItems(body) {
  const items = body?.items;
  if (!Array.isArray(items) || items.length === 0) throw new HttpError(400, 'items must be a non-empty array');
  if (items.length > MAX_ITEMS) throw new HttpError(400, `At most ${MAX_ITEMS} items per call`);
  return items.map((it, i) => {
    const sku = String(it?.sku ?? '').trim();
    const quantity = it?.quantity === undefined || it?.quantity === null ? null : Number(it.quantity);
    const price = it?.price === undefined || it?.price === null ? null : Number(it.price);
    if (!sku) throw new HttpError(400, `items[${i}]: sku is required`);
    if (quantity !== null && !(Number.isInteger(quantity) && quantity >= 0)) throw new HttpError(400, `items[${i}]: quantity must be a whole number >= 0`);
    if (price !== null && !(price > 0)) throw new HttpError(400, `items[${i}]: price must be positive`);
    if (quantity === null && price === null) throw new HttpError(400, `items[${i}]: give quantity and/or price`);
    return { sku, quantity, price };
  });
}

erpRouter.put('/v1/stock', api(async (req) => {
  const key = String(req.get('x-api-key') || '');
  const region = /^pb_([A-Z]{2})_[A-Za-z0-9_]{8,}$/.exec(key)?.[1];
  if (!region || !REGIONS[region]) throw new HttpError(401, 'Missing or malformed X-Api-Key');
  const items = parseItems(req.body);
  const keyHash = createHash('sha256').update(key).digest('hex');

  return writeTx(region, {}, `ERP stock update (${items.length} items)`, async (c) => {
    const { rows: [{ seller_id: sellerId }] } = await c.query('SELECT erp_key_seller($1) AS seller_id', [keyHash]);
    if (!sellerId) throw new HttpError(401, 'Unknown API key');
    // From here on row-level security sees the ERP user of exactly one seller.
    await c.query(`SELECT set_config('app.role', 'erp', true), set_config('app.seller_id', $1, true)`, [String(sellerId)]);
    const { rows: updated } = await c.query(
      `UPDATE listing l SET price = COALESCE(u.price, l.price), updated_at = now(),
              status = CASE WHEN u.qty IS NULL THEN l.status WHEN u.qty = 0 THEN 'sold_out'
                            WHEN l.status = 'sold_out' THEN 'active' ELSE l.status END
         FROM unnest($1::text[], $2::int[], $3::numeric[]) AS u(sku, qty, price)
        WHERE l.seller_id = $4 AND l.sku = u.sku
        RETURNING l.listing_id, l.sku, u.qty`,
      [items.map((i) => i.sku), items.map((i) => i.quantity), items.map((i) => i.price), sellerId]);
    const withQty = updated.filter((u) => u.qty !== null);
    if (withQty.length) {
      await c.query(
        `UPDATE stock s SET quantity = u.qty, updated_at = now()
           FROM unnest($1::bigint[], $2::int[]) AS u(listing_id, qty) WHERE s.listing_id = u.listing_id`,
        [withQty.map((u) => u.listing_id), withQty.map((u) => u.qty)]);
    }
    const found = new Set(updated.map((u) => u.sku));
    return {
      sellerId, region, updated: updated.length,
      unknownSkus: items.map((i) => i.sku).filter((s) => !found.has(s)),
    };
  }, { syncCommit: 'remote_apply' });
}));

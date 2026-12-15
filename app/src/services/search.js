/**
 * Distributed parts search (scenario 2, Part 1 figure 2).
 * 1. Compatible parts come from the buyer region's local catalog copy.
 * 2. Listings, prices and stock are read from all four regions' replicas in parallel
 *    (Promise.allSettled, 2 s timeout). A region that does not answer is reported and the
 *    other regions' results are still returned (R5).
 * 3. Prices are converted to the buyer's currency with the replicated fx_rate table.
 */
import { REGION_CODES } from '../config.js';
import { readTx, withTimeout, addTrace, regionKnownDown } from '../db/router.js';
import { normalizeOe } from '../lib/oe.js';
import { convert } from '../lib/money.js';
import { deliveryDays } from '../lib/shipping.js';
import { fxRates, getModel } from './catalog.js';

const REGION_TIMEOUT_MS = 2000;
const MAX_LISTINGS_PER_REGION = 400;

/**
 * Finds compatible parts in the buyer region's catalog copy.
 * @param {string} region buyer region
 * @param {number|null} modelId vehicle model (null = search all parts)
 * @param {string} q free text: part name or OE number
 * @returns {Promise<Array<object>>} parts with part_id, name, oe_display, category
 */
async function compatibleParts(region, modelId, q) {
  const text = (q || '').trim();
  const oe = normalizeOe(text);
  return readTx(region, {}, 'compatible parts (catalog copy)', async (c) => {
    const { rows } = await c.query(
      `SELECT p.part_id, p.name, p.oe_number, p.oe_display, p.category, p.manufacturer
         FROM part p
        WHERE ($1::int IS NULL OR EXISTS (SELECT 1 FROM compatibility c WHERE c.part_id = p.part_id AND c.model_id = $1))
          AND ($2 = '' OR p.name ILIKE '%' || $2 || '%' OR p.category ILIKE $2 || '%' OR ($3 <> '' AND p.oe_number LIKE $3 || '%'))
        ORDER BY p.name
        LIMIT 300`, [modelId, text, oe.length >= 3 ? oe : '']);
    return rows;
  });
}

/**
 * Reads active listings of the given parts from one region's replica.
 * @param {string} region region to read
 * @param {object} ctx RLS context of the buyer
 * @param {number[]} partIds catalog part ids
 * @returns {Promise<Array<object>>} listing rows with seller, warehouse and available stock
 */
function regionListings(region, ctx, partIds) {
  return readTx(region, ctx, `listings for ${partIds.length} parts`, async (c) => {
    const { rows } = await c.query(
      `SELECT l.listing_id, l.part_id, l.title, l.description, l.condition, l.price, l.currency,
              l.mileage_km, l.warranty_months, s.seller_id, s.company, s.country AS seller_country,
              s.city AS seller_city, w.country AS wh_country, w.city AS wh_city,
              st.quantity - COALESCE((SELECT sum(r.quantity) FROM reservation r
                                       WHERE r.listing_id = l.listing_id AND r.expires_at > now()
                                         AND r.buyer_id IS DISTINCT FROM $2), 0) AS available
         FROM listing l
         JOIN seller s ON s.seller_id = l.seller_id
         JOIN stock st ON st.listing_id = l.listing_id
         JOIN warehouse w ON w.warehouse_id = st.warehouse_id
        WHERE l.part_id = ANY($1) AND l.status = 'active' AND st.quantity > 0
        LIMIT ${MAX_LISTINGS_PER_REGION}`, [partIds, ctx.buyerId ?? null]);
    return rows.map((r) => ({ ...r, region, seller_country: r.seller_country.trim(), wh_country: r.wh_country.trim(), currency: r.currency.trim() }));
  });
}

/**
 * Runs the distributed search.
 * @param {object} user token payload of the buyer
 * @param {object} ctx RLS context
 * @param {object} params {modelId, q, condition, maxDays, countries, sort}
 * @returns {Promise<object>} {model, parts, results, facets, regions, warning}
 */
export async function searchParts(user, ctx, params) {
  const region = user.region;
  const modelId = params.modelId ? Number(params.modelId) : null;
  if (!modelId && !(params.q || '').trim()) {
    return { model: null, parts: [], results: [], facets: {}, regions: [], warning: null };
  }
  const [model, parts, rates] = await Promise.all([
    modelId ? getModel(region, modelId) : null,
    compatibleParts(region, modelId, params.q),
    fxRates(region),
  ]);
  const partById = new Map(parts.map((p) => [p.part_id, p]));
  const partIds = parts.map((p) => p.part_id);

  const settled = partIds.length === 0 ? [] : await Promise.allSettled(REGION_CODES.map((r) => {
    const started = performance.now();
    if (regionKnownDown(r)) {
      // The health monitor already knows both nodes are down: answer at once without
      // waiting for the 2 s timeout (the other regions' results are not delayed).
      addTrace({ region: r, node: '-', role: '-', op: 'listings', ms: 0, note: 'region known down (health monitor), skipped', error: true });
      return Promise.reject(new Error(`region ${r} is down`));
    }
    return withTimeout(regionListings(r, ctx, partIds), REGION_TIMEOUT_MS, `region ${r} did not answer within ${REGION_TIMEOUT_MS} ms`)
      .then((rows) => ({ rows, ms: Math.round(performance.now() - started) }))
      .catch((err) => {
        if (err.timeout) addTrace({ region: r, node: '-', role: '-', op: 'listings', ms: REGION_TIMEOUT_MS, note: err.message, error: true });
        throw err;
      });
  }));
  const regions = REGION_CODES.map((r, i) => {
    const s = settled[i];
    if (!s) return { region: r, ok: true, count: 0 };
    return s.status === 'fulfilled'
      ? { region: r, ok: true, count: s.value.rows.length, ms: s.value.ms }
      : { region: r, ok: false, error: s.reason.message };
  });

  let results = settled.flatMap((s) => (s.status === 'fulfilled' ? s.value.rows : [])).filter((l) => l.available > 0).map((l) => {
    const part = partById.get(l.part_id);
    return {
      listingId: l.listing_id, region: l.region, title: l.title, description: l.description, condition: l.condition,
      partName: part?.name, oe: part?.oe_display, category: part?.category,
      sellerId: l.seller_id, seller: l.company, sellerCountry: l.seller_country, sellerCity: l.seller_city,
      warehouseCountry: l.wh_country, warehouseCity: l.wh_city,
      deliveryDays: deliveryDays(l.wh_country, user.country), available: l.available,
      price: convert(l.price, l.currency, user.currency, rates), currency: user.currency,
      originalPrice: l.price, originalCurrency: l.currency,
    };
  });

  // Facet counts before filtering, like the mockup's sidebar.
  const facets = { condition: {}, delivery: { '1-2': 0, '3': 0, any: results.length }, countries: {} };
  for (const r of results) {
    facets.condition[r.condition] = (facets.condition[r.condition] || 0) + 1;
    if (r.deliveryDays <= 2) facets.delivery['1-2'] += 1;
    if (r.deliveryDays <= 3) facets.delivery['3'] += 1;
    facets.countries[r.sellerCountry] = (facets.countries[r.sellerCountry] || 0) + 1;
  }

  const conditions = params.condition ? String(params.condition).split(',') : null;
  const countries = params.countries ? String(params.countries).split(',') : null;
  const maxDays = params.maxDays ? Number(params.maxDays) : null;
  results = results.filter((r) => (!conditions || conditions.includes(r.condition))
    && (!countries || countries.includes(r.sellerCountry))
    && (!maxDays || r.deliveryDays <= maxDays));
  const sort = params.sort || 'price';
  results.sort((a, b) => {
    if (sort === 'delivery') return a.deliveryDays - b.deliveryDays || a.price - b.price;
    if (sort === 'price_delivery') return (a.price + a.deliveryDays * 10) - (b.price + b.deliveryDays * 10);
    return a.price - b.price || a.deliveryDays - b.deliveryDays;
  });

  const down = regions.filter((r) => !r.ok).map((r) => r.region);
  return {
    model,
    parts: parts.slice(0, 50).map((p) => ({ partId: p.part_id, name: p.name, oe: p.oe_display, category: p.category })),
    partCount: parts.length,
    results: results.slice(0, 200),
    total: results.length,
    facets,
    regions,
    warning: down.length ? `Results from ${4 - down.length}/4 regions: ${down.join(', ')} did not answer` : null,
  };
}

/**
 * Reads from the region's local copy of the parts catalog (logical replication target):
 * exchange rates, vehicle models and compatible parts. Searches never reach the
 * catalog master (Part 1 section 6.3).
 */
import { readTx } from '../db/router.js';

const FX_CACHE_MS = 30000;
const fxCache = new Map();

/**
 * Returns exchange rates (units per 1 EUR) from a region's catalog copy, cached for 30 s.
 * @param {string} region region code
 * @returns {Promise<object>} currency -> per_eur
 */
export async function fxRates(region) {
  const hit = fxCache.get(region);
  if (hit && Date.now() - hit.at < FX_CACHE_MS) return hit.rates;
  const rates = await readTx(region, {}, 'fx_rate (catalog copy)', async (c) => {
    const { rows } = await c.query('SELECT currency, per_eur FROM fx_rate');
    return Object.fromEntries(rows.map((r) => [r.currency.trim(), r.per_eur]));
  });
  fxCache.set(region, { at: Date.now(), rates });
  return rates;
}

/**
 * Finds the catalog vehicle model that matches a registry record.
 * @param {string} region buyer's region (its catalog copy is used)
 * @param {object} v registry record {make, model, generation, engineCode}
 * @returns {Promise<object|null>} vehicle_model row or null
 */
export async function matchModel(region, v) {
  return readTx(region, {}, 'match vehicle_model (catalog copy)', async (c) => {
    const { rows } = await c.query(
      `SELECT * FROM vehicle_model WHERE make = $1 AND model = $2 AND generation = $3
       ORDER BY (engine = $4) DESC, model_id LIMIT 1`, [v.make, v.model, v.generation, v.engineCode]);
    return rows[0] ?? null;
  });
}

/**
 * Lists makes in the catalog copy (manual vehicle selection when the registry is down).
 * @param {string} region region code
 * @returns {Promise<string[]>} make names
 */
export async function listMakes(region) {
  return readTx(region, {}, 'makes (catalog copy)', async (c) => {
    const { rows } = await c.query('SELECT DISTINCT make FROM vehicle_model ORDER BY make');
    return rows.map((r) => r.make);
  });
}

/**
 * Lists the models of a make in the catalog copy.
 * @param {string} region region code
 * @param {string} make make name
 * @returns {Promise<Array<object>>} vehicle_model rows
 */
export async function listModels(region, make) {
  return readTx(region, {}, 'models (catalog copy)', async (c) => {
    const { rows } = await c.query('SELECT * FROM vehicle_model WHERE make = $1 ORDER BY model, generation, variant', [make]);
    return rows;
  });
}

/**
 * Reads one vehicle model by id.
 * @param {string} region region code
 * @param {number} modelId model id
 * @returns {Promise<object|null>} vehicle_model row
 */
export async function getModel(region, modelId) {
  return readTx(region, {}, 'vehicle_model (catalog copy)', async (c) => {
    const { rows } = await c.query('SELECT * FROM vehicle_model WHERE model_id = $1', [modelId]);
    return rows[0] ?? null;
  });
}

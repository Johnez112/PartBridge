/**
 * Vehicle lookup by registration number (external registry mock) and manual model
 * selection from the local catalog copy when the registry is unavailable (Part 1 10.1, 10.5).
 */
import { Router } from 'express';
import { REGISTRY_URL } from '../config.js';
import { addTrace } from '../db/router.js';
import { api, HttpError } from '../lib/http.js';
import { requireAuth } from '../lib/auth.js';
import { matchModel, listMakes, listModels } from '../services/catalog.js';
import { searchParts } from '../services/search.js';
import { rlsContext } from '../lib/auth.js';

export const vehiclesRouter = Router();
export const searchRouter = Router();

/**
 * Asks the external vehicle registry for a plate (1.5 s timeout).
 * @param {string} country plate country
 * @param {string} plate registration number
 * @returns {Promise<object|null>} registry record, or null when the plate is unknown
 */
async function registryLookup(country, plate) {
  const started = performance.now();
  const url = `${REGISTRY_URL}/registry/v1/vehicles?country=${encodeURIComponent(country)}&plate=${encodeURIComponent(plate)}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
    addTrace({ region: 'EXT', node: 'vehicle-registry', role: 'external API', op: `GET plate ${plate}`, ms: Math.round(performance.now() - started), note: `HTTP ${res.status}` });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`registry answered ${res.status}`);
    return await res.json();
  } catch (err) {
    addTrace({ region: 'EXT', node: 'vehicle-registry', role: 'external API', op: `GET plate ${plate}`, ms: Math.round(performance.now() - started), note: `unavailable: ${err.message}`, error: true });
    throw new HttpError(503, 'The vehicle registry is not available. Choose the make and model manually.', { registryDown: true });
  }
}

vehiclesRouter.get('/lookup', requireAuth(), api(async (req) => {
  const country = String(req.query.country || req.user.country).toUpperCase();
  const plate = String(req.query.plate || '').trim();
  if (!plate) throw new HttpError(400, 'Enter a registration number');
  const vehicle = await registryLookup(country, plate);
  if (!vehicle) throw new HttpError(404, `No vehicle with plate ${plate} in the ${country} registry`);
  const model = await matchModel(req.user.region, vehicle);
  if (!model) throw new HttpError(404, `${vehicle.make} ${vehicle.model} is not in the parts catalog`, { vehicle });
  return { vehicle, model };
}));

vehiclesRouter.get('/makes', requireAuth(), api(async (req) => ({ makes: await listMakes(req.user.region) })));

vehiclesRouter.get('/models', requireAuth(), api(async (req) => {
  if (!req.query.make) throw new HttpError(400, 'make is required');
  return { models: await listModels(req.user.region, String(req.query.make)) };
}));

searchRouter.get('/', requireAuth(), api(async (req) => searchParts(req.user, rlsContext(req.user), req.query)));

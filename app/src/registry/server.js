/**
 * Mock external vehicle registry API (Part 1 section 10.1), run as its own container.
 * Returns make, model, engine and year for a registration number. The data is
 * generated deterministically from seed-data, about 250 plates per country.
 *
 *   GET /registry/v1/vehicles?country=FI&plate=ABC-123  -> 200 vehicle | 404
 *   GET /registry/v1/plates?country=FI&limit=20         -> sample plates (for demos)
 *   GET /health                                         -> 200
 */
import express from 'express';
import { loadSeedData } from '../seed/data.js';
import { buildRegistry, normalizePlate } from '../seed/registry-data.js';

const PORT = Number(process.env.REGISTRY_PORT || 4100);
const registry = buildRegistry(loadSeedData());
const app = express();

app.get('/health', (req, res) => res.json({ ok: true }));

app.get('/registry/v1/vehicles', (req, res) => {
  const country = String(req.query.country || '').toUpperCase();
  const plates = registry.get(country);
  if (!plates) return res.status(400).json({ error: `unknown country ${country}` });
  const vehicle = plates.get(normalizePlate(req.query.plate));
  if (!vehicle) return res.status(404).json({ error: 'plate not found' });
  return res.json(vehicle);
});

app.get('/registry/v1/plates', (req, res) => {
  const country = String(req.query.country || '').toUpperCase();
  const plates = registry.get(country);
  if (!plates) return res.status(400).json({ error: `unknown country ${country}` });
  const limit = Math.min(Number(req.query.limit) || 20, 250);
  return res.json([...plates.values()].slice(0, limit));
});

app.listen(PORT, () => {
  const total = [...registry.values()].reduce((s, m) => s + m.size, 0);
  console.log(`[registry] mock vehicle registry on :${PORT} with ${total} plates`);
});

/**
 * Generates the mock vehicle registry: about 250 plates per country, each pointing to a
 * vehicle (make, model, generation, engine, year). Deterministic, so the registry and the
 * demo script always agree. Used by the vehicle-registry container.
 */
import { createRng, fillPattern, weightedSampler } from './prng.js';
import { buildModels } from './catalog.js';

/**
 * Normalises a plate for lookups: uppercase without spaces or dashes.
 * @param {string} plate plate as typed
 * @returns {string} normalised plate
 */
export function normalizePlate(plate) {
  return String(plate ?? '').toUpperCase().replace(/[\s-]/g, '');
}

/**
 * Builds the registry content.
 * @param {object} data loaded seed data
 * @param {number} [perCountry=250] generated plates per country
 * @param {number} [seed=4100] PRNG seed
 * @returns {Map<string, Map<string, object>>} country -> normalised plate -> vehicle record
 */
export function buildRegistry(data, perCountry = 250, seed = 4100) {
  const rng = createRng(seed);
  const models = buildModels(data.vehicles);
  const sample = weightedSampler(models, (m) => m.popularity);
  const registry = new Map();

  /**
   * Converts a model row and year to the record the registry API returns.
   * @param {string} country country code
   * @param {string} plate plate in display form
   * @param {object} m model row
   * @param {number} year model year
   * @returns {object} registry record
   */
  const record = (country, plate, m, year) => ({
    country, plate, make: m.make, model: m.model, generation: m.generation, variant: m.variant,
    engineCode: m.engine, fuel: m.fuel, powerKw: m.power_kw, year,
  });

  for (const [country, info] of Object.entries(data.countries)) {
    const plates = new Map();
    for (const sp of data.showcase.plates.filter((p) => p.country === country)) {
      const m = models.find((x) => x.key === sp.model && x.engine === sp.engine);
      if (!m) throw new Error(`showcase plate ${sp.plate}: unknown model ${sp.model} ${sp.engine}`);
      plates.set(normalizePlate(sp.plate), record(country, sp.plate, m, sp.year));
    }
    while (plates.size < perCountry) {
      const plate = fillPattern(rng, info.plate.pattern);
      const key = normalizePlate(plate);
      if (plates.has(key)) continue;
      const m = sample(rng);
      plates.set(key, record(country, plate, m, rng.int(m.year_from, m.year_to)));
    }
    registry.set(country, plates);
  }
  return registry;
}

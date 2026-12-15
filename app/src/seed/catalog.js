/**
 * Generates the parts catalog (vehicle_model, part, compatibility, fx_rate,
 * catalog_version) deterministically from seed-data/vehicles.json,
 * part-categories.json, fx-rates.json and showcase.json.
 */
import { fillPattern } from './prng.js';
import { normalizeOe } from '../lib/oe.js';

/**
 * Expands vehicles.json into vehicle_model rows (one row per model generation and engine).
 * @param {object} vehicles parsed vehicles.json
 * @returns {Array<object>} models with model_id, make, model, generation, variant, engine, ...
 */
export function buildModels(vehicles) {
  const rows = [];
  let id = 1;
  for (const m of vehicles.models) {
    const make = vehicles.makes[m.make];
    if (!make) throw new Error(`vehicles.json: make ${m.make} missing from makes`);
    for (const e of m.engines) {
      rows.push({
        model_id: id,
        make: m.make,
        model: m.model,
        generation: m.generation,
        variant: e.variant,
        engine: e.code,
        fuel: e.fuel,
        power_kw: e.powerKw,
        year_from: m.yearFrom,
        year_to: m.yearTo,
        platform: m.platform,
        // not stored, used by the generator:
        makeGroup: make.makeGroup,
        popularity: m.popularity ?? 1,
        key: `${m.make} ${m.model} ${m.generation}`,
      });
      id += 1;
    }
  }
  return rows;
}

/**
 * Groups models by a key function.
 * @param {Array<object>} models vehicle models
 * @param {Function} keyOf model => key
 * @returns {Map<string, Array<object>>} key -> models
 */
function groupBy(models, keyOf) {
  const map = new Map();
  for (const m of models) {
    const k = keyOf(m);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(m);
  }
  return map;
}

/**
 * Resolves a showcase "fits" specification to vehicle models.
 * @param {object} fits {platforms} | {engines} | {models}
 * @param {Array<object>} models all models
 * @returns {Array<object>} matching models
 */
function resolveFits(fits, models) {
  if (fits.platforms) return models.filter((m) => fits.platforms.includes(m.platform));
  if (fits.engines) return models.filter((m) => fits.engines.includes(m.engine));
  if (fits.models) return models.filter((m) => fits.models.includes(m.key));
  throw new Error('showcase part without fits');
}

/**
 * Generates the whole catalog.
 * @param {object} data loaded seed data (see data.js)
 * @param {object} rng random source
 * @param {Date} now seed time (for the catalog version name)
 * @returns {object} {models, parts, compatibility, fxRates, versions}
 */
export function buildCatalog(data, rng, now) {
  const models = buildModels(data.vehicles);
  const byPlatform = groupBy(models, (m) => m.platform);
  const byEngine = groupBy(models, (m) => `${m.makeGroup}|${m.engine}`);
  const byMakeGroup = groupBy(models, (m) => m.makeGroup);
  const usedOe = new Set();
  const parts = [];

  /**
   * Generates a unique OE number for a make.
   * @param {string} make make name
   * @returns {string} OE number in display form
   */
  function newOe(make) {
    const pattern = data.vehicles.makes[make].oePattern;
    for (;;) {
      const oe = fillPattern(rng, pattern);
      if (!usedOe.has(normalizeOe(oe))) {
        usedOe.add(normalizeOe(oe));
        return oe;
      }
    }
  }

  /**
   * Adds a generated part for a group of models.
   * @param {object} cat category from part-categories.json
   * @param {string} scopeKey 'platform:X' or 'engine:G|CODE'
   * @param {Array<object>} groupModels models in the group
   * @returns {void}
   */
  function addGroup(cat, scopeKey, groupModels) {
    for (const position of cat.positions) {
      for (let v = 0; v < (cat.variants || 1); v += 1) {
        // Variant 0 fits the whole group; extra variants fit a random part of it
        // (another model year or trim level).
        let fits = groupModels;
        if (v > 0) {
          fits = groupModels.filter(() => rng.chance(cat.subset ?? 0.5));
          if (fits.length === 0) fits = [rng.pick(groupModels)];
        }
        const make = groupModels[0].make;
        parts.push({
          name: position ? `${cat.name}, ${position}` : cat.name,
          category: cat.category,
          manufacturer: make,
          oe_display: newOe(make),
          scopeKey,
          variant: v,
          cat,
          fits,
          basePriceEur: Math.round(rng.float(cat.priceEur[0], cat.priceEur[1]) * 100) / 100,
        });
      }
    }
  }

  for (const cat of data.categories) {
    if (cat.scope === 'platform') {
      for (const [platform, group] of byPlatform) addGroup(cat, `platform:${platform}`, group);
    } else if (cat.scope === 'engine') {
      for (const [key, group] of byEngine) {
        if (cat.fuel && !cat.fuel.includes(group[0].fuel)) continue;
        addGroup(cat, `engine:${key}`, group);
      }
    } else if (cat.scope === 'makeGroup') {
      for (const [group, all] of byMakeGroup) {
        const groupModels = cat.fuel ? all.filter((m) => cat.fuel.includes(m.fuel)) : all;
        if (groupModels.length > 0) addGroup(cat, `group:${group}`, groupModels);
      }
    } else {
      throw new Error(`unknown scope ${cat.scope} in category ${cat.name}`);
    }
  }

  // Showcase parts: replace the generated part in the same slot, or add a new one.
  const catByName = new Map(data.categories.map((c) => [c.name, c]));
  for (const sp of data.showcase.parts) {
    const fits = resolveFits(sp.fits, models);
    const scopeKey = sp.fits.platforms?.length === 1 ? `platform:${sp.fits.platforms[0]}` : null;
    const existing = scopeKey && parts.find((p) => p.scopeKey === scopeKey && p.name === sp.name && p.variant === 0);
    usedOe.add(normalizeOe(sp.oe));
    if (existing) {
      existing.oe_display = sp.oe;
      existing.showcase = true;
    } else {
      const baseName = sp.name.split(',')[0];
      const cat = catByName.get(baseName) || data.categories.find((c) => c.category === sp.category);
      parts.push({
        name: sp.name, category: sp.category, manufacturer: sp.manufacturer, oe_display: sp.oe,
        scopeKey: 'showcase', variant: 0, cat, fits, showcase: true,
        basePriceEur: Math.round(rng.float(cat.priceEur[0], cat.priceEur[1]) * 100) / 100,
      });
    }
  }

  const compatibility = [];
  parts.forEach((p, i) => {
    p.part_id = i + 1;
    p.oe_number = normalizeOe(p.oe_display);
    // Popular vehicles get more listings and orders.
    p.weight = (p.cat.weight || 1) * p.fits.reduce((s, m) => s + m.popularity, 0) ** 0.5;
    for (const m of p.fits) compatibility.push({ part_id: p.part_id, model_id: m.model_id });
  });

  const fxRates = Object.entries(data.fx).map(([currency, perEur]) => ({ currency, per_eur: perEur, updated_at: now }));
  const versions = [{
    version_id: 1,
    version: `${now.toISOString().slice(0, 10)}.1`,
    published_at: now,
    note: 'Initial catalog import',
    part_count: parts.length,
    model_count: models.length,
  }];
  return { models, parts, compatibility, fxRates, versions };
}

/**
 * Converts generated catalog objects to table rows with only the stored columns.
 * @param {object} catalog result of buildCatalog
 * @returns {object} table name -> rows
 */
export function catalogRows(catalog) {
  return {
    vehicle_model: catalog.models.map((m) => ({
      model_id: m.model_id, make: m.make, model: m.model, generation: m.generation, variant: m.variant,
      engine: m.engine, fuel: m.fuel, power_kw: m.power_kw, year_from: m.year_from, year_to: m.year_to, platform: m.platform,
    })),
    part: catalog.parts.map((p) => ({
      part_id: p.part_id, oe_number: p.oe_number, oe_display: p.oe_display,
      manufacturer: p.manufacturer, name: p.name, category: p.category,
    })),
    compatibility: catalog.compatibility,
    fx_rate: catalog.fxRates,
    catalog_version: catalog.versions,
  };
}

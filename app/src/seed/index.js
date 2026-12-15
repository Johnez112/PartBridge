/**
 * Mock-data generator entry point. Generates the same data on every install (seeded PRNG)
 * and writes it to the catalog master and the four regional primaries.
 * CLI: `node src/seed/index.js --dry` prints the volumes without touching any database.
 */
import bcrypt from 'bcryptjs';
import { loadSeedData } from './data.js';
import { createRng } from './prng.js';
import { buildCatalog, catalogRows } from './catalog.js';
import { buildRegions, REGION_TABLE_ORDER } from './regions.js';
import { bulkInsert } from './insert.js';
import { nodeTx, writerOf } from '../db/router.js';

/** Target volumes (Part 2 plan). Content comes from seed-data/*.json. */
export const SEED_CONFIG = {
  seed: 20261215,
  listings: 45000,
  buyers: 5500,
  orders: 5000,
  reviews: 6000,
  crossRegionShare: 0.3,
  days: 90,
};

/**
 * Generates the catalog and all regional rows in memory.
 * @param {Date} [now] seed time; orders are spread over the 90 days before it
 * @returns {object} {catalog, catalogTables, regions, maxIds, stats}
 */
export function generateAll(now = new Date()) {
  const data = loadSeedData();
  const rng = createRng(SEED_CONFIG.seed);
  const catalog = buildCatalog(data, rng, now);
  // The bcrypt hash is computed once and reused for every generated user.
  const passwordHash = bcrypt.hashSync(data.showcase.password, 10);
  const regional = buildRegions(data, catalog, rng, { ...SEED_CONFIG, now, passwordHash });
  return { catalog, catalogTables: catalogRows(catalog), ...regional };
}

/**
 * Writes the catalog tables to the catalog master in one transaction.
 * @param {object} catalogTables table name -> rows
 * @returns {Promise<object>} table name -> inserted row count
 */
export async function seedCatalog(catalogTables) {
  return nodeTx('catalog', {}, 'seed catalog', async (client) => {
    const counts = {};
    for (const table of ['vehicle_model', 'part', 'compatibility', 'fx_rate', 'catalog_version']) {
      counts[table] = await bulkInsert(client, table, catalogTables[table]);
    }
    return counts;
  }, { dbRole: 'superuser' });
}

/**
 * Writes one region's rows to its primary in one transaction and moves pb_id_seq past
 * the generated ids.
 * @param {string} region region code
 * @param {object} tables table name -> rows
 * @param {number} maxId largest generated id in the region
 * @returns {Promise<object>} table name -> inserted row count
 */
export async function seedRegion(region, tables, maxId) {
  return nodeTx(writerOf(region), {}, `seed region ${region}`, async (client) => {
    const counts = {};
    for (const table of REGION_TABLE_ORDER) counts[table] = await bulkInsert(client, table, tables[table]);
    await client.query("SELECT setval('pb_id_seq', $1)", [maxId]);
    return counts;
  }, { dbRole: 'superuser' });
}

if (process.argv.includes('--dry')) {
  const started = Date.now();
  const out = generateAll();
  console.log(JSON.stringify({
    catalog: Object.fromEntries(Object.entries(out.catalogTables).map(([t, rows]) => [t, rows.length])),
    ...out.stats,
    ms: Date.now() - started,
  }, null, 2));
}

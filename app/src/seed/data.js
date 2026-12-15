/**
 * Loads the mock-data content files from seed-data/ (maintained by the team).
 * The generator never hard-codes such lists; it only reads these files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Returns the seed-data directory: SEED_DATA_DIR, or ../../../seed-data in the repository.
 * @returns {string} absolute directory path
 */
export function seedDataDir() {
  return process.env.SEED_DATA_DIR || path.resolve(here, '..', '..', '..', 'seed-data');
}

/**
 * Reads and parses one JSON file from the seed-data directory.
 * @param {string} name file name, e.g. 'vehicles.json'
 * @returns {object} parsed content
 */
function readJson(name) {
  const file = path.join(seedDataDir(), name);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * Loads all seed-data files.
 * @returns {object} {vehicles, categories, countries, sellers, fx, showcase, reviews}
 */
export function loadSeedData() {
  return {
    vehicles: readJson('vehicles.json'),
    categories: readJson('part-categories.json').categories,
    countries: readJson('countries.json').countries,
    sellers: readJson('sellers.json'),
    fx: readJson('fx-rates.json').rates,
    showcase: readJson('showcase.json'),
    reviews: readJson('reviews.json'),
  };
}

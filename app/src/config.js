/**
 * Static configuration: regions, countries, database nodes and secrets.
 * Node addresses come from environment variables with Docker Compose defaults, so the
 * app can also run against locally started PostgreSQL instances.
 */

/** Region code -> region number, countries and currencies (Part 1 section 7). */
export const REGIONS = {
  FI: { code: 'FI', no: 1, name: 'Finland', countries: ['FI', 'EE'], currencies: ['EUR'] },
  SE: { code: 'SE', no: 2, name: 'Sweden', countries: ['SE', 'DK'], currencies: ['SEK', 'DKK'] },
  NO: { code: 'NO', no: 3, name: 'Norway', countries: ['NO', 'IS'], currencies: ['NOK', 'ISK'] },
  PL: { code: 'PL', no: 4, name: 'Poland', countries: ['PL', 'LT', 'LV'], currencies: ['PLN', 'EUR'] },
};

/** All region codes in display order. */
export const REGION_CODES = ['FI', 'SE', 'NO', 'PL'];

/** Global lock order for 2PC participants (alphabetical), prevents distributed deadlocks. */
export const LOCK_ORDER = ['FI', 'NO', 'PL', 'SE'];

/** Country code -> region code. */
export const COUNTRY_REGION = Object.fromEntries(
  Object.values(REGIONS).flatMap((r) => r.countries.map((c) => [c, r.code])),
);

/** Region number -> region code. */
export const REGION_BY_NO = Object.fromEntries(Object.values(REGIONS).map((r) => [r.no, r.code]));

/** Countries inside the EU (customs union); NO and IS are outside (Part 1 section 11.2). */
export const EU_COUNTRIES = new Set(['FI', 'EE', 'SE', 'DK', 'PL', 'LT', 'LV']);

/**
 * Returns the region code that owns a PartBridge id (id = region_no * 10^9 + sequence).
 * @param {number} id regional row id
 * @returns {string|undefined} region code, e.g. 'PL', or undefined for an invalid id
 */
export function regionOfId(id) {
  return REGION_BY_NO[Math.floor(Number(id) / 1e9)];
}

/**
 * Reads a host:port pair from the environment.
 * @param {string} envName environment variable name
 * @param {string} fallback default "host:port"
 * @returns {{host: string, port: number}} parsed address
 */
function address(envName, fallback) {
  const [host, port] = (process.env[envName] || fallback).split(':');
  return { host, port: Number(port || 5432) };
}

/**
 * Database nodes. name -> { name, region, kind, host, port }.
 * kind is the node's configured role; which node currently accepts writes is decided
 * by the router at runtime (a promoted replica becomes the writer).
 */
export const NODES = {
  catalog: { name: 'catalog', region: 'CATALOG', kind: 'catalog', ...address('NODE_CATALOG', 'catalog-db:5432') },
};
for (const code of REGION_CODES) {
  const lc = code.toLowerCase();
  NODES[`${lc}-primary`] = { name: `${lc}-primary`, region: code, kind: 'primary', ...address(`NODE_${code}_PRIMARY`, `${lc}-primary:5432`) };
  NODES[`${lc}-replica`] = { name: `${lc}-replica`, region: code, kind: 'replica', ...address(`NODE_${code}_REPLICA`, `${lc}-replica:5432`) };
}

/** Database name used on every node. */
export const DB_NAME = process.env.PGDATABASE || 'partbridge';

/** Database login roles used by the application. */
export const DB_ROLES = {
  app: { user: 'pb_app', password: process.env.PB_APP_PASSWORD || 'pb_app_pw' },
  admin: { user: 'pb_admin', password: process.env.PB_ADMIN_PASSWORD || 'pb_admin_pw' },
  // Superuser: setup and seed only.
  superuser: { user: 'postgres', password: process.env.PGPASSWORD_POSTGRES || 'postgres' },
};

/** Host:port of the catalog master as seen from the regional primaries (for CREATE SUBSCRIPTION). */
export const CATALOG_FROM_REGIONS = address('CATALOG_HOST_FROM_REGIONS', process.env.NODE_CATALOG || 'catalog-db:5432');
export const CATALOG_REPL_PASSWORD = process.env.CATALOG_REPL_PASSWORD || 'catalog_repl_pw';

export const PORT = Number(process.env.PORT || 3000);
export const JWT_SECRET = process.env.JWT_SECRET || 'partbridge-dev-secret-change-me';
export const REGISTRY_URL = process.env.REGISTRY_URL || 'http://localhost:4100';
export const ALLOW_FAULT_INJECTION = process.env.ALLOW_FAULT_INJECTION === 'true';
/** Salt for pseudonymous buyer references in seller_order (GDPR data minimisation). */
export const PSEUDONYM_SALT = process.env.PSEUDONYM_SALT || 'partbridge-pseudonym-v1';
/** Commission PartBridge keeps from every seller order. */
export const COMMISSION_RATE = 0.08;

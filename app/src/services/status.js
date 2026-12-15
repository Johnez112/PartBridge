/**
 * Cluster status: streaming replication state per region and catalog copies.
 * Used by GET /api/status (phase 1 gate) and later by the admin region overview.
 */
import { REGION_CODES } from '../config.js';
import { nodeQuery, writerOf, readerOf } from '../db/router.js';

/**
 * Reads the replication and catalog state of one region.
 * @param {string} region region code
 * @returns {Promise<object>} {region, writer, reader, replication[], catalog}
 */
async function regionStatus(region) {
  const writer = writerOf(region);
  const reader = readerOf(region);
  const out = { region, writer, reader };
  try {
    const rep = await nodeQuery(writer,
      `SELECT application_name, state, sync_state,
              EXTRACT(EPOCH FROM replay_lag)::float AS replay_lag_s,
              current_setting('synchronous_standby_names') AS synchronous_standby_names
         FROM pg_stat_replication`, [], { label: 'pg_stat_replication', timeoutMs: 2000 });
    out.replication = rep.rows;
  } catch (err) {
    out.replicationError = err.message;
  }
  try {
    const cat = await nodeQuery(reader,
      `SELECT (SELECT max(version) FROM catalog_version) AS catalog_version,
              (SELECT count(*) FROM part)::int AS parts,
              (SELECT count(*) FROM vehicle_model)::int AS models,
              (SELECT count(*) FROM compatibility)::int AS compatibility,
              (SELECT count(*) FROM listing)::int AS listings`, [], { label: 'catalog copy counts', timeoutMs: 2000 });
    out.catalog = cat.rows[0];
  } catch (err) {
    out.catalogError = err.message;
  }
  return out;
}

/**
 * Reads the status of the catalog master and all four regions in parallel.
 * @returns {Promise<object>} {catalog, regions[]}
 */
export async function clusterStatus() {
  const [catalog, ...regions] = await Promise.allSettled([
    nodeQuery('catalog', `SELECT (SELECT max(version) FROM catalog_version) AS version,
                                 (SELECT count(*) FROM part)::int AS parts`, [], { label: 'catalog master', timeoutMs: 2000 }),
    ...REGION_CODES.map(regionStatus),
  ]);
  return {
    catalog: catalog.status === 'fulfilled' ? catalog.value.rows[0] : { error: catalog.reason.message },
    regions: regions.map((r) => (r.status === 'fulfilled' ? r.value : { error: r.reason.message })),
  };
}

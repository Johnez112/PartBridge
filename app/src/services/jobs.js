/**
 * Periodic background jobs of the application server.
 * - Expired reservations are deleted from every region every 60 s (they already stop
 *   counting at expires_at; this only keeps the table small).
 */
import { REGION_CODES } from '../config.js';
import { writeTx } from '../db/router.js';

/**
 * Deletes reservations that expired more than a minute ago in every reachable region.
 * @returns {Promise<number>} number of deleted rows
 */
export async function purgeExpiredReservations() {
  let deleted = 0;
  await Promise.allSettled(REGION_CODES.map(async (region) => {
    const n = await writeTx(region, { role: 'system' }, 'purge expired reservations', async (c) => {
      const res = await c.query("DELETE FROM reservation WHERE expires_at < now() - interval '1 minute'");
      return res.rowCount;
    }, { syncCommit: 'local' });
    deleted += n;
  }));
  return deleted;
}

/**
 * Starts all periodic jobs.
 * @returns {void}
 */
export function startBackgroundJobs() {
  setInterval(() => { purgeExpiredReservations().catch(() => {}); }, 60000).unref();
}

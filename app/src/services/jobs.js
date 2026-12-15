/**
 * Periodic background jobs of the application server.
 * - In-doubt 2PC transactions older than 60 s are resolved on startup and every 30 s
 *   (Part 1 section 13: the coordinator log decides; no decision = presumed abort).
 * - Expired reservations are deleted from every region every 60 s (they already stop
 *   counting at expires_at; this only keeps the table small).
 */
import { REGION_CODES } from '../config.js';
import { writeTx } from '../db/router.js';
import { recoverInDoubt } from './twopc.js';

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
  /**
   * Runs 2PC recovery and logs what it did.
   * @returns {Promise<void>}
   */
  const recover = async () => {
    const actions = await recoverInDoubt(60);
    if (actions.length) console.log('[recovery]', actions);
  };
  recover().catch((err) => console.error('[recovery] failed', err.message));
  setInterval(() => { recover().catch(() => {}); }, 30000).unref();
  setInterval(() => { purgeExpiredReservations().catch(() => {}); }, 60000).unref();
}

/**
 * Append-only audit log (Part 1 section 5.6): admin region switches, customer service
 * reads of personal data, replica promotions and catalog publications.
 */
import { writeTx } from '../db/router.js';

/**
 * Writes one audit entry into a region's audit_log.
 * @param {string} region region whose audit_log gets the entry (where the data was accessed)
 * @param {object} user token payload of the actor
 * @param {string} action e.g. 'admin.region_switch'
 * @param {object} [details] extra JSON details
 * @returns {Promise<void>}
 */
export async function audit(region, user, action, details = {}) {
  const dbRole = user.role === 'admin' ? 'admin' : 'app';
  await writeTx(region, { role: user.role, userId: user.userId }, `audit: ${action}`, (c) => c.query(
    `INSERT INTO audit_log (actor_user_id, actor_role, actor_region, action, target_region, details)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [user.userId, user.role, user.region, action, region, details],
  ), { dbRole, syncCommit: 'on' });
}

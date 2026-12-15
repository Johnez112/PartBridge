/**
 * Pseudonymous buyer references for seller-side data (GDPR data minimisation, Part 1 11.1).
 * Sellers see 'B-FI-7G3K9QX2' instead of the buyer's id or name.
 */
import { createHmac } from 'node:crypto';
import { PSEUDONYM_SALT } from '../config.js';

/**
 * Returns a stable pseudonym for a buyer that cannot be reversed without the secret salt.
 * @param {number} buyerId buyer id
 * @param {string} region buyer's home region code
 * @returns {string} pseudonymous reference
 */
export function buyerRef(buyerId, region) {
  const digest = createHmac('sha256', PSEUDONYM_SALT).update(String(buyerId)).digest('hex');
  return `B-${region}-${parseInt(digest.slice(0, 10), 16).toString(36).toUpperCase().padStart(8, '0')}`;
}

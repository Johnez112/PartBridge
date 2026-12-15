/**
 * Authentication helpers: JWT tokens and Express middleware.
 * The token carries the user's role, id and home region (Part 1 section 5.4), so every
 * later request is routed to the user's home region without a lookup.
 */
import jwt from 'jsonwebtoken';
import { JWT_SECRET } from '../config.js';
import { HttpError } from './http.js';

/**
 * Signs an access token for a logged-in user.
 * @param {object} user {userId, role, region, country, buyerId, sellerId, name, buyerType}
 * @returns {string} JWT valid for 8 hours
 */
export function signToken(user) {
  return jwt.sign(user, JWT_SECRET, { expiresIn: '8h' });
}

/**
 * Express middleware that requires a valid token and, optionally, one of the given roles.
 * Puts the token payload into req.user.
 * @param {...string} roles allowed roles (none = any logged-in user)
 * @returns {Function} middleware
 */
export function requireAuth(...roles) {
  return (req, res, next) => {
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    try {
      if (!token) throw new HttpError(401, 'Please log in');
      req.user = jwt.verify(token, JWT_SECRET);
    } catch (err) {
      return res.status(401).json({ error: err.status ? err.message : 'Session expired, please log in again' });
    }
    if (roles.length > 0 && !roles.includes(req.user.role)) {
      return res.status(403).json({ error: `This action needs role ${roles.join(' or ')}` });
    }
    return next();
  };
}

/**
 * Builds the row-level security context for a user (app.role, app.user_id, ...).
 * The role 'system' is never taken from a token; server code sets it explicitly.
 * @param {object} user token payload
 * @returns {{role: string, userId: number, buyerId: number|null, sellerId: number|null}} RLS context
 */
export function rlsContext(user) {
  return { role: user.role, userId: user.userId, buyerId: user.buyerId ?? null, sellerId: user.sellerId ?? null };
}

/**
 * Returns the context used by server-side coordinator code (checkout, shipping, stock locks),
 * keeping the user's ids for the audit trail.
 * @param {object} [user] token payload of the user on whose behalf the code runs
 * @returns {object} RLS context with role 'system'
 */
export function systemContext(user) {
  return { role: 'system', userId: user?.userId ?? null, buyerId: user?.buyerId ?? null, sellerId: user?.sellerId ?? null };
}

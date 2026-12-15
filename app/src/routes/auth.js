/**
 * Login and registration (scenario 1, Part 1 figure 1). The chosen country decides the
 * home region, and the user is looked up only in that region's database.
 */
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { COUNTRY_REGION, REGIONS } from '../config.js';
import { readTx, writeTx } from '../db/router.js';
import { api, HttpError } from '../lib/http.js';
import { signToken, requireAuth } from '../lib/auth.js';
import { countryInfo, listCountries } from '../lib/countries.js';

export const authRouter = Router();

/**
 * Builds the session object returned to the client after login or registration.
 * @param {object} row user row (from auth_lookup or insert)
 * @param {string} region home region
 * @param {string|null} buyerType 'private' | 'workshop' | null
 * @returns {object} {token, user}
 */
function session(row, region, buyerType) {
  const user = {
    userId: row.user_id, role: row.role, region, country: row.country.trim(), buyerId: row.buyer_id ?? null,
    sellerId: row.seller_id ?? null, name: row.display_name, buyerType, currency: countryInfo(row.country.trim()).currency,
  };
  return { token: signToken(user), user };
}

authRouter.get('/countries', api(async () => ({ countries: listCountries(), regions: REGIONS })));

authRouter.post('/login', api(async (req) => {
  const { email, password, country } = req.body || {};
  const region = COUNTRY_REGION[country];
  if (!region) throw new HttpError(400, 'Choose your country');
  if (!email || !password) throw new HttpError(400, 'Email and password are required');
  // Only the home region's database is asked (read from its replica).
  const row = await readTx(region, {}, 'auth_lookup(email)', async (c) => {
    const { rows } = await c.query('SELECT * FROM auth_lookup($1)', [email]);
    return rows[0];
  });
  if (!row || !(await bcrypt.compare(password, row.password_hash))) {
    throw new HttpError(401, `No account with this email and password in the ${REGIONS[region].name} region`);
  }
  let buyerType = null;
  if (row.buyer_id) {
    buyerType = await readTx(region, { role: row.role, userId: row.user_id, buyerId: row.buyer_id }, 'buyer type', async (c) => {
      const { rows } = await c.query('SELECT type FROM buyer WHERE buyer_id = $1', [row.buyer_id]);
      return rows[0]?.type ?? null;
    });
  }
  return session(row, region, buyerType);
}));

authRouter.post('/register', api(async (req) => {
  const { email, password, name, country, type = 'private', company, phone, street, postalCode, city } = req.body || {};
  const region = COUNTRY_REGION[country];
  if (!region) throw new HttpError(400, 'Choose your country');
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, 'Enter a valid email');
  if (!password || password.length < 8) throw new HttpError(400, 'Password must have at least 8 characters');
  if (!name) throw new HttpError(400, 'Name is required');
  if (!['private', 'workshop'].includes(type)) throw new HttpError(400, 'Unknown account type');
  if (type === 'workshop' && !company) throw new HttpError(400, 'Company name is required for repair shops');
  const hash = await bcrypt.hash(password, 10);
  // The new account is written to the primary of the chosen home region (Part 1 4.1).
  const row = await writeTx(region, { role: 'system' }, 'register buyer', async (c) => {
    const exists = await c.query('SELECT 1 FROM auth_lookup($1)', [email]);
    if (exists.rowCount > 0) throw new HttpError(409, 'An account with this email already exists');
    const { rows: [b] } = await c.query(
      'INSERT INTO buyer (type, country, home_region) VALUES ($1, $2, $3) RETURNING buyer_id', [type, country, region]);
    await c.query(
      `INSERT INTO buyer_private (buyer_id, full_name, company_name, email, phone, street, postal_code, city, country)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [b.buyer_id, name, company || null, email.toLowerCase(), phone || null, street || null, postalCode || null, city || null, country]);
    const { rows: [u] } = await c.query(
      `INSERT INTO app_user (email, password_hash, role, display_name, country, buyer_id)
       VALUES ($1, $2, 'buyer', $3, $4, $5) RETURNING user_id, role, display_name, country, buyer_id, NULL::bigint AS seller_id`,
      [email.toLowerCase().trim(), hash, company || name, country, b.buyer_id]);
    return u;
  }, { syncCommit: 'on' });
  return session(row, region, type);
}));

authRouter.get('/me', requireAuth(), api(async (req) => ({ user: req.user })));

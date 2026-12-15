/**
 * Cart API: GET (cart with shipments and totals), POST (add + reserve),
 * PATCH (change quantity, re-reserve), DELETE (remove + release).
 */
import { Router } from 'express';
import { api, HttpError } from '../lib/http.js';
import { requireAuth } from '../lib/auth.js';
import { addToCart, loadCart, removeFromCart } from '../services/cart.js';

export const cartRouter = Router();
cartRouter.use(requireAuth('buyer'));

/**
 * Reads and validates the listing id from a request.
 * @param {object} req Express request
 * @returns {number} listing id
 */
function listingIdOf(req) {
  const id = Number(req.body?.listingId ?? req.query.listingId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, 'listingId is required');
  return id;
}

cartRouter.get('/', api(async (req) => loadCart(req.user)));

cartRouter.post('/', api(async (req) => {
  const reservation = await addToCart(req.user, listingIdOf(req), req.body?.quantity ?? 1);
  return { reservation, cart: await loadCart(req.user) };
}));

cartRouter.patch('/', api(async (req) => {
  const reservation = await addToCart(req.user, listingIdOf(req), req.body?.quantity);
  return { reservation, cart: await loadCart(req.user) };
}));

cartRouter.delete('/', api(async (req) => {
  await removeFromCart(req.user, listingIdOf(req));
  return { cart: await loadCart(req.user) };
}));

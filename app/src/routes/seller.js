/**
 * Seller API: own listings, CSV import and seller orders.
 */
import { Router } from 'express';
import { api, HttpError } from '../lib/http.js';
import { requireAuth } from '../lib/auth.js';
import {
  listOwnListings, updateListing, validateImport, publishImport, sampleCsv, listSellerOrders, shipSellerOrder,
} from '../services/seller.js';
import { faultOf } from '../services/twopc.js';

export const sellerRouter = Router();
sellerRouter.use(requireAuth('seller'));

/**
 * Reads a positive integer id from the route parameters.
 * @param {object} req Express request
 * @returns {number} id
 */
function idParam(req) {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, 'Invalid id');
  return id;
}

sellerRouter.get('/listings', api(async (req) => listOwnListings(req.user, req.query)));
sellerRouter.patch('/listings/:id', api(async (req) => ({ listing: await updateListing(req.user, idParam(req), req.body || {}) })));

sellerRouter.post('/import/validate', api(async (req) => {
  const out = await validateImport(req.user, req.body?.csv);
  // The preview shows problem rows first, then the first valid rows.
  const problems = out.rows.filter((r) => r.status !== 'ok');
  const ok = out.rows.filter((r) => r.status === 'ok');
  return { summary: out.summary, seller: out.seller, rows: [...problems, ...ok].slice(0, 300) };
}));
sellerRouter.post('/import/publish', api(async (req) => publishImport(req.user, req.body?.csv)));
sellerRouter.get('/import/sample.csv', async (req, res) => {
  try {
    const csv = await sampleCsv(req.user);
    res.set('content-type', 'text/csv; charset=utf-8').set('content-disposition', 'attachment; filename="partbridge-sample.csv"').send(csv);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

sellerRouter.get('/orders', api(async (req) => listSellerOrders(req.user, req.query)));
sellerRouter.post('/orders/:id/ship', api(async (req) => shipSellerOrder(req.user, idParam(req), req.body, faultOf(req))));

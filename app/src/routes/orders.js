/**
 * Checkout (POST /api/checkout) and buyer / customer-service order views
 * (GET /api/orders, GET /api/orders/:id). Orders live in the buyer's home region.
 */
import { Router } from 'express';
import { readTx } from '../db/router.js';
import { api, HttpError } from '../lib/http.js';
import { requireAuth, rlsContext } from '../lib/auth.js';
import { placeOrder, orderRegion } from '../services/checkout.js';
import { faultOf } from '../services/twopc.js';
import { audit } from '../services/audit.js';

export const checkoutRouter = Router();
export const ordersRouter = Router();

checkoutRouter.post('/', requireAuth('buyer'), api(async (req) => placeOrder(req.user, req.body, faultOf(req))));

ordersRouter.get('/', requireAuth('buyer', 'customer_service'), api(async (req) => {
  const cs = req.user.role === 'customer_service';
  const orders = await readTx(req.user.region, rlsContext(req.user), cs ? 'latest orders of the region' : 'own orders', async (c) => {
    const { rows } = await c.query(
      `SELECT o.order_id, o.status, o.currency, o.total_amount, o.seller_count, o.seller_regions, o.created_at,
              b.type AS buyer_type, b.country AS buyer_country,
              (SELECT json_agg(json_build_object('seller', d.seller_name, 'status', d.status, 'carrier', d.carrier,
                       'from', d.from_country, 'estDays', d.est_days, 'customs', d.customs_required) ORDER BY d.delivery_id)
                 FROM delivery d WHERE d.order_id = o.order_id) AS deliveries
         FROM customer_order o JOIN buyer b ON b.buyer_id = o.buyer_id
        ORDER BY o.created_at DESC
        LIMIT $1`, [cs ? 100 : 50]);
    return rows;
  });
  return { orders };
}));

ordersRouter.get('/:id', requireAuth('buyer', 'customer_service'), api(async (req) => {
  const orderId = Number(req.params.id);
  const region = orderRegion(req.user, orderId);
  const cs = req.user.role === 'customer_service';
  const data = await readTx(region, rlsContext(req.user), 'order with lines, payment, deliveries', async (c) => {
    const { rows: [order] } = await c.query('SELECT * FROM customer_order WHERE order_id = $1', [orderId]);
    if (!order) return null;
    const [lines, payments, deliveries] = await Promise.all([
      c.query('SELECT * FROM order_line WHERE order_id = $1 ORDER BY seller_id, listing_id', [orderId]),
      c.query('SELECT payment_id, method, status, amount, currency, psp_reference, created_at FROM payment WHERE order_id = $1', [orderId]),
      c.query('SELECT * FROM delivery WHERE order_id = $1 ORDER BY delivery_id', [orderId]),
    ].map((p) => p));
    let contact = null;
    if (cs) {
      const { rows: [bp] } = await c.query('SELECT full_name, company_name, email, phone, street, postal_code, city, country FROM buyer_private WHERE buyer_id = $1', [order.buyer_id]);
      contact = bp ?? null;
    }
    return { order, lines: lines.rows, payments: payments.rows, deliveries: deliveries.rows, contact };
  }, { preferWriter: false });
  if (!data) throw new HttpError(404, 'Order not found');
  // Every customer-service read of personal data is written to the audit log (Part 1 5.6).
  if (cs) await audit(region, req.user, 'cs.read_personal_data', { orderId, buyerId: data.order.buyer_id });
  return data;
}));

/**
 * Seller orders and payouts (scenario 6). The seller sees only the seller_order copy in
 * its own region: minimal shipping data and a pseudonymous buyer reference. "Mark shipped"
 * updates seller_order here and the delivery in the buyer's region in one 2PC.
 */
import { api, h, money, when, cc, statusBadge, toast } from '../api.js';

/**
 * Renders the seller orders page.
 * @param {HTMLElement} main container
 * @returns {Promise<void>}
 */
export async function sellerOrdersView(main) {
  let status = '';

  /**
   * Marks an order as shipped.
   * @param {object} o seller order
   * @param {HTMLButtonElement} btn button
   * @returns {Promise<void>}
   */
  const ship = async (o, btn) => {
    btn.disabled = true;
    try {
      const r = await api('POST', `/api/seller/orders/${o.seller_order_id}/ship`, { carrier: o.carrier });
      toast(r.mode === '2pc'
        ? `Shipped (${r.trackingCode}). Two-phase commit updated your region and the buyer's ${r.buyerRegion} region.`
        : `Shipped (${r.trackingCode}). Buyer is in your region: one local transaction.`);
      load();
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  };

  /**
   * Loads and renders the orders.
   * @returns {Promise<void>}
   */
  const load = async () => {
    const d = await api('GET', `/api/seller/orders${status ? `?status=${status}` : ''}`);
    const p = d.payouts;
    main.replaceChildren(
      h('div', { class: 'page-head' }, h('h1', {}, 'Orders'),
        h('select', { style: 'width:auto', onchange: (e) => { status = e.target.value; load(); } },
          [['', 'All'], ['new', 'New'], ['shipped', 'Shipped'], ['delivered', 'Delivered'], ['cancelled', 'Cancelled']].map(([v, t]) => h('option', { value: v, selected: v === status }, t)))),
      p && h('div', { class: 'grid cols-4', style: 'margin-bottom:1rem' },
        h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Payout pending'), h('div', { class: 'price' }, money(p.pending, p.currency.trim()))),
        h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Paid out'), h('div', { class: 'price' }, money(p.paid, p.currency.trim()))),
        h('div', { class: 'card' }, h('div', { class: 'muted' }, 'PartBridge commission (8 %)'), h('div', { class: 'price' }, money(p.commission, p.currency.trim()))),
        h('div', { class: 'card' }, h('div', { class: 'muted' }, 'Buyer data'), h('div', { class: 'small' }, 'Pseudonymous reference + shipping address only (GDPR).'))),
      h('section', { class: 'card' }, d.orders.length === 0 ? h('div', { class: 'empty' }, 'No orders.') : h('table', {},
        h('thead', {}, h('tr', {}, ['Order', 'Buyer', 'Ship to', 'Items', 'Buyer paid', 'Gross / net', 'Status', ''].map((t) => h('th', {}, t)))),
        h('tbody', {}, d.orders.map((o) => {
          const btn = h('button', { class: 'btn small' }, 'Mark shipped');
          btn.addEventListener('click', () => ship(o, btn));
          return h('tr', {},
            h('td', {}, h('div', { class: 'mono' }, o.seller_order_id), h('div', { class: 'muted small' }, when(o.created_at))),
            h('td', {}, h('div', { class: 'mono small' }, o.buyer_ref), h('span', { class: `rg ${o.buyer_region}` }, o.buyer_region)),
            h('td', {}, o.ship_to_name, h('div', { class: 'muted small' }, cc(o.ship_to_country), ` ${o.ship_to_postal_code ?? ''} ${o.ship_to_city ?? ''}`),
              o.customs_required && h('span', { class: 'badge amber' }, 'Customs')),
            h('td', {}, (o.lines || []).map((l) => h('div', { class: 'small' }, `${l.quantity} × ${l.title}`))),
            h('td', { class: 'right' }, money(o.buyer_amount, o.buyer_currency?.trim()), h('div', { class: 'muted small' }, `rate ${o.fx_rate}`)),
            h('td', { class: 'right' }, money(o.gross_amount, o.currency), h('div', { class: 'muted small' }, `net ${money(o.net_amount, o.currency)}`)),
            h('td', {}, statusBadge(o.status), o.tracking_code && h('div', { class: 'muted small mono' }, o.tracking_code)),
            h('td', {}, o.status === 'new' ? btn : statusBadge(o.payout_status)));
        })))),
    );
  };
  await load();
}

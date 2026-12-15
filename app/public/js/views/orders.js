/**
 * Buyer orders, and the region's orders for customer service. Opening an order as
 * customer service shows the buyer's contact data, and that read is audit-logged.
 */
import { api, h, session, money, when, cc, statusBadge, toast } from '../api.js';

/**
 * Renders the orders page.
 * @param {HTMLElement} main container
 * @returns {Promise<void>}
 */
export async function ordersView(main) {
  const cs = session.user.role === 'customer_service';
  const { orders } = await api('GET', '/api/orders');
  const detail = h('section', { class: 'card' }, h('div', { class: 'empty' }, 'Select an order to see its lines, payment and deliveries.'));

  /**
   * Loads and shows one order.
   * @param {number} id order id
   * @returns {Promise<void>}
   */
  const open = async (id) => {
    try {
      const d = await api('GET', `/api/orders/${id}`);
      const o = d.order;
      detail.replaceChildren(
        h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, `Order ${o.order_id}`), statusBadge(o.status), h('span', { class: 'spacer' }), h('span', { class: 'muted' }, when(o.created_at))),
        o.twopc_txid && h('p', { class: 'muted small' }, `Created by two-phase commit ${o.twopc_txid} across ${o.seller_regions.join(', ')} + ${session.user.region}.`),
        d.contact && h('div', { class: 'banner purple' }, h('b', {}, 'Buyer contact (personal data – this read was written to the audit log): '),
          `${d.contact.company_name ? `${d.contact.company_name}, ` : ''}${d.contact.full_name}, ${d.contact.email}, ${d.contact.phone ?? ''}, ${d.contact.street ?? ''} ${d.contact.postal_code ?? ''} ${d.contact.city ?? ''}`),
        h('table', {}, h('thead', {}, h('tr', {}, ['Item', 'Seller', 'Qty', 'Price'].map((t) => h('th', {}, t)))),
          h('tbody', {}, d.lines.map((l) => h('tr', {}, h('td', {}, l.title), h('td', {}, d.deliveries.find((x) => x.seller_id === l.seller_id)?.seller_name ?? l.seller_id),
            h('td', {}, l.quantity), h('td', {}, money(l.price, o.currency), h('div', { class: 'muted small' }, money(l.seller_price, l.seller_currency))))))),
        h('h3', { style: 'margin-top:1rem' }, 'Deliveries'),
        d.deliveries.map((x) => h('div', { class: 'kv' }, h('span', {}, cc(x.from_country), ` ${x.seller_name} · ${x.carrier} · ${x.est_days} d`, x.customs_required ? ' · customs' : ''),
          h('span', {}, statusBadge(x.status), x.tracking_code ? ` ${x.tracking_code}` : ''))),
        h('h3', { style: 'margin-top:1rem' }, 'Payment'),
        d.payments.map((p) => h('div', { class: 'kv' }, h('span', {}, `${p.method} · ${p.psp_reference}`), h('span', {}, statusBadge(p.status), ` ${money(p.amount, p.currency)}`))),
        h('div', { class: 'sumrow total' }, h('span', {}, 'Total'), h('span', {}, money(o.total_amount, o.currency))),
      );
    } catch (err) {
      toast(err.message, true);
    }
  };

  main.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', {}, cs ? `Orders · ${session.user.region} region` : 'My orders'),
      cs && h('span', { class: 'muted' }, 'Customer service sees only the orders stored in its own region.')),
    h('div', { class: 'grid cols-2' },
      h('section', { class: 'card' }, orders.length === 0 ? h('div', { class: 'empty' }, 'No orders yet.') : h('table', {},
        h('thead', {}, h('tr', {}, ['Order', cs ? 'Buyer' : 'Sellers', 'Status', 'Total', 'Created'].map((t) => h('th', {}, t)))),
        h('tbody', {}, orders.map((o) => h('tr', { style: 'cursor:pointer', onclick: () => open(o.order_id) },
          h('td', { class: 'mono' }, o.order_id),
          h('td', {}, cs ? [o.buyer_type === 'workshop' ? 'Shop' : 'Buyer', ' ', cc(o.buyer_country)] : `${o.seller_count} (${o.seller_regions.join(', ')})`),
          h('td', {}, statusBadge(o.status)),
          h('td', { class: 'right' }, money(o.total_amount, o.currency)),
          h('td', { class: 'muted' }, when(o.created_at))))))),
      detail),
  );
}

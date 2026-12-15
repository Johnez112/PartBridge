/**
 * Seller's own listings. Row-level security limits the list to the seller's rows; price
 * and stock changes are committed with synchronous_commit = remote_apply, so buyers see
 * them immediately (R2).
 */
import { api, h, money, num, statusBadge, toast, when } from '../api.js';

/**
 * Renders the products page.
 * @param {HTMLElement} main container
 * @returns {Promise<void>}
 */
export async function sellerProductsView(main) {
  let q = '';
  let status = '';
  let offset = 0;
  const box = h('section', { class: 'card' });
  const head = h('div', { class: 'page-head' });

  /**
   * Opens a small inline editor for price and quantity.
   * @param {object} l listing row
   * @returns {Promise<void>}
   */
  const edit = async (l) => {
    const price = prompt(`New price (${l.currency}) for ${l.title}`, l.price);
    if (price === null) return;
    const quantity = prompt('Stock quantity', l.quantity);
    if (quantity === null) return;
    try {
      await api('PATCH', `/api/seller/listings/${l.listing_id}`, { price: Number(price), quantity: Number(quantity) });
      toast('Saved – visible to buyers immediately (remote_apply)');
      load();
    } catch (err) {
      toast(err.message, true);
    }
  };

  /**
   * Activates or deactivates a listing.
   * @param {object} l listing row
   * @returns {Promise<void>}
   */
  const toggle = async (l) => {
    try {
      await api('PATCH', `/api/seller/listings/${l.listing_id}`, { status: l.status === 'active' ? 'inactive' : 'active' });
      load();
    } catch (err) {
      toast(err.message, true);
    }
  };

  /**
   * Loads one page of listings and renders it.
   * @returns {Promise<void>}
   */
  const load = async () => {
    const p = new URLSearchParams({ q, offset, limit: 50 });
    if (status) p.set('status', status);
    const d = await api('GET', `/api/seller/listings?${p}`);
    head.replaceChildren(h('h1', {}, 'Products'), h('span', { class: 'muted' }, `${d.seller.company} · ${d.seller.city} · ${num(d.total)} listings`),
      h('span', { class: 'spacer' }), h('a', { class: 'btn', href: '#/seller/import' }, 'Import CSV'));
    const search = h('input', { type: 'text', value: q, placeholder: 'Search title, SKU or OE number', style: 'max-width:340px' });
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter') { q = search.value; offset = 0; load(); } });
    const statusSel = h('select', { style: 'width:auto', onchange: (e) => { status = e.target.value; offset = 0; load(); } },
      [['', 'All statuses'], ['active', 'Active'], ['inactive', 'Inactive'], ['sold_out', 'Sold out']].map(([v, t]) => h('option', { value: v, selected: v === status }, t)));
    box.replaceChildren(
      h('div', { class: 'row', style: 'margin-bottom:.8rem' }, search, statusSel, h('span', { class: 'spacer' }),
        h('button', { class: 'btn ghost small', disabled: offset === 0, onclick: () => { offset = Math.max(0, offset - 50); load(); } }, '← Prev'),
        h('span', { class: 'muted small' }, `${d.total ? offset + 1 : 0}–${Math.min(offset + 50, d.total)} of ${num(d.total)}`),
        h('button', { class: 'btn ghost small', disabled: offset + 50 >= d.total, onclick: () => { offset += 50; load(); } }, 'Next →')),
      h('table', {}, h('thead', {}, h('tr', {}, ['SKU', 'OE number', 'Title', 'Condition', 'Stock', 'Reserved', 'Price', 'Status', 'Updated', ''].map((t) => h('th', {}, t)))),
        h('tbody', {}, d.listings.map((l) => h('tr', {},
          h('td', { class: 'mono' }, l.sku), h('td', { class: 'mono' }, l.oe_display || '–'), h('td', {}, l.title),
          h('td', {}, l.condition), h('td', { class: 'right' }, l.quantity), h('td', { class: 'right' }, l.reserved || ''),
          h('td', { class: 'right price' }, money(l.price, l.currency)), h('td', {}, statusBadge(l.status)),
          h('td', { class: 'muted small' }, when(l.updated_at)),
          h('td', {}, h('div', { class: 'row', style: 'gap:.4rem;flex-wrap:nowrap' },
            h('button', { class: 'btn small', onclick: () => edit(l) }, 'Edit'),
            l.status !== 'sold_out' && h('button', { class: 'btn ghost small', onclick: () => toggle(l) }, l.status === 'active' ? 'Hide' : 'Show'))))))),
    );
  };
  main.replaceChildren(head, box);
  await load();
}

/**
 * PartBridge single-page app: hash router, top bar per role and the Database activity
 * panel that shows which region, node and role served every API call.
 */
import { h, session, setSession, onTrace } from './api.js';
import { loginView } from './views/login.js';
import { searchView } from './views/search.js';
import { cartView } from './views/cart.js';
import { ordersView } from './views/orders.js';
import { sellerProductsView } from './views/seller-products.js';
import { sellerImportView } from './views/seller-import.js';
import { sellerOrdersView } from './views/seller-orders.js';
import { adminRegionsView } from './views/admin-regions.js';
import { adminAuditView } from './views/admin-audit.js';

/** Route table: hash -> {view, roles, nav label}. */
const ROUTES = {
  '#/login': { view: loginView, roles: null },
  '#/search': { view: searchView, roles: ['buyer'], nav: 'Search parts' },
  '#/cart': { view: cartView, roles: ['buyer'] },
  '#/orders': { view: ordersView, roles: ['buyer', 'customer_service'], nav: 'Orders' },
  '#/seller/products': { view: sellerProductsView, roles: ['seller'], nav: 'Products' },
  '#/seller/import': { view: sellerImportView, roles: ['seller'], nav: 'Import' },
  '#/seller/orders': { view: sellerOrdersView, roles: ['seller'], nav: 'Orders' },
  '#/admin/regions': { view: adminRegionsView, roles: ['admin'], nav: 'Regions' },
  '#/admin/audit': { view: adminAuditView, roles: ['admin'], nav: 'Audit log' },
};

/** Default page per role after login. */
const HOME = { buyer: '#/search', seller: '#/seller/products', customer_service: '#/orders', admin: '#/admin/regions' };

/** Shared UI state other views can update (cart count in the top bar). */
export const ui = { cartCount: null };

/**
 * Returns the start page of the logged-in user.
 * @returns {string} hash route
 */
export function homeRoute() {
  return session.user ? HOME[session.user.role] || '#/login' : '#/login';
}

/**
 * Renders the top bar: logo, navigation for the role, region/currency pill, cart, user.
 * @returns {void}
 */
export function renderTopbar() {
  const bar = document.getElementById('topbar');
  const u = session.user;
  const roleTag = u && u.role !== 'buyer' ? { seller: 'Seller', admin: 'Admin', customer_service: 'Customer service' }[u.role] : null;
  const links = u ? Object.entries(ROUTES).filter(([, r]) => r.nav && r.roles.includes(u.role)) : [];
  const initials = u ? u.name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase() : '';
  bar.replaceChildren(
    h('a', { class: 'logo', href: u ? homeRoute() : '#/login' }, h('span', { class: 'bars' }, h('i'), h('i')), 'PartBridge'),
    roleTag && h('span', { class: 'role-tag' }, roleTag),
    h('nav', {}, links.map(([hash, r]) => h('a', { href: hash, class: location.hash.startsWith(hash) ? 'active' : '' }, r.nav))),
    h('span', { class: 'spacer' }),
    u && h('span', { class: 'pill', title: 'Your home region: every request is routed to this region' },
      h('span', { class: 'cc' }, u.country), `${u.region} region · ${u.currency}`),
    u && u.role === 'buyer' && h('a', { class: 'pill', href: '#/cart' }, `🛒 Cart${ui.cartCount !== null ? ` (${ui.cartCount})` : ''}`),
    u && h('button', {
      class: 'pill', title: 'Log out',
      onclick: () => { setSession(null); ui.cartCount = null; location.hash = '#/login'; },
    }, h('span', { class: 'avatar' }, initials), u.name),
  );
}

// ------------------------------------------------------------------ Database activity panel

const trace = document.getElementById('trace');
let traceOpen = localStorage.getItem('pb.traceOpen') !== 'false';

/**
 * Shows the trace of the latest API call in the Database activity panel.
 * @param {string} label request label, e.g. "POST /api/checkout"
 * @param {Array<object>} entries trace entries
 * @param {number} ms total server time
 * @param {number} status HTTP status
 * @returns {void}
 */
function showTrace(label, entries, ms, status) {
  if (!entries) return;
  const regions = [...new Set(entries.map((e) => e.region).filter((r) => r && r !== 'EXT'))];
  trace.className = traceOpen ? '' : 'collapsed';
  trace.replaceChildren(
    h('div', { class: 'head', onclick: () => { traceOpen = !traceOpen; localStorage.setItem('pb.traceOpen', traceOpen); trace.className = traceOpen ? '' : 'collapsed'; } },
      h('span', {}, '▦ Database activity'),
      h('span', { class: 'mono' }, label), h('span', {}, `HTTP ${status} · ${ms ?? '?'} ms · ${entries.length} operations · regions: ${regions.join(', ') || '–'}`),
      h('span', { class: 'spacer' }), h('span', {}, traceOpen ? '▾ hide' : '▴ show')),
    h('div', { class: 'body' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Region', 'Node', 'Role', 'Operation', 'ms', 'Note'].map((t) => h('th', {}, t)))),
      h('tbody', {}, entries.map((e) => h('tr', { class: e.error ? 'e' : e.twopc === 'prepare' ? 'p' : e.twopc === 'commit' ? 'c' : '' },
        h('td', {}, h('span', { class: `rg ${e.region}` }, e.region)),
        h('td', { class: 'mono' }, e.node), h('td', {}, e.role), h('td', { class: 'mono' }, e.op),
        h('td', { class: 'right' }, e.ms), h('td', { class: 'muted' }, e.note || '')))))),
  );
}
onTrace(showTrace);
showTrace('–', [], 0, '–');

// ------------------------------------------------------------------ router

/**
 * Renders the view of the current hash route (with a role check).
 * @returns {Promise<void>}
 */
async function route() {
  const key = Object.keys(ROUTES).find((k) => location.hash.split('?')[0] === k);
  if (!key) { location.hash = homeRoute(); return; }
  const r = ROUTES[key];
  if (r.roles && (!session.user || !r.roles.includes(session.user.role))) { location.hash = session.user ? homeRoute() : '#/login'; return; }
  if (!r.roles && session.user) { location.hash = homeRoute(); return; }
  renderTopbar();
  const main = document.getElementById('view');
  main.replaceChildren(h('div', { class: 'empty' }, 'Loading…'));
  try {
    await r.view(main);
  } catch (err) {
    main.replaceChildren(h('div', { class: 'banner red' }, err.message));
  }
  main.focus();
}

window.addEventListener('hashchange', route);
route();

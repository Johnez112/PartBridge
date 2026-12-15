/**
 * Frontend API client and small shared helpers (DOM builder, money formatting, toasts).
 * Every API response carries a `trace` of database operations, which is handed to the
 * Database activity panel.
 */

const nativeReplaceChildren = Element.prototype.replaceChildren;
/**
 * replaceChildren that, like h(), skips null/undefined/false and flattens arrays, so
 * views can write `cond && h(...)` as a child.
 * @param {...*} nodes children
 * @returns {void}
 */
Element.prototype.replaceChildren = function replaceChildren(...nodes) {
  nativeReplaceChildren.apply(this, nodes.flat(Infinity).filter((n) => n !== null && n !== undefined && n !== false));
};

const listeners = new Set();
export const session = JSON.parse(localStorage.getItem('pb.session') || 'null') || { token: null, user: null };

/**
 * Stores the logged-in session (token + user) in localStorage.
 * @param {object|null} s {token, user} or null to log out
 * @returns {void}
 */
export function setSession(s) {
  session.token = s?.token ?? null;
  session.user = s?.user ?? null;
  if (s) localStorage.setItem('pb.session', JSON.stringify(s));
  else localStorage.removeItem('pb.session');
}

/**
 * Registers a callback for traces of API calls.
 * @param {Function} fn (label, trace, ms) => void
 * @returns {void}
 */
export function onTrace(fn) {
  listeners.add(fn);
}

/**
 * Calls the backend API.
 * @param {string} method HTTP method
 * @param {string} path path starting with /api
 * @param {object} [body] JSON body
 * @param {object} [headers] extra headers (e.g. X-Fault)
 * @returns {Promise<object>} parsed JSON; throws Error with .status and .data on failure
 */
export async function api(method, path, body, headers = {}) {
  const res = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', ...(session.token ? { authorization: `Bearer ${session.token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (data.trace) listeners.forEach((fn) => fn(`${method} ${path.split('?')[0]}`, data.trace, data.ms, res.status));
  if (res.status === 401 && session.token) {
    setSession(null);
    location.hash = '#/login';
  }
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

/**
 * Downloads a file from the API with the session token (for CSV downloads).
 * @param {string} path API path
 * @returns {Promise<string>} file text
 */
export async function apiText(path) {
  const res = await fetch(path, { headers: { authorization: `Bearer ${session.token}` } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/**
 * Creates a DOM element: h('div', {class: 'x', onclick: fn}, 'text', child).
 * @param {string} tag tag name
 * @param {object} [attrs] attributes; on* keys become event listeners
 * @param {...*} children strings, nodes, arrays, null/false (skipped)
 * @returns {HTMLElement} element
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  /**
   * Appends one child (recursing into arrays, skipping empty values).
   * @param {*} c child
   * @returns {void}
   */
  const add = (c) => {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) c.forEach(add);
    else el.append(c instanceof Node ? c : String(c));
  };
  children.forEach(add);
  return el;
}

const SYMBOLS = { EUR: '€', PLN: 'zł', SEK: 'kr', NOK: 'kr', DKK: 'kr', ISK: 'kr' };

/**
 * Formats money like the mockups: "1 240.00 zł", "48.00 €".
 * @param {number} amount amount
 * @param {string} currency currency code
 * @returns {string} formatted amount
 */
export function money(amount, currency) {
  if (amount === null || amount === undefined || Number.isNaN(Number(amount))) return '–';
  const decimals = currency === 'ISK' ? 0 : 2;
  const [int, dec] = Number(amount).toFixed(decimals).split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${grouped}${dec ? `.${dec}` : ''} ${SYMBOLS[currency] || currency}`;
}

/**
 * Formats a number with thin thousands separators.
 * @param {number} n number
 * @returns {string} formatted number
 */
export function num(n) {
  return n === null || n === undefined ? '–' : String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/**
 * Formats a timestamp as a short local date and time.
 * @param {string} iso ISO timestamp
 * @returns {string} e.g. "15.12. 22:39"
 */
export function when(iso) {
  if (!iso) return '–';
  const d = new Date(iso);
  return `${d.getDate()}.${d.getMonth() + 1}. ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Shows a short message in the top-right corner.
 * @param {string} text message
 * @param {boolean} [error] red error style
 * @returns {void}
 */
export function toast(text, error = false) {
  const el = h('div', { class: error ? 'error' : '' }, text);
  document.getElementById('toast').append(el);
  setTimeout(() => el.remove(), error ? 7000 : 3500);
}

/**
 * Returns a country badge element.
 * @param {string} code country code
 * @returns {HTMLElement} badge
 */
export function cc(code) {
  return h('span', { class: 'cc' }, code);
}

/** Badge colours for order / delivery statuses. */
export const STATUS_BADGE = {
  paid: 'green', delivered: 'green', shipped: 'teal', partially_shipped: 'teal', new: 'amber', pending: 'amber',
  authorized: 'amber', captured: 'green', cancelled: 'red', voided: 'red', active: 'green', inactive: 'grey', sold_out: 'red',
};

/**
 * Returns a status badge.
 * @param {string} status status code
 * @returns {HTMLElement} badge
 */
export function statusBadge(status) {
  const label = String(status || '').replace(/_/g, ' ');
  return h('span', { class: `badge ${STATUS_BADGE[status] || 'grey'}` }, label.charAt(0).toUpperCase() + label.slice(1));
}

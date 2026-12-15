/**
 * Search parts by registration number (scenario 2, Part 1 figure 2).
 * Plate -> registry -> vehicle model; compatible parts from the local catalog copy;
 * listings from all four regions' replicas; prices in the buyer's currency.
 * If the registry is down, the buyer picks make and model manually.
 */
import { api, h, session, money, cc, toast } from '../api.js';
import { ui, renderTopbar } from '../app.js';

const PLATE_LABEL = { FI: 'FIN', EE: 'EST', SE: 'S', DK: 'DK', NO: 'N', IS: 'IS', PL: 'PL', LT: 'LT', LV: 'LV' };
const COUNTRY_NAMES = { FI: 'Finland', EE: 'Estonia', SE: 'Sweden', DK: 'Denmark', NO: 'Norway', IS: 'Iceland', PL: 'Poland', LT: 'Lithuania', LV: 'Latvia' };

/** Search state kept while navigating between pages. */
const state = {
  plate: '', model: null, vehicle: null, q: '', sort: 'price',
  conditions: new Set(['new', 'used']), maxDays: null, countries: null, result: null,
};

/**
 * Renders the search page.
 * @param {HTMLElement} main container
 * @returns {Promise<void>}
 */
export async function searchView(main) {
  const user = session.user;
  if (ui.cartCount === null) {
    api('GET', '/api/cart').then((c) => { ui.cartCount = c.summary.itemCount; renderTopbar(); }).catch(() => {});
  }
  const plateInput = h('input', { type: 'text', value: state.plate, placeholder: 'ABC-123', 'aria-label': 'Registration number' });
  const partInput = h('input', { type: 'text', value: state.q, placeholder: '🔍  Part name or OE number, e.g. Brake caliper', 'aria-label': 'Part' });
  const vehicleBox = h('div');
  const filters = h('aside', { class: 'card filters' });
  const results = h('section', { class: 'card' });

  /**
   * Shows the vehicle box: match, manual selection, or empty.
   * @returns {void}
   */
  const renderVehicle = () => {
    if (state.model) {
      const m = state.model;
      vehicleBox.replaceChildren(h('div', { class: 'vehicle' },
        h('span', { class: 'match' }, state.vehicle ? '✓ Match' : '✓ Selected'),
        h('b', { style: 'font-size:1.15rem' }, `${m.make} ${m.model} ${m.generation} ${m.variant}`),
        h('span', { class: 'muted' }, `${state.vehicle?.year ?? `${m.year_from}–${m.year_to}`} · ${m.power_kw} kW · ${m.fuel} · engine code ${m.engine}`),
        h('span', { class: 'spacer' }),
        h('a', { href: '#/search', onclick: (e) => { e.preventDefault(); manualSelect(); } }, 'Change vehicle')));
    } else {
      vehicleBox.replaceChildren(h('div', { class: 'vehicle none' }, 'Enter a registration number, or ',
        h('a', { href: '#/search', onclick: (e) => { e.preventDefault(); manualSelect(); } }, 'choose the vehicle manually')));
    }
  };

  /**
   * Shows make and model selects from the local catalog copy (registry fallback).
   * @param {string} [reason] message shown above the selects
   * @returns {Promise<void>}
   */
  const manualSelect = async (reason) => {
    const { makes } = await api('GET', '/api/vehicles/makes');
    const makeSel = h('select', {}, h('option', { value: '' }, 'Make…'), makes.map((m) => h('option', { value: m }, m)));
    const modelSel = h('select', { disabled: true }, h('option', { value: '' }, 'Model…'));
    let models = [];
    makeSel.addEventListener('change', async () => {
      ({ models } = await api('GET', `/api/vehicles/models?make=${encodeURIComponent(makeSel.value)}`));
      modelSel.replaceChildren(h('option', { value: '' }, 'Model…'), models.map((m) => h('option', { value: m.model_id },
        `${m.model} ${m.generation} ${m.variant} (${m.engine}, ${m.year_from}–${m.year_to})`)));
      modelSel.disabled = false;
    });
    modelSel.addEventListener('change', () => {
      state.model = models.find((m) => String(m.model_id) === modelSel.value) || null;
      state.vehicle = null;
      renderVehicle();
      runSearch();
    });
    vehicleBox.replaceChildren(h('div', { class: 'vehicle none', style: 'gap:.6rem' },
      reason && h('span', { class: 'badge amber' }, reason), makeSel, modelSel));
  };

  /**
   * Looks up the plate in the registry and searches compatible parts.
   * @returns {Promise<void>}
   */
  const lookup = async () => {
    state.plate = plateInput.value.trim().toUpperCase();
    if (!state.plate) return;
    try {
      const r = await api('GET', `/api/vehicles/lookup?country=${user.country}&plate=${encodeURIComponent(state.plate)}`);
      state.vehicle = r.vehicle;
      state.model = r.model;
      renderVehicle();
      runSearch();
    } catch (err) {
      if (err.data?.registryDown) manualSelect('Registry unavailable – choose manually');
      else toast(err.message, true);
    }
  };

  /**
   * Runs the distributed search with the current filters.
   * @returns {Promise<void>}
   */
  const runSearch = async () => {
    state.q = partInput.value.trim();
    if (!state.model && !state.q) { renderResults(); return; }
    const p = new URLSearchParams();
    if (state.model) p.set('modelId', state.model.model_id);
    if (state.q) p.set('q', state.q);
    p.set('sort', state.sort);
    results.replaceChildren(h('div', { class: 'empty' }, 'Searching four regions…'));
    try {
      state.result = await api('GET', `/api/search?${p}`);
      state.countries = null; // new result: every seller country selected again
    } catch (err) {
      state.result = null;
      toast(err.message, true);
    }
    renderFilters();
    renderResults();
  };

  /**
   * Adds a listing to the cart (reserves it in the seller's region for 10 minutes).
   * @param {object} r search result row
   * @param {HTMLButtonElement} btn the clicked button
   * @returns {Promise<void>}
   */
  const add = async (r, btn) => {
    btn.disabled = true;
    try {
      const out = await api('POST', '/api/cart', { listingId: r.listingId, quantity: 1 });
      ui.cartCount = out.cart.summary.itemCount;
      renderTopbar();
      toast(`${r.title} reserved for you for 10 minutes (${r.region} region)`);
      btn.textContent = '✓ In cart';
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  };

  /**
   * Returns the results after the client-side filters (condition, delivery, country).
   * @returns {Array<object>} visible rows
   */
  const visible = () => (state.result?.results || []).filter((r) => state.conditions.has(r.condition)
    && (!state.maxDays || r.deliveryDays <= state.maxDays)
    && (!state.countries || state.countries.has(r.sellerCountry)));

  /**
   * Renders the filter sidebar with counts.
   * @returns {void}
   */
  const renderFilters = () => {
    const f = state.result?.facets || { condition: {}, delivery: {}, countries: {} };
    const countries = Object.keys(f.countries || {}).sort();
    if (!state.countries) state.countries = new Set(countries);
    /**
     * Builds one checkbox row.
     * @param {string} label text
     * @param {boolean} checked state
     * @param {number} count count shown on the right
     * @param {Function} onchange handler(checked)
     * @returns {HTMLElement} row
     */
    const box = (label, checked, count, onchange) => h('label', { class: 'check' },
      h('input', { type: 'checkbox', checked, onchange: (e) => { onchange(e.target.checked); renderFilters(); renderResults(); } }),
      label, h('span', { class: 'count' }, count ?? 0));
    filters.replaceChildren(
      h('h3', {}, 'Condition'),
      ['new', 'used'].map((c) => box(c === 'new' ? 'New' : 'Used', state.conditions.has(c), f.condition?.[c],
        (on) => (on ? state.conditions.add(c) : state.conditions.delete(c)))),
      h('h3', {}, 'Delivery time'),
      [[2, '1–2 days', f.delivery?.['1-2']], [3, '3 days or less', f.delivery?.['3']], [null, 'Any', f.delivery?.any]].map(([d, label, n]) => box(label, state.maxDays === d, n, () => { state.maxDays = d; })),
      h('h3', {}, 'Seller country'),
      countries.length === 0 && h('p', { class: 'muted small' }, '–'),
      countries.map((c) => box(COUNTRY_NAMES[c] || c, state.countries.has(c), f.countries[c],
        (on) => (on ? state.countries.add(c) : state.countries.delete(c)))),
      h('h3', {}, 'Regions answered'),
      (state.result?.regions || []).map((r) => h('div', { class: 'kv small' }, h('span', {}, h('span', { class: `rg ${r.region}` }, r.region)),
        h('span', {}, r.ok ? `${r.count} listings · ${r.ms ?? 0} ms` : h('span', { class: 'badge red' }, 'no answer')))),
    );
  };

  /**
   * Renders the results table.
   * @returns {void}
   */
  const renderResults = () => {
    const res = state.result;
    if (!res) {
      results.replaceChildren(h('div', { class: 'empty' }, 'Search by registration number (try ', h('b', {}, 'ABC-123'), ') or by part name / OE number.'));
      return;
    }
    const rows = visible();
    const oeLine = res.parts.length === 1 ? `OE number ${res.parts[0].oe}` : `${res.partCount} catalogue parts`;
    const fits = state.model ? ` · fits ${state.model.model} ${state.model.generation} ${state.model.year_from}–${state.model.year_to}` : '';
    const sortSel = h('select', { style: 'width:auto', onchange: (e) => { state.sort = e.target.value; runSearch(); } },
      [['price', 'Sort: Price'], ['delivery', 'Sort: Delivery time'], ['price_delivery', 'Sort: Price + delivery']].map(([v, l]) => h('option', { value: v, selected: state.sort === v }, l)));
    results.replaceChildren(
      res.warning && h('div', { class: 'banner amber' }, `⚠ ${res.warning}. Listings of that region are missing.`),
      h('div', { class: 'row', style: 'margin-bottom:.5rem' }, h('h2', { style: 'margin:0' }, `${rows.length} compatible parts`),
        h('span', { class: 'muted' }, oeLine + fits), h('span', { class: 'spacer' }), sortSel),
      rows.length === 0 ? h('div', { class: 'empty' }, 'No listings match. Try another part or remove filters.') : h('table', {},
        h('thead', {}, h('tr', {}, ['', 'Part', 'Seller', 'Condition', 'Delivery', 'Stock', 'Price', ''].map((t, i) => h('th', { class: i >= 5 && i < 7 ? 'right' : '' }, t)))),
        h('tbody', {}, rows.map((r) => {
          const btn = h('button', { class: 'btn small' }, 'Add');
          btn.addEventListener('click', () => add(r, btn));
          return h('tr', {},
            h('td', {}, h('div', { class: 'thumb' }, '⚙')),
            h('td', {}, h('b', {}, r.title), h('div', { class: 'muted small' }, r.description || r.partName, r.oe ? ` · OE ${r.oe}` : '')),
            h('td', {}, r.seller, h('div', { class: 'small muted' }, cc(r.sellerCountry), ` ${r.warehouseCity}`)),
            h('td', {}, h('span', { class: `badge ${r.condition === 'new' ? 'green' : 'amber'}` }, r.condition === 'new' ? 'New' : 'Used')),
            h('td', {}, `${r.deliveryDays} day${r.deliveryDays > 1 ? 's' : ''}`),
            h('td', { class: 'right' }, r.available),
            h('td', { class: 'right' }, h('div', { class: 'price' }, money(r.price, r.currency)),
              r.originalCurrency !== r.currency && h('div', { class: 'muted small' }, money(r.originalPrice, r.originalCurrency))),
            h('td', { class: 'right' }, btn));
        }))),
    );
  };

  plateInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') lookup(); });
  partInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') runSearch(); });

  main.replaceChildren(
    h('div', { class: 'search-top' },
      h('div', {}, h('label', {}, 'Registration number'),
        h('div', { class: 'plate' }, h('span', { class: 'eu' }, PLATE_LABEL[user.country] || user.country), plateInput)),
      h('div', {}, h('label', {}, 'Vehicle'), vehicleBox),
      h('div', { class: 'partbox' }, h('label', {}, 'Part'), partInput)),
    h('div', { class: 'row', style: 'margin-bottom:1rem' },
      h('button', { class: 'btn', onclick: lookup }, 'Find vehicle'),
      h('button', { class: 'btn ghost', onclick: runSearch }, 'Search parts'),
      h('span', { class: 'muted small' }, 'Compatibility is read from your region\'s local catalogue copy; listings from all four regions\' replicas in parallel.')),
    h('div', { class: 'search-body' }, filters, results),
  );
  renderVehicle();
  renderFilters();
  renderResults();
}

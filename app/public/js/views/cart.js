/**
 * Cart and checkout (scenario 4, Part 1 figure 4): one shipment per seller, reservation
 * countdown, shipping, VAT, payment method and "Place order" (two-phase commit across the
 * buyer's and the sellers' regions).
 */
import { api, h, session, money, cc, toast } from '../api.js';
import { ui, renderTopbar } from '../app.js';

const METHOD_LABEL = { invoice: 'Invoice (B2B)', card: 'Card', mobilepay: 'MobilePay', online_bank: 'Online bank', swish: 'Swish', vipps: 'Vipps', blik: 'BLIK' };
let countdownTimer = null;

/**
 * Formats the time left until a reservation expires.
 * @param {string} iso expiry timestamp
 * @returns {string} "mm:ss" or "expired"
 */
function timeLeft(iso) {
  const s = Math.floor((new Date(iso) - Date.now()) / 1000);
  if (s <= 0) return 'expired';
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Renders the cart / checkout page.
 * @param {HTMLElement} main container
 * @returns {Promise<void>}
 */
export async function cartView(main) {
  const user = session.user;
  let cart = await api('GET', '/api/cart');
  let method = null;
  let fault = '';
  clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    document.querySelectorAll('[data-expires]').forEach((el) => { el.textContent = timeLeft(el.dataset.expires); });
    if (!document.querySelector('[data-expires]')) clearInterval(countdownTimer);
  }, 1000);

  /**
   * Applies a cart response and re-renders.
   * @param {object} c cart from the API
   * @returns {void}
   */
  const apply = (c) => {
    cart = c;
    ui.cartCount = c.summary.itemCount;
    renderTopbar();
    render();
  };

  /**
   * Changes the quantity of an item (re-reserves in the seller's region).
   * @param {object} item cart item
   * @param {number} qty new quantity
   * @returns {Promise<void>}
   */
  const setQty = async (item, qty) => {
    try {
      if (qty < 1) apply((await api('DELETE', `/api/cart?listingId=${item.listingId}`)).cart);
      else apply((await api('PATCH', '/api/cart', { listingId: item.listingId, quantity: qty })).cart);
    } catch (err) {
      toast(err.message, true);
    }
  };

  /**
   * Places the order (POST /api/checkout) and shows the result.
   * @param {HTMLButtonElement} btn order button
   * @returns {Promise<void>}
   */
  const placeOrder = async (btn) => {
    btn.disabled = true;
    try {
      const out = await api('POST', '/api/checkout', { paymentMethod: method }, fault ? { 'X-Fault': fault } : {});
      ui.cartCount = out.inDoubt ? ui.cartCount : 0;
      renderTopbar();
      main.replaceChildren(h('div', { class: 'card', style: 'max-width:760px;margin:2rem auto' },
        out.inDoubt
          ? h('div', { class: 'banner purple' }, `Simulated coordinator crash (${fault}). Transaction ${out.txid} is in doubt: decision "${out.decision}". The admin can see it under Regions → In-doubt transactions and run recovery.`)
          : h('div', { class: 'banner green' }, '✓ Order placed'),
        h('h2', {}, `Order ${out.orderId}`),
        h('div', { class: 'kv' }, h('span', {}, 'Total'), h('span', {}, money(out.total, out.currency))),
        h('div', { class: 'kv' }, h('span', {}, 'Buyer region (order, payment, deliveries)'), h('span', {}, out.buyerRegion)),
        h('div', { class: 'kv' }, h('span', {}, 'Seller regions (seller orders, stock, payouts)'), h('span', {}, out.sellerRegions.join(', '))),
        h('div', { class: 'kv' }, h('span', {}, 'Transaction'), h('span', {}, out.mode === '2pc' ? `Two-phase commit ${out.txid} · ${out.participants.join(' → ')}` : 'Local transaction (one region)')),
        h('p', { class: 'muted' }, 'The Database activity panel below shows every PREPARE and COMMIT PREPARED.'),
        h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/orders' }, 'View orders'), h('a', { class: 'btn ghost', href: '#/search' }, 'Continue shopping'))));
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
      apply(await api('GET', '/api/cart'));
    }
  };

  /**
   * Renders the checkout page from the current cart.
   * @returns {void}
   */
  const render = () => {
    const s = cart.summary;
    if (cart.items.length === 0) {
      main.replaceChildren(h('div', { class: 'page-head' }, h('h1', {}, 'Cart')), h('div', { class: 'card empty' }, 'Your cart is empty. ', h('a', { href: '#/search' }, 'Search parts →')));
      return;
    }
    if (!method || !cart.paymentMethods.includes(method)) [method] = cart.paymentMethods;
    const shipments = cart.shipments.map((sh, i) => h('section', { class: 'card shipment' },
      h('div', { class: 'shipment-head' }, cc(sh.sellerCountry), h('b', {}, `Shipment ${i + 1} · ${sh.seller}, ${sh.sellerCity}`),
        h('span', { class: `rg ${sh.region}`, title: 'Seller region' }, sh.region), h('span', { class: 'spacer' }),
        sh.customsRequired && h('span', { class: 'badge amber', title: 'Crosses the EU customs border (Part 1 11.2)' }, 'Customs'),
        h('span', { class: 'badge grey' }, `${sh.carrier} · ${sh.deliveryDays} day${sh.deliveryDays > 1 ? 's' : ''}`)),
      sh.items.map((it) => h('div', {},
        h('div', { class: 'item' },
          h('div', { class: 'thumb' }, '⚙'),
          h('div', {}, h('b', {}, it.title, it.oe ? `, ${it.oe}` : ''), h('div', { class: 'muted small' }, it.description || (it.condition === 'new' ? 'New' : 'Used'))),
          h('div', { class: 'qty' },
            h('button', { onclick: () => setQty(it, it.quantity - 1), 'aria-label': 'Decrease' }, '−'),
            h('span', {}, it.quantity),
            h('button', { onclick: () => setQty(it, it.quantity + 1), 'aria-label': 'Increase' }, '+')),
          h('div', { class: 'price right' }, money(it.lineTotal, s.currency)),
          h('button', { class: 'pill', title: 'Remove', onclick: () => setQty(it, 0) }, '✕')),
        it.reservedUntil
          ? h('div', { class: 'hold' }, `⏱ ${it.inStock <= it.quantity ? `Only ${it.inStock} in stock. ` : ''}Reserved for you for `, h('b', { 'data-expires': it.reservedUntil }, timeLeft(it.reservedUntil)), ' min.')
          : h('div', { class: 'hold' }, 'Reservation expired – it will be re-checked when you order.'))),
    ));
    const orderBtn = h('button', { class: 'btn wide' }, `Place order · ${money(s.total, s.currency)}`);
    orderBtn.addEventListener('click', () => placeOrder(orderBtn));
    const shipRows = cart.shipments.map((sh) => h('div', { class: 'sumrow' },
      h('span', {}, sh.fromCountry === user.country ? `Shipping, within ${sh.fromCountry}` : `Shipping, ${sh.fromCountry} → ${user.country}`), h('span', {}, money(sh.shipping, s.currency))));
    main.replaceChildren(
      h('div', { class: 'page-head' }, h('h1', {}, 'Checkout'), h('span', { class: 'muted' }, user.name)),
      cart.warning && h('div', { class: 'banner amber' }, cart.warning),
      h('div', { class: 'checkout' },
        h('div', {}, shipments),
        h('div', { class: 'grid' },
          h('section', { class: 'card' }, h('h2', {}, 'Order summary'),
            h('div', { class: 'sumrow' }, h('span', {}, `Parts (${s.itemCount} items)`), h('span', {}, money(s.parts, s.currency))),
            shipRows,
            h('div', { class: 'sumrow muted' }, h('span', {}, `incl. VAT ${s.vatRate} %`), h('span', {}, money(s.vat, s.currency))),
            h('div', { class: 'sumrow total' }, h('span', {}, 'Total'), h('span', {}, money(s.total, s.currency))),
            h('p', { class: 'muted small' }, `You pay once in ${s.currency}. Each seller is paid out in their own currency in their region (8 % commission).`)),
          h('section', { class: 'card' }, h('h2', {}, 'Payment method'),
            h('div', { class: 'paygrid' }, cart.paymentMethods.map((m) => h('label', { class: method === m ? 'on' : '' },
              h('input', { type: 'radio', name: 'pm', checked: method === m, onchange: () => { method = m; render(); } }), METHOD_LABEL[m] || m))),
            h('div', { style: 'height:1rem' }),
            orderBtn,
            h('p', { class: 'muted small center' }, user.buyerType === 'workshop' ? 'Business order: 14-day return right does not apply.' : 'Private purchase: 14-day right of withdrawal.'),
            h('details', {}, h('summary', { class: 'muted small' }, 'Demo: simulate a failure'),
              h('select', { onchange: (e) => { fault = e.target.value; } },
                h('option', { value: '' }, 'No failure'),
                h('option', { value: 'stop-after-prepare' }, 'Coordinator crashes after PREPARE (in doubt, presumed abort)'),
                h('option', { value: 'stop-after-decision' }, 'Coordinator crashes after the commit decision'),
                s.sellerRegions.map((r) => h('option', { value: `fail-in-${r}` }, `Branch in ${r} fails before PREPARE (abort)`))))),
        )),
    );
  };
  render();
}

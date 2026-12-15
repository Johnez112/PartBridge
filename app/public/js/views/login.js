/**
 * Login and country selection (scenario 1, Part 1 figure 1). The country decides the
 * home region, and the account is looked up only in that region's database.
 */
import { api, h, setSession, toast } from '../api.js';
import { homeRoute } from '../app.js';

/** Demo accounts (password demo1234), from the Part 2 plan. */
const DEMO = [
  { email: 'workshop@tampere-auto.fi', country: 'FI', label: 'Workshop Tampere Oy', role: 'Repair shop · FI' },
  { email: 'mikko@example.fi', country: 'FI', label: 'Mikko', role: 'Private buyer · FI' },
  { email: 'anna@example.se', country: 'SE', label: 'Anna', role: 'Private buyer · SE' },
  { email: 'sales@balticautoparts.pl', country: 'PL', label: 'Baltic Auto Parts', role: 'Seller · PL' },
  { email: 'myynti@varaosacenter.fi', country: 'FI', label: 'Varaosa Center', role: 'Seller · FI' },
  { email: 'cs.fi@partbridge.eu', country: 'FI', label: 'Customer service', role: 'Staff · FI' },
  { email: 'admin@partbridge.eu', country: 'FI', label: 'Administrator', role: 'Staff · FI' },
];

/**
 * Renders the login page (and the registration form on demand).
 * @param {HTMLElement} main container
 * @returns {Promise<void>}
 */
export async function loginView(main) {
  const { countries, regions } = await api('GET', '/api/auth/countries');
  let mode = 'login';
  let accountType = 'buyer';

  const country = h('select', { id: 'country' }, countries.map((c) => h('option', { value: c.code }, `${c.code} · ${c.name}`)));
  const email = h('input', { type: 'email', id: 'email', autocomplete: 'username' });
  const password = h('input', { type: 'password', id: 'password', autocomplete: 'current-password' });
  const regionHint = h('p', { class: 'muted small' });
  const name = h('input', { type: 'text', id: 'name' });
  const company = h('input', { type: 'text', id: 'company' });
  const city = h('input', { type: 'text', id: 'city' });
  const postal = h('input', { type: 'text', id: 'postal' });
  const street = h('input', { type: 'text', id: 'street' });

  /**
   * Updates the hint that tells which regional database will be used.
   * @returns {void}
   */
  const updateHint = () => {
    const c = countries.find((x) => x.code === country.value);
    const r = regions[c.region];
    regionHint.textContent = `${c.name} belongs to the ${r.name} region (${r.countries.join(', ')}). Your account is read from the ${c.region} database only.`;
  };
  country.addEventListener('change', updateHint);

  /**
   * Logs in with the given credentials and goes to the role's start page.
   * @param {string} e email
   * @param {string} p password
   * @param {string} c country code
   * @returns {Promise<void>}
   */
  const login = async (e, p, c) => {
    try {
      const s = await api('POST', '/api/auth/login', { email: e, password: p, country: c });
      setSession(s);
      location.hash = homeRoute();
    } catch (err) {
      toast(err.message, true);
    }
  };

  /**
   * Creates a new buyer account in the region of the chosen country.
   * @returns {Promise<void>}
   */
  const register = async () => {
    try {
      const s = await api('POST', '/api/auth/register', {
        email: email.value, password: password.value, name: name.value, country: country.value,
        type: accountType === 'workshop' ? 'workshop' : 'private', company: company.value,
        city: city.value, postalCode: postal.value, street: street.value,
      });
      setSession(s);
      toast(`Account created in the ${s.user.region} region`);
      location.hash = homeRoute();
    } catch (err) {
      toast(err.message, true);
    }
  };

  const card = h('div', { class: 'card' });

  /**
   * Renders the right-hand card for the current mode (login or register).
   * @returns {void}
   */
  const renderCard = () => {
    const tabs = mode === 'login'
      ? [['buyer', 'Buyer / repair shop'], ['seller', 'Seller']]
      : [['private', 'Private buyer'], ['workshop', 'Repair shop']];
    if (!tabs.some(([k]) => k === accountType)) accountType = tabs[0][0];
    card.replaceChildren(
      h('h1', {}, mode === 'login' ? 'Log in' : 'Create an account'),
      h('p', { class: 'muted' }, mode === 'login' ? 'Welcome back. Choose your account type.' : 'The country you choose becomes your home region.'),
      h('div', { class: 'tabs' }, tabs.map(([k, label]) => h('button', {
        class: accountType === k ? 'on' : '', onclick: () => { accountType = k; renderCard(); },
      }, label))),
      h('label', { for: 'country' }, 'Country'), country, regionHint,
      mode === 'register' && [h('label', { for: 'name' }, 'Full name'), name],
      mode === 'register' && accountType === 'workshop' && [h('label', { for: 'company' }, 'Company name'), company],
      mode === 'register' && h('div', { class: 'grid cols-2' },
        h('div', {}, h('label', { for: 'city' }, 'City'), city), h('div', {}, h('label', { for: 'postal' }, 'Postal code'), postal)),
      mode === 'register' && [h('label', { for: 'street' }, 'Street address'), street],
      h('label', { for: 'email' }, 'Email'), email,
      h('label', { for: 'password' }, 'Password'), password,
      h('div', { style: 'height:1rem' }),
      h('button', { class: 'btn wide', onclick: () => (mode === 'login' ? login(email.value, password.value, country.value) : register()) },
        mode === 'login' ? 'Log in' : 'Create account'),
      h('p', { class: 'muted small' }, 'Prototype: email + password (bcrypt) + JWT. Production: OAuth 2.0 / OpenID Connect, MFA for sellers and staff.'),
      h('p', { class: 'center' }, mode === 'login' ? 'New to PartBridge? ' : 'Already have an account? ',
        h('a', { href: '#/login', onclick: (ev) => { ev.preventDefault(); mode = mode === 'login' ? 'register' : 'login'; renderCard(); } },
          mode === 'login' ? 'Create an account →' : 'Log in →')),
      mode === 'login' && [
        h('h3', { style: 'margin-top:1rem' }, 'Demo accounts'),
        h('div', { class: 'demo-accounts' }, DEMO.map((d) => h('button', {
          onclick: () => { country.value = d.country; updateHint(); email.value = d.email; password.value = 'demo1234'; login(d.email, 'demo1234', d.country); },
        }, h('b', {}, d.label), d.role))),
      ],
    );
  };
  password.addEventListener('keydown', (e) => { if (e.key === 'Enter' && mode === 'login') login(email.value, password.value, country.value); });

  const hero = h('section', { class: 'hero' },
    h('h1', {}, 'The right part, from nine countries, in seconds.'),
    h('p', {}, 'Search new and used car parts from hundreds of sellers across the Nordics, the Baltics and Poland. Enter a registration number and see what fits.'),
    h('div', { class: 'grid cols-2' }, Object.values(regions).map((r) => h('div', { class: 'region-box' },
      h('b', {}, `${r.name} region`), h('span', {}, r.countries.map((c) => countries.find((x) => x.code === c)?.name).join(' · '))))),
    h('div', { class: 'stats' },
      h('div', {}, h('b', {}, '45 000'), h('span', {}, 'parts listed')),
      h('div', {}, h('b', {}, '185'), h('span', {}, 'sellers')),
      h('div', {}, h('b', {}, '9'), h('span', {}, 'countries'))));

  main.replaceChildren(h('div', { class: 'login' }, hero, card));
  updateHint();
  renderCard();
}

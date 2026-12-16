/**
 * Generates the regional data: sellers, warehouses, listings, stock, buyers, users,
 * orders (with seller orders and payouts in the sellers' regions) and reviews.
 * Every row gets a regional id (region_no * 10^9 + sequence) and goes to the region that
 * owns it: buyer data to the buyer's home region, seller data to the seller's region.
 */
import { createHash } from 'node:crypto';
import { weightedSampler } from './prng.js';
import { normalizeOe } from '../lib/oe.js';
import { convert, rateBetween, roundMoney, vatIncluded } from '../lib/money.js';
import { deliveryDays, shippingPriceEur, customsRequired } from '../lib/shipping.js';
import { buyerRef } from '../lib/pseudonym.js';
import { REGIONS, REGION_CODES, COMMISSION_RATE } from '../config.js';

const DAY = 24 * 3600 * 1000;
const TABLES = ['seller', 'erp_api_key', 'warehouse', 'listing', 'stock', 'review', 'buyer', 'buyer_private', 'app_user',
  'customer_order', 'order_line', 'payment', 'delivery', 'seller_order', 'seller_order_line', 'payout'];

/**
 * Converts a name to plain ASCII for e-mail addresses and slugs.
 * @param {string} s text with diacritics
 * @returns {string} lowercase ASCII text
 */
function ascii(s) {
  const special = { ł: 'l', Ł: 'L', ø: 'o', Ø: 'O', æ: 'ae', Æ: 'AE', ð: 'd', Ð: 'D', þ: 'th', Þ: 'Th', ß: 'ss' };
  return s.replace(/[łŁøØæÆðÐþÞß]/g, (c) => special[c])
    .normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

/**
 * Makes a short slug from a company name.
 * @param {string} name company name
 * @returns {string} slug, e.g. 'balticautoparts'
 */
function slug(name) {
  return ascii(name).replace(/\b(oy|ab|ky|as|aps|ou|sp|z|o|uab|sia|ehf|hb|mb|sc|sa)\b/g, '').replace(/[^a-z0-9]/g, '').slice(0, 22) || 'seller';
}

/**
 * Makes a "nice" price in a currency (e.g. 129.90 EUR, 1 249 SEK, 4 300 ISK).
 * @param {number} amount raw amount
 * @param {string} currency currency code
 * @returns {number} rounded price
 */
function nicePrice(amount, currency) {
  if (currency === 'ISK') return Math.max(100, Math.round(amount / 100) * 100);
  if (['SEK', 'NOK', 'DKK'].includes(currency)) return Math.max(9, Math.round(amount / 10) * 10 - 1);
  if (currency === 'PLN') return Math.max(5, Math.round(amount));
  return Math.max(1, Math.round(amount) - 0.1);
}

/**
 * Formats kilometres like the mockups (62 000 km).
 * @param {number} km kilometres
 * @returns {string} formatted text
 */
function km(km) {
  return `${km.toLocaleString('en-US').replace(/,/g, ' ')} km`;
}

/**
 * Generates all regional rows.
 * @param {object} data loaded seed data
 * @param {object} catalog result of buildCatalog
 * @param {object} rng random source
 * @param {object} opts {now: Date, listings, buyers, orders, reviews, crossRegionShare, days, passwordHash}
 * @returns {object} {regions: {FI: {table: rows}}, maxIds: {FI: id}, stats}
 */
export function buildRegions(data, catalog, rng, opts) {
  const { now, passwordHash } = opts;
  const countries = data.countries;
  const regions = Object.fromEntries(REGION_CODES.map((r) => [r, Object.fromEntries(TABLES.map((t) => [t, []]))]));
  const nextSeq = Object.fromEntries(REGION_CODES.map((r) => [r, 0]));
  const usedEmails = new Set();
  /**
   * Returns the time d days before the seed time.
   * @param {number} d days
   * @returns {Date} timestamp
   */
  const daysAgo = (d) => new Date(now.getTime() - d * DAY);

  /**
   * Allocates the next id in a region.
   * @param {string} region region code
   * @returns {number} id
   */
  const newId = (region) => {
    nextSeq[region] += 1;
    return REGIONS[region].no * 1e9 + nextSeq[region];
  };

  /**
   * Returns a unique e-mail address, adding a number when needed.
   * @param {string} local local part
   * @param {string} domain domain
   * @returns {string} e-mail address
   */
  const uniqueEmail = (local, domain) => {
    let email = `${local}@${domain}`;
    for (let n = 2; usedEmails.has(email); n += 1) email = `${local}${n}@${domain}`;
    usedEmails.add(email);
    return email;
  };

  /**
   * Picks a city of a country by weight.
   * @param {string} country country code
   * @returns {object} {name, postalCode}
   */
  const pickCity = (country) => rng.weighted(countries[country].cities, (c) => c.weight ?? 1);

  // ------------------------------------------------------------ sellers and warehouses
  const sellers = [];
  const sellerByKey = new Map();
  const usedNames = new Set();

  /**
   * Creates a seller row, its warehouses and its login user.
   * @param {object} s {company, country, city, type, businessId, key?}
   * @returns {object} seller info used later by the generator
   */
  function addSeller(s) {
    const info = countries[s.country];
    const region = info.region;
    const id = newId(region);
    const seller = {
      seller_id: id,
      company: s.company,
      business_id: s.businessId,
      seller_type: s.type,
      country: s.country,
      city: s.city,
      home_region: region,
      currency: info.currency,
      commission_rate: COMMISSION_RATE,
      created_at: daysAgo(rng.int(120, 1400)),
      updated_at: daysAgo(rng.int(0, 100)),
    };
    regions[region].seller.push(seller);
    const warehouses = [];
    const whCount = s.key ? 1 : (rng.chance(0.5) ? 2 : 1);
    for (let i = 0; i < whCount; i += 1) {
      // A second warehouse may be in another country of the same region.
      const whCountry = i === 0 ? s.country : rng.pick(REGIONS[region].countries);
      const city = i === 0 ? { name: s.city, postalCode: info.cities.find((c) => c.name === s.city)?.postalCode } : pickCity(whCountry);
      const wh = {
        warehouse_id: newId(region), seller_id: id, name: i === 0 ? `${city.name} warehouse` : `${city.name} depot`,
        country: whCountry, city: city.name, postal_code: city.postalCode ?? null, region,
      };
      regions[region].warehouse.push(wh);
      warehouses.push(wh);
    }
    const account = data.showcase.accounts.find((a) => a.role === 'seller' && a.seller === s.key);
    const email = account ? account.email : uniqueEmail('sales', `${slug(s.company)}.${s.country.toLowerCase()}`);
    usedEmails.add(email);
    regions[region].app_user.push({
      user_id: newId(region), email, password_hash: passwordHash, role: 'seller',
      display_name: account?.name ? `${account.name} (${s.company})` : s.company,
      country: s.country, buyer_id: null, seller_id: id, created_at: seller.created_at,
    });
    const prefix = s.company.split(/\s+/).filter((w) => /^[A-Za-zÀ-ž]/.test(w)).map((w) => ascii(w)[0].toUpperCase()).join('').slice(0, 3) || 'S';
    const out = { ...seller, region, warehouses, skuPrefix: prefix, skuNext: 20000, listings: [], key: s.key };
    sellers.push(out);
    if (s.key) sellerByKey.set(s.key, out);
    return out;
  }

  for (const [country, info] of Object.entries(countries)) {
    const fixed = data.showcase.sellers.filter((s) => s.country === country);
    for (const s of fixed) addSeller(s);
    fixed.forEach((s) => usedNames.add(s.company));
    const names = data.sellers.countries[country];
    for (let i = fixed.length; i < info.sellers; i += 1) {
      const type = rng.chance(info.dismantlerShare) ? 'dismantler' : 'retailer';
      const city = pickCity(country);
      let company;
      for (let attempt = 0; ; attempt += 1) {
        const template = rng.pick(data.sellers.templates);
        company = template
          .replace('{city}', city.name)
          .replace('{word}', rng.pick(type === 'dismantler' ? names.dismantlerWords : names.words))
          .replace('{core}', rng.pick(names.cores))
          .replace('{legal}', rng.pick(names.legal))
          .replace(/\s+/g, ' ').trim();
        if (attempt > 5) company = `${company} ${city.name}`;
        if (!usedNames.has(company)) break;
      }
      usedNames.add(company);
      addSeller({ company, country, city: city.name, type, businessId: `${country}${rng.int(10000000, 99999999)}` });
    }
  }

  // ERP integration users: one API key per showcase seller (only the hash is stored).
  for (const k of data.showcase.erpKeys || []) {
    const seller = sellerByKey.get(k.seller);
    if (!seller) throw new Error(`showcase erpKeys: unknown seller ${k.seller}`);
    regions[seller.region].erp_api_key.push({
      key_id: newId(seller.region), seller_id: seller.seller_id,
      key_hash: createHash('sha256').update(k.key).digest('hex'), label: 'Demo ERP key', created_at: now,
    });
  }

  // ------------------------------------------------------------ listings and stock
  const partByOe = new Map(catalog.parts.map((p) => [p.oe_number, p]));
  const samplePart = weightedSampler(catalog.parts, (p) => p.weight);

  /**
   * Adds a listing with one stock row.
   * @param {object} seller seller info
   * @param {object} l listing fields
   * @param {number} quantity stock quantity
   * @returns {object} listing info
   */
  function addListing(seller, l, quantity) {
    const region = seller.region;
    const id = newId(region);
    const created = l.created_at ?? daysAgo(rng.float(1, 300));
    const row = {
      listing_id: id, seller_id: seller.seller_id, part_id: l.part.part_id, sku: l.sku, title: l.title,
      description: l.description ?? null, condition: l.condition, price: l.price, currency: seller.currency,
      mileage_km: l.mileage_km ?? null, warranty_months: l.warranty_months ?? null,
      status: l.status ?? 'active', created_at: created, updated_at: new Date(created.getTime() + rng.float(0, now - created)),
    };
    regions[region].listing.push(row);
    const wh = seller.warehouses.length > 1 && rng.chance(0.3) ? seller.warehouses[1] : seller.warehouses[0];
    regions[region].stock.push({ listing_id: id, warehouse_id: wh.warehouse_id, quantity, updated_at: row.updated_at });
    const info = { ...row, quantity, warehouse: wh, seller, heavy: l.part.cat.priceEur[0] >= 400 };
    if (row.status === 'active' && quantity > 0) seller.listings.push(info);
    return info;
  }

  for (const sl of data.showcase.listings) {
    const seller = sellerByKey.get(sl.seller);
    const part = partByOe.get(normalizeOe(sl.oe));
    if (!seller || !part) throw new Error(`showcase listing ${sl.sku}: unknown seller or OE`);
    addListing(seller, {
      part, sku: sl.sku, title: sl.title, description: sl.description, condition: sl.condition, price: sl.price,
      mileage_km: sl.mileageKm, warranty_months: sl.warrantyMonths, created_at: daysAgo(rng.float(5, 60)),
    }, sl.stock);
  }

  // Listing counts per seller: dismantlers and the showcase dismantler list more.
  const weights = sellers.map((s) => {
    if (s.key === 'baltic') return 14;
    const base = s.seller_type === 'dismantler' ? rng.float(0.6, 2.2) : rng.float(0.4, 1.8);
    return base * base;
  });
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const remaining = opts.listings - data.showcase.listings.length;
  sellers.forEach((seller, i) => {
    const count = Math.max(20, Math.round((remaining * weights[i]) / totalWeight));
    for (let n = 0; n < count; n += 1) {
      const part = samplePart(rng);
      const cat = part.cat;
      let usedProb;
      if (cat.usedShare === 0) usedProb = 0;
      else if (seller.seller_type === 'dismantler') usedProb = Math.max(0.85, cat.usedShare);
      else usedProb = cat.usedShare >= 0.95 ? 1 : cat.usedShare * 0.15;
      const used = rng.chance(usedProb);
      let priceEur = part.basePriceEur;
      let title = part.name;
      let description;
      let mileage = null;
      let warranty = null;
      if (used) {
        priceEur *= cat.usedFactor * rng.float(0.7, 1.3);
        mileage = rng.int(15, 260) * 1000;
        const tested = rng.chance(0.5) ? 'tested · ' : '';
        warranty = seller.seller_type === 'dismantler' && rng.chance(0.4) ? rng.pick([3, 6]) : null;
        description = `Used · ${tested}${km(mileage)}${warranty ? ` · ${warranty}-month warranty` : ''}`;
      } else if (cat.brands.length > 0 && rng.chance(0.7)) {
        const brand = rng.pick(cat.brands);
        title = `${brand} ${part.name.charAt(0).toLowerCase()}${part.name.slice(1)}`;
        priceEur *= rng.float(0.6, 0.95);
        warranty = rng.chance(0.4) ? 24 : null;
        description = warranty ? 'New · 2-year warranty' : 'New';
      } else {
        priceEur *= rng.float(0.95, 1.15);
        description = 'New · original part';
      }
      let quantity;
      if (used) quantity = cat.uniqueUsed ? 1 : rng.int(1, 3);
      else quantity = rng.chance(0.8) ? rng.int(1, 8) : rng.int(9, 40);
      let status = 'active';
      const r = rng.next();
      if (r < 0.02) status = 'inactive';
      else if (r < 0.03) { status = 'sold_out'; quantity = 0; }
      seller.skuNext += 1;
      addListing(seller, {
        part, sku: `${seller.skuPrefix}-${seller.skuNext}`, title, description,
        condition: used ? 'used' : 'new',
        price: nicePrice(convert(priceEur, 'EUR', seller.currency, data.fx), seller.currency),
        mileage_km: mileage, warranty_months: warranty, status,
      }, quantity);
    }
  });

  // ------------------------------------------------------------ buyers and staff
  const buyers = [];
  const buyerWeightTotal = Object.values(countries).reduce((s, c) => s + c.buyerWeight, 0);

  /**
   * Creates a buyer (non-personal row, personal row and login user).
   * @param {object} b {country, type, firstName, lastName, company, city, street, phone, email}
   * @returns {object} buyer info used by the order generator
   */
  function addBuyer(b) {
    const info = countries[b.country];
    const region = info.region;
    const id = newId(region);
    const created = daysAgo(rng.int(95, 1500));
    regions[region].buyer.push({ buyer_id: id, type: b.type, country: b.country, home_region: region, created_at: created });
    const fullName = `${b.firstName} ${b.lastName}`;
    regions[region].buyer_private.push({
      buyer_id: id, full_name: fullName, company_name: b.company ?? null, email: b.email, phone: b.phone,
      street: b.street, postal_code: b.city.postalCode ?? null, city: b.city.name, country: b.country,
    });
    regions[region].app_user.push({
      user_id: newId(region), email: b.email, password_hash: passwordHash, role: 'buyer',
      display_name: b.company ?? fullName, country: b.country, buyer_id: id, seller_id: null, created_at: created,
    });
    const out = { buyer_id: id, region, country: b.country, currency: info.currency, type: b.type, name: b.company ?? fullName, city: b.city, weight: b.type === 'workshop' ? 4 : 1 };
    buyers.push(out);
    return out;
  }

  for (const a of data.showcase.accounts.filter((x) => x.role === 'buyer')) {
    const [firstName, ...rest] = a.name.split(' ');
    const city = countries[a.country].cities.find((c) => c.name === a.city) ?? pickCity(a.country);
    usedEmails.add(a.email);
    addBuyer({ country: a.country, type: a.buyerType, firstName, lastName: rest.join(' '), company: a.company, city, street: a.street, phone: a.phone, email: a.email });
  }
  for (const [country, info] of Object.entries(countries)) {
    const count = Math.round((opts.buyers * info.buyerWeight) / buyerWeightTotal) - buyers.filter((b) => b.country === country).length;
    for (let i = 0; i < count; i += 1) {
      const firstName = rng.pick(info.firstNames);
      const lastName = rng.pick(info.lastNames);
      const city = pickCity(country);
      const workshop = rng.chance(0.15);
      const legal = rng.pick(data.sellers.countries[country].legal);
      const company = workshop ? `${rng.chance(0.5) ? lastName : city.name} Auto ${legal}` : undefined;
      const tld = country.toLowerCase();
      const email = workshop
        ? uniqueEmail('orders', `${slug(company)}.${tld}`)
        : uniqueEmail(`${ascii(firstName)}.${ascii(lastName)}`.replace(/[^a-z.]/g, ''), `example.${tld}`);
      addBuyer({
        country, type: workshop ? 'workshop' : 'private', firstName, lastName, company, city,
        street: `${rng.pick(info.streets)} ${rng.int(1, 120)}`,
        phone: `${info.phonePrefix} ${rng.int(40, 79)} ${rng.int(100, 999)} ${rng.int(1000, 9999)}`,
        email,
      });
    }
  }

  // Staff: customer service in every region, administrators (no buyer or seller link).
  const staff = data.showcase.accounts.filter((a) => a.role === 'customer_service' || a.role === 'admin');
  for (const region of REGION_CODES) {
    if (!staff.some((a) => a.role === 'customer_service' && countries[a.country].region === region)) {
      staff.push({ email: `cs.${region.toLowerCase()}@partbridge.eu`, role: 'customer_service', country: REGIONS[region].countries[0], name: `Customer Service ${REGIONS[region].name}` });
    }
  }
  for (const a of staff) {
    const region = countries[a.country].region;
    usedEmails.add(a.email);
    regions[region].app_user.push({
      user_id: newId(region), email: a.email, password_hash: passwordHash, role: a.role,
      display_name: a.name, country: a.country, buyer_id: null, seller_id: null, created_at: daysAgo(400),
    });
  }

  // ------------------------------------------------------------ orders
  const sellersByRegion = Object.fromEntries(REGION_CODES.map((r) => [r, sellers.filter((s) => s.region === r && s.listings.length > 0)]));
  const sellerSampler = Object.fromEntries(REGION_CODES.map((r) => [r, weightedSampler(sellersByRegion[r], (s) => s.listings.length)]));
  const regionSampler = weightedSampler(REGION_CODES, (r) => sellersByRegion[r].reduce((s, x) => s + x.listings.length, 0));
  const buyerSampler = weightedSampler(buyers, (b) => b.weight);
  const paymentMethods = {
    FI: ['card', 'mobilepay', 'online_bank'], EE: ['card', 'online_bank'], SE: ['swish', 'card', 'invoice'],
    DK: ['mobilepay', 'card'], NO: ['vipps', 'card'], IS: ['card'], PL: ['blik', 'card', 'online_bank'],
    LT: ['card', 'online_bank'], LV: ['card', 'online_bank'],
  };
  const sellerOrderPairs = [];
  let crossRegionOrders = 0;

  for (let i = 0; i < opts.orders; i += 1) {
    const buyer = buyerSampler(rng);
    const bp = regions[buyer.region].buyer_private.find((x) => x.buyer_id === buyer.buyer_id);
    const ageDays = rng.float(0, opts.days);
    const created = daysAgo(ageDays);
    const cross = rng.chance(opts.crossRegionShare);
    const firstRegion = cross ? (() => { let r; do { r = regionSampler(rng); } while (r === buyer.region); return r; })() : buyer.region;
    const chosen = [sellerSampler[firstRegion](rng)];
    if (rng.chance(0.2)) {
      const second = sellerSampler[rng.chance(0.7) ? buyer.region : regionSampler(rng)](rng);
      if (second.seller_id !== chosen[0].seller_id) chosen.push(second);
    }
    const orderId = newId(buyer.region);
    let status;
    if (rng.chance(0.03)) status = 'cancelled';
    else if (ageDays >= 10) status = 'delivered';
    else if (ageDays >= 3) status = rng.chance(0.6) ? 'delivered' : 'shipped';
    else if (ageDays >= 1) status = chosen.length > 1 && rng.chance(0.5) ? 'partially_shipped' : rng.pick(['paid', 'shipped']);
    else status = 'paid';

    let partsAmount = 0;
    let shippingAmount = 0;
    const order = { order_id: orderId, buyer_id: buyer.buyer_id, status, currency: buyer.currency, created_at: created };
    chosen.forEach((seller, si) => {
      const lines = [rng.pick(seller.listings)];
      if (rng.chance(0.3)) {
        const extra = rng.pick(seller.listings);
        if (extra.listing_id !== lines[0].listing_id) lines.push(extra);
      }
      const whCountry = lines[0].warehouse.country;
      const heavy = lines.some((l) => l.heavy);
      const shipBuyer = convert(shippingPriceEur(whCountry, buyer.country, heavy), 'EUR', buyer.currency, data.fx);
      const shipSeller = convert(shippingPriceEur(whCountry, buyer.country, heavy), 'EUR', seller.currency, data.fx);
      let linesBuyer = 0;
      let linesSeller = 0;
      const soId = newId(seller.region);
      const deliveryId = newId(buyer.region);
      for (const l of lines) {
        const qty = l.condition === 'used' ? 1 : (rng.chance(0.2) ? 2 : 1);
        const unitBuyer = convert(l.price, seller.currency, buyer.currency, data.fx);
        linesBuyer += unitBuyer * qty;
        linesSeller += l.price * qty;
        regions[buyer.region].order_line.push({
          order_id: orderId, listing_id: l.listing_id, seller_id: seller.seller_id, title: l.title,
          quantity: qty, price: unitBuyer, seller_price: l.price, seller_currency: seller.currency,
        });
        regions[seller.region].seller_order_line.push({ seller_order_id: soId, listing_id: l.listing_id, title: l.title, quantity: qty, unit_price: l.price });
      }
      partsAmount += linesBuyer;
      shippingAmount += shipBuyer;

      let dStatus;
      if (status === 'cancelled') dStatus = 'cancelled';
      else if (status === 'delivered') dStatus = 'delivered';
      else if (status === 'shipped') dStatus = 'shipped';
      else if (status === 'partially_shipped') dStatus = si === 0 ? 'shipped' : 'pending';
      else dStatus = 'pending';
      const shippedAt = ['shipped', 'delivered'].includes(dStatus) ? new Date(created.getTime() + rng.float(0.2, 1) * DAY) : null;
      const carrier = rng.pick(countries[whCountry].carriers);
      const tracking = shippedAt ? `${carrier.slice(0, 2).toUpperCase()}${rng.int(100000000, 999999999)}${whCountry}` : null;
      const customs = customsRequired(whCountry, buyer.country);
      regions[buyer.region].delivery.push({
        delivery_id: deliveryId, order_id: orderId, seller_id: seller.seller_id, seller_order_id: soId,
        seller_name: seller.company, from_country: whCountry, to_country: buyer.country, carrier, tracking_code: tracking,
        est_days: deliveryDays(whCountry, buyer.country), shipping_amount: shipBuyer, customs_required: customs,
        status: dStatus, shipped_at: shippedAt,
      });
      const soStatus = { pending: 'new', shipped: 'shipped', delivered: 'delivered', cancelled: 'cancelled' }[dStatus];
      const soTotal = roundMoney(linesSeller + shipSeller, seller.currency);
      regions[seller.region].seller_order.push({
        seller_order_id: soId, order_id: orderId, delivery_id: deliveryId, seller_id: seller.seller_id,
        buyer_ref: buyerRef(buyer.buyer_id, buyer.region), buyer_region: buyer.region,
        ship_to_name: bp.company_name ?? bp.full_name, ship_to_postal_code: bp.postal_code, ship_to_city: bp.city,
        ship_to_country: buyer.country, status: soStatus, total_amount: soTotal, currency: seller.currency,
        carrier, tracking_code: tracking, customs_required: customs, created_at: created, shipped_at: shippedAt,
      });
      const commission = roundMoney(soTotal * COMMISSION_RATE, seller.currency);
      let pStatus = 'pending';
      if (status === 'cancelled') pStatus = 'cancelled';
      else if (dStatus === 'delivered' && ageDays > 14) pStatus = 'paid';
      regions[seller.region].payout.push({
        payout_id: newId(seller.region), seller_order_id: soId, seller_id: seller.seller_id,
        gross_amount: soTotal, commission_rate: COMMISSION_RATE, commission_amount: commission,
        net_amount: roundMoney(soTotal - commission, seller.currency), currency: seller.currency,
        buyer_amount: roundMoney(linesBuyer + shipBuyer, buyer.currency), buyer_currency: buyer.currency,
        fx_rate: rateBetween(buyer.currency, seller.currency, data.fx), status: pStatus, created_at: created,
      });
      if (dStatus === 'delivered') sellerOrderPairs.push({ buyer, seller, at: shippedAt });
    });
    const total = roundMoney(partsAmount + shippingAmount, buyer.currency);
    const sellerRegions = [...new Set(chosen.map((s) => s.region))];
    if (sellerRegions.some((r) => r !== buyer.region)) crossRegionOrders += 1;
    regions[buyer.region].customer_order.push({
      ...order,
      parts_amount: roundMoney(partsAmount, buyer.currency),
      shipping_amount: roundMoney(shippingAmount, buyer.currency),
      vat_amount: vatIncluded(total, countries[buyer.country].vatRate, buyer.currency),
      total_amount: total,
      seller_count: chosen.length,
      seller_regions: sellerRegions,
      twopc_txid: null,
    });
    const method = buyer.type === 'workshop' && rng.chance(0.6) ? 'invoice' : rng.pick(paymentMethods[buyer.country]);
    regions[buyer.region].payment.push({
      payment_id: newId(buyer.region), order_id: orderId, method,
      status: status === 'cancelled' ? 'voided' : (method === 'invoice' && ageDays < 14 ? 'authorized' : 'captured'),
      amount: total, currency: buyer.currency,
      psp_reference: `psp_mock_${rng.int(0, 2 ** 31).toString(36)}${rng.int(0, 2 ** 31).toString(36)}`,
      created_at: created,
    });
  }

  // ------------------------------------------------------------ reviews
  const texts = data.reviews.texts;
  /**
   * Picks a star rating (mostly 4–5 stars).
   * @returns {number} stars 1–5
   */
  const starOf = () => rng.weighted([5, 4, 3, 2, 1], (s) => ({ 5: 50, 4: 30, 3: 12, 2: 5, 1: 3 }[s]));
  const allSellers = sellers.filter((s) => s.listings.length > 0);
  for (let i = 0; i < opts.reviews; i += 1) {
    let buyer;
    let seller;
    let at;
    if (i < sellerOrderPairs.length * 0.8) {
      ({ buyer, seller, at } = sellerOrderPairs[i]);
      at = new Date(at.getTime() + rng.float(2, 10) * DAY);
      if (at > now) at = now;
    } else {
      buyer = buyerSampler(rng);
      seller = rng.pick(allSellers);
      at = daysAgo(rng.float(90, 700));
    }
    const stars = starOf();
    regions[seller.region].review.push({
      review_id: newId(seller.region), buyer_id: buyer.buyer_id, seller_id: seller.seller_id, stars,
      text: rng.chance(0.7) ? rng.pick(texts[String(stars)]) : null, created_at: at,
    });
  }

  const maxIds = Object.fromEntries(REGION_CODES.map((r) => [r, REGIONS[r].no * 1e9 + nextSeq[r]]));
  const stats = {
    sellers: sellers.length,
    warehouses: REGION_CODES.reduce((s, r) => s + regions[r].warehouse.length, 0),
    listings: REGION_CODES.reduce((s, r) => s + regions[r].listing.length, 0),
    buyers: buyers.length,
    users: REGION_CODES.reduce((s, r) => s + regions[r].app_user.length, 0),
    orders: opts.orders,
    crossRegionOrders,
    sellerOrders: REGION_CODES.reduce((s, r) => s + regions[r].seller_order.length, 0),
    reviews: opts.reviews,
    perRegion: Object.fromEntries(REGION_CODES.map((r) => [r, Object.fromEntries(TABLES.map((t) => [t, regions[r][t].length]))])),
  };
  return { regions, maxIds, stats };
}

/** Insert order respecting foreign keys inside a region. */
export const REGION_TABLE_ORDER = TABLES;

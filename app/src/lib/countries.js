/**
 * Country facts used at runtime (currency, VAT, name, carriers), read once from
 * seed-data/countries.json so that the app and the generator agree.
 */
import { loadSeedData } from '../seed/data.js';

const countries = loadSeedData().countries;

/**
 * Returns the facts of one country.
 * @param {string} code country code, e.g. 'FI'
 * @returns {{name: string, region: string, currency: string, vatRate: number, carriers: string[]}} country facts
 */
export function countryInfo(code) {
  const c = countries[code];
  if (!c) throw new Error(`unknown country ${code}`);
  return { code, name: c.name, region: c.region, currency: c.currency, vatRate: c.vatRate, carriers: c.carriers };
}

/**
 * Lists all countries for the login and registration forms.
 * @returns {Array<object>} [{code, name, region, currency}]
 */
export function listCountries() {
  return Object.keys(countries).map((code) => countryInfo(code));
}

/** Payment methods offered per buyer country (Part 1 section 10.3). */
const PAYMENT_METHODS = {
  FI: ['card', 'mobilepay', 'online_bank'], EE: ['card', 'online_bank'], SE: ['swish', 'card'],
  DK: ['mobilepay', 'card'], NO: ['vipps', 'card'], IS: ['card'], PL: ['blik', 'card', 'online_bank'],
  LT: ['card', 'online_bank'], LV: ['card', 'online_bank'],
};

/**
 * Returns the payment methods for a buyer; repair shops can also pay by invoice.
 * @param {string} country buyer country
 * @param {string} buyerType 'private' or 'workshop'
 * @returns {string[]} payment method codes
 */
export function paymentMethods(country, buyerType) {
  const list = PAYMENT_METHODS[country] || ['card'];
  return buyerType === 'workshop' ? ['invoice', ...list] : list;
}

/**
 * Currency conversion with the replicated fx_rate table (units of currency per 1 EUR).
 */

/** Currencies that are shown and stored without decimals in practice. */
const ZERO_DECIMAL = new Set(['ISK']);

/**
 * Rounds an amount to the precision used for a currency.
 * @param {number} amount amount
 * @param {string} currency ISO currency code
 * @returns {number} rounded amount
 */
export function roundMoney(amount, currency) {
  if (ZERO_DECIMAL.has(currency)) return Math.round(amount);
  return Math.round(amount * 100) / 100;
}

/**
 * Converts an amount between currencies using per-EUR rates.
 * @param {number} amount amount in `from`
 * @param {string} from source currency
 * @param {string} to target currency
 * @param {object} rates currency -> units per 1 EUR
 * @returns {number} rounded amount in `to`
 */
export function convert(amount, from, to, rates) {
  if (from === to) return roundMoney(amount, to);
  if (!rates[from] || !rates[to]) throw new Error(`missing fx rate ${from}/${to}`);
  return roundMoney((amount / rates[from]) * rates[to], to);
}

/**
 * Returns the exchange rate from one currency to another (units of `to` per unit of `from`).
 * @param {string} from source currency
 * @param {string} to target currency
 * @param {object} rates currency -> units per 1 EUR
 * @returns {number} rate with 6 decimals
 */
export function rateBetween(from, to, rates) {
  if (from === to) return 1;
  return Math.round((rates[to] / rates[from]) * 1e6) / 1e6;
}

/**
 * Returns the VAT included in a gross amount.
 * @param {number} gross amount including VAT
 * @param {number} ratePercent VAT rate in percent, e.g. 25.5
 * @param {string} currency currency for rounding
 * @returns {number} VAT part of the amount
 */
export function vatIncluded(gross, ratePercent, currency) {
  return roundMoney((gross * ratePercent) / (100 + ratePercent), currency);
}

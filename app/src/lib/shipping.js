/**
 * Delivery estimates between countries: days, price and customs (Part 1 sections 10.4, 11.2).
 * A simple model for the prototype: same country, neighbouring countries, or further away.
 */
import { EU_COUNTRIES } from '../config.js';

/** Country pairs with direct, fast parcel connections. */
const NEIGHBOURS = new Set([
  'FI-EE', 'FI-SE', 'FI-NO', 'SE-NO', 'SE-DK', 'DK-NO', 'EE-LV', 'LV-LT', 'LT-PL', 'DK-PL',
]);

/**
 * Tells whether two countries are neighbours in the parcel network.
 * @param {string} a country code
 * @param {string} b country code
 * @returns {boolean} true for a listed pair (in either order)
 */
function neighbours(a, b) {
  return NEIGHBOURS.has(`${a}-${b}`) || NEIGHBOURS.has(`${b}-${a}`);
}

/**
 * Estimated delivery time in days from a warehouse country to a buyer country.
 * @param {string} from warehouse country
 * @param {string} to buyer country
 * @returns {number} days
 */
export function deliveryDays(from, to) {
  if (from === to) return 1;
  let days = neighbours(from, to) ? 2 : 3;
  if (from === 'IS' || to === 'IS') days += 2;
  return days;
}

/**
 * Shipping price in EUR for one shipment. Heavy items (gearboxes, engines) go as freight.
 * @param {string} from warehouse country
 * @param {string} to buyer country
 * @param {boolean} heavy whether the shipment contains a heavy item
 * @returns {number} price in EUR
 */
export function shippingPriceEur(from, to, heavy) {
  let price;
  if (from === to) price = heavy ? 19 : 8.9;
  else if (neighbours(from, to)) price = heavy ? 29 : 14.9;
  else price = heavy ? 39 : 19.9;
  if (from === 'IS' || to === 'IS') price += 20;
  return price;
}

/**
 * Tells whether a shipment crosses the EU customs border (EU <-> NO/IS).
 * @param {string} from warehouse country
 * @param {string} to buyer country
 * @returns {boolean} true when customs clearance is needed
 */
export function customsRequired(from, to) {
  return EU_COUNTRIES.has(from) !== EU_COUNTRIES.has(to);
}

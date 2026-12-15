/**
 * OE (original equipment) part number helpers.
 */

/**
 * Normalises an OE number for matching: uppercase, without spaces, dashes or dots.
 * @param {string} value OE number as written by a seller or manufacturer
 * @returns {string} normalised OE number ('' for empty input)
 */
export function normalizeOe(value) {
  return String(value ?? '').toUpperCase().replace(/[\s\-.]/g, '');
}

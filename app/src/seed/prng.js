/**
 * Seeded pseudo-random number generator (mulberry32) and helpers, so that every install
 * generates exactly the same mock data.
 * The next() function is the Mulberry32 algorithm by Tommy Ettinger (public domain):
 * https://gist.github.com/tommyettinger/46a874533244883189143505d203312c
 */

/**
 * Creates a random source from a numeric seed.
 * @param {number} seed 32-bit seed
 * @returns {object} random helpers bound to this seed
 */
export function createRng(seed) {
  let state = seed >>> 0;

  /**
   * Returns the next float in [0, 1).
   * @returns {number} random float
   */
  function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  return {
    next,
    /**
     * Returns an integer in [min, max].
     * @param {number} min lower bound (inclusive)
     * @param {number} max upper bound (inclusive)
     * @returns {number} random integer
     */
    int(min, max) {
      return min + Math.floor(next() * (max - min + 1));
    },
    /**
     * Returns a float in [min, max).
     * @param {number} min lower bound
     * @param {number} max upper bound
     * @returns {number} random float
     */
    float(min, max) {
      return min + next() * (max - min);
    },
    /**
     * Returns true with the given probability.
     * @param {number} p probability 0..1
     * @returns {boolean} outcome
     */
    chance(p) {
      return next() < p;
    },
    /**
     * Returns a random element of an array.
     * @param {Array} arr non-empty array
     * @returns {*} element
     */
    pick(arr) {
      return arr[Math.floor(next() * arr.length)];
    },
    /**
     * Returns a random element using weights.
     * @param {Array} arr elements
     * @param {Function} weightOf element => weight
     * @returns {*} element
     */
    weighted(arr, weightOf) {
      const total = arr.reduce((s, x) => s + weightOf(x), 0);
      let r = next() * total;
      for (const x of arr) {
        r -= weightOf(x);
        if (r < 0) return x;
      }
      return arr[arr.length - 1];
    },
    /**
     * Returns a shuffled copy of an array (Fisher-Yates).
     * @param {Array} arr array
     * @returns {Array} shuffled copy
     */
    shuffle(arr) {
      const a = arr.slice();
      for (let i = a.length - 1; i > 0; i -= 1) {
        const j = Math.floor(next() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    },
  };
}

/**
 * Builds a fast weighted sampler for large arrays (cumulative weights + binary search).
 * @param {Array} items elements
 * @param {Function} weightOf element => weight
 * @returns {Function} (rng) => element
 */
export function weightedSampler(items, weightOf) {
  const cumulative = [];
  let total = 0;
  for (const item of items) {
    total += weightOf(item);
    cumulative.push(total);
  }
  return (rng) => {
    const r = rng.next() * total;
    let lo = 0;
    let hi = cumulative.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumulative[mid] > r) hi = mid; else lo = mid + 1;
    }
    return items[lo];
  };
}

/**
 * Fills a pattern: N = digit, L = letter (no I, O, Q), other characters are kept.
 * @param {object} rng random source
 * @param {string} pattern e.g. 'LLL-NNN'
 * @returns {string} generated string
 */
export function fillPattern(rng, pattern) {
  const letters = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  let out = '';
  for (const ch of pattern) {
    if (ch === 'N') out += String(rng.int(0, 9));
    else if (ch === 'L') out += letters[rng.int(0, letters.length - 1)];
    else out += ch;
  }
  return out;
}

/**
 * Checks that every named function in the project has a JSDoc comment with a description,
 * an @param tag for each parameter and an @returns tag (course requirement: every
 * function documents its input and output).
 *
 * Usage: node app/scripts/check-jsdoc.js   (exit code 1 if something is missing)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIRS = ['src', 'public/js', 'scripts'];

/** Patterns of named function declarations: [regex, group index of the parameter list]. */
const PATTERNS = [
  /^\s*(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/,
  /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?\(([^()]*)\)\s*=>/,
  /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*=>/,
  /^\s*(?:async\s+)?([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{\s*$/,
  /^\s*(?:Element\.prototype\.\w+|[\w.]+)\s*=\s*function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)/,
];
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'constructor']);

/**
 * Lists the .js files under a directory recursively.
 * @param {string} dir directory
 * @returns {string[]} file paths
 */
function jsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : jsFiles(p);
    return e.name.endsWith('.js') ? [p] : [];
  });
}

/**
 * Extracts parameter names from a parameter list (destructured params count as one).
 * @param {string} list text between the parentheses
 * @returns {string[]} parameter names ('' for destructured parameters)
 */
function paramNames(list) {
  const out = [];
  let depth = 0;
  let current = '';
  for (const ch of list) {
    if ('{[('.includes(ch)) depth += 1;
    if ('}])'.includes(ch)) depth -= 1;
    if (ch === ',' && depth === 0) { out.push(current); current = ''; } else current += ch;
  }
  if (current.trim()) out.push(current);
  return out.map((p) => p.trim()).filter(Boolean)
    .map((p) => (/^[{[]/.test(p) ? '' : p.replace(/^\.\.\./, '').split('=')[0].trim()));
}

/**
 * Returns the JSDoc block that ends right above a line, if any.
 * @param {string[]} lines file lines
 * @param {number} index line index of the function
 * @returns {string|null} comment text
 */
function docAbove(lines, index) {
  let i = index - 1;
  while (i >= 0 && lines[i].trim() === '') i -= 1;
  if (i < 0 || !lines[i].trim().endsWith('*/')) return null;
  const end = i;
  while (i >= 0 && !lines[i].includes('/**')) i -= 1;
  return i < 0 ? null : lines.slice(i, end + 1).join('\n');
}

const problems = [];
let checked = 0;
for (const file of DIRS.flatMap((d) => jsFiles(path.join(root, d)))) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const re of PATTERNS) {
      const m = re.exec(line);
      if (!m || KEYWORDS.has(m[1])) continue;
      checked += 1;
      const doc = docAbove(lines, i);
      const where = `${path.relative(root, file)}:${i + 1} ${m[1]}()`;
      if (!doc) { problems.push(`${where}: no JSDoc comment`); break; }
      const description = doc.split('\n').map((l) => l.replace(/^\s*\/?\*+\/?/, '').trim()).find((l) => l && !l.startsWith('@'));
      if (!description) problems.push(`${where}: no description`);
      if (!/@returns?\b/.test(doc)) problems.push(`${where}: no @returns`);
      const params = paramNames(m[2] || '');
      const documented = (doc.match(/@param\b/g) || []).length;
      for (const p of params.filter(Boolean)) {
        if (!new RegExp(`@param\\s+(\\{[^}]*\\}\\s+)?\\[?${p.replace(/\$/g, '\\$')}\\b`).test(doc)) problems.push(`${where}: no @param for ${p}`);
      }
      if (params.length > documented) problems.push(`${where}: ${params.length} parameters but ${documented} @param tags`);
      break;
    }
  });
}

if (problems.length) {
  console.log(problems.join('\n'));
  console.log(`\n${problems.length} problem(s) in ${checked} functions`);
  process.exit(1);
}
console.log(`JSDoc OK: ${checked} functions documented with description, @param and @returns`);

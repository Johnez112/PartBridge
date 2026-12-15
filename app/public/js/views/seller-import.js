/**
 * CSV product import in three steps (scenario 3, Part 1 figure 3): upload, check data,
 * publish. The browser reads the file with FileReader and sends the text as JSON. Every
 * row is validated against the region's catalogue copy; publishing writes all valid rows
 * in one transaction to the seller region's primary.
 */
import { api, apiText, h, num, toast } from '../api.js';

/**
 * Renders the import page.
 * @param {HTMLElement} main container
 * @returns {Promise<void>}
 */
export async function sellerImportView(main) {
  let csv = null;
  let fileName = null;
  let result = null;
  let published = null;
  let filter = 'all';
  const steps = h('div', { class: 'steps' });
  const left = h('div', { class: 'grid' });
  const right = h('section', { class: 'card' });

  /**
   * Renders the step indicator.
   * @returns {void}
   */
  const renderSteps = () => {
    const at = published ? 3 : result ? 2 : 1;
    /**
     * Builds one step of the indicator.
     * @param {number} n step number
     * @param {string} label step name
     * @returns {HTMLElement} step element
     */
    const step = (n, label) => h('span', { class: at > n || published ? 'done' : at === n ? 'on' : '' }, h('span', { class: 'n' }, at > n || published ? '✓' : n), ` ${label}`);
    steps.replaceChildren(step(1, 'Upload file'), h('span', { class: 'sep' }), step(2, 'Check data'), h('span', { class: 'sep' }), step(3, 'Publish'));
  };

  /**
   * Sends the CSV to validation and shows the result.
   * @returns {Promise<void>}
   */
  const validate = async () => {
    try {
      result = await api('POST', '/api/seller/import/validate', { csv });
      published = null;
      render();
    } catch (err) {
      toast(err.message, true);
    }
  };

  /**
   * Reads a chosen file with FileReader.
   * @param {File} file CSV file
   * @returns {void}
   */
  const readFile = (file) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => { csv = String(reader.result); fileName = `${file.name} · ${Math.round(file.size / 1024)} KB`; validate(); };
    reader.readAsText(file);
  };

  /**
   * Loads the sample CSV from the server (real OE numbers plus broken rows).
   * @param {boolean} download also save it as a file
   * @returns {Promise<void>}
   */
  const sample = async (download) => {
    const text = await apiText('/api/seller/import/sample.csv');
    if (download) {
      const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: 'partbridge-sample.csv' });
      a.click();
      return;
    }
    csv = text;
    fileName = 'partbridge-sample.csv (sample)';
    validate();
  };

  /**
   * Publishes the valid rows.
   * @param {HTMLButtonElement} btn publish button
   * @returns {Promise<void>}
   */
  const publish = async (btn) => {
    btn.disabled = true;
    try {
      published = await api('POST', '/api/seller/import/publish', { csv });
      toast(`Published ${published.published} products (${published.inserted} new, ${published.updated} updated)`);
      render();
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  };

  /**
   * Builds the "catalogue match" cell of a preview row.
   * @param {object} r validated row
   * @returns {HTMLElement} badge
   */
  const matchCell = (r) => {
    if (r.errors.length) return h('span', { class: 'badge red' }, `✕ ${r.errors.join(', ')}`);
    if (r.warnings.length) return h('span', { class: 'badge amber' }, `! ${r.warnings.join(', ')}`);
    return h('span', { class: 'badge green' }, `✓ ${r.models} models`);
  };

  /**
   * Renders the whole page.
   * @returns {void}
   */
  const render = () => {
    renderSteps();
    const fileInput = h('input', { type: 'file', accept: '.csv,text/csv', style: 'display:none', onchange: (e) => readFile(e.target.files[0]) });
    const drop = h('div', { class: 'drop' },
      'Drag a CSV file here or ', h('a', { href: '#/seller/import', onclick: (e) => { e.preventDefault(); fileInput.click(); } }, 'browse'), fileInput,
      fileName && h('div', { class: 'row', style: 'justify-content:center;margin-top:.8rem' }, h('span', { class: 'badge green' }, 'CSV'), h('b', {}, fileName), result && h('span', { class: 'muted' }, `${num(result.summary.total)} rows`)));
    drop.addEventListener('dragover', (e) => e.preventDefault());
    drop.addEventListener('drop', (e) => { e.preventDefault(); readFile(e.dataTransfer.files[0]); });
    const s = result?.summary;
    left.replaceChildren(
      h('section', { class: 'card' }, h('h2', {}, '1. Product file (CSV)'), drop,
        h('div', { class: 'row', style: 'margin-top:.8rem' },
          h('button', { class: 'btn ghost small', onclick: () => sample(false) }, 'Use sample file'),
          h('button', { class: 'btn ghost small', onclick: () => sample(true) }, 'Download sample CSV')),
        h('p', { class: 'muted small' }, 'Columns: sku, oe_number, title, condition (new/used), quantity, price, mileage_km, description, warehouse (optional).')),
      h('section', { class: 'card' }, h('h2', {}, '2. Validation'),
        s ? h('div', { class: 'grid cols-2', style: 'grid-template-columns:repeat(3,1fr)' },
          h('div', { class: 'statbox' }, h('b', { style: 'color:var(--green)' }, num(s.ready)), 'ready'),
          h('div', { class: 'statbox' }, h('b', { style: 'color:var(--amber)' }, num(s.warnings)), 'warnings'),
          h('div', { class: 'statbox' }, h('b', { style: 'color:var(--red)' }, num(s.errors)), 'errors')) : h('p', { class: 'muted' }, 'Upload a file to check it.'),
        h('p', { class: 'muted small' }, 'OE numbers are matched against the PartBridge parts catalogue (your region\'s local copy) to find compatible vehicles. The catalogue itself is read only.')),
      h('section', { class: 'card' }, h('h2', {}, '3. Photos (optional)'),
        h('p', { class: 'muted small' }, 'In production, photos go to object storage (S3 / MinIO), not to the database. Not part of the prototype.')),
    );
    if (!result) {
      right.replaceChildren(h('div', { class: 'empty' }, 'The preview appears here after the file has been checked.'));
      return;
    }
    const rows = result.rows.filter((r) => filter === 'all' || r.status === filter);
    const publishBtn = h('button', { class: 'btn', disabled: !s.ready || Boolean(published) }, published ? `✓ Published ${num(published.published)} products` : `Publish ${num(s.ready)} products`);
    publishBtn.addEventListener('click', () => publish(publishBtn));
    right.replaceChildren(
      h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, 'Preview'),
        h('select', { style: 'width:auto', onchange: (e) => { filter = e.target.value; render(); } },
          [['all', 'All rows'], ['error', 'Errors'], ['warning', 'Warnings'], ['ok', 'Ready']].map(([v, t]) => h('option', { value: v, selected: v === filter }, t))),
        h('span', { class: 'spacer' }), h('span', { class: 'muted' }, `Showing ${rows.length} of ${num(s.total)}`)),
      h('div', { style: 'overflow:auto;max-height:520px' }, h('table', {},
        h('thead', {}, h('tr', {}, ['SKU', 'OE number', 'Part', 'Condition', 'Qty', `Price (${result.seller.currency})`, 'Action', 'Catalogue match'].map((t) => h('th', {}, t)))),
        h('tbody', {}, rows.map((r) => h('tr', { class: r.status === 'error' ? 'err' : '' },
          h('td', { class: 'mono' }, r.sku || '–'), h('td', { class: 'mono' }, r.oe || '—'), h('td', {}, r.title),
          h('td', {}, r.condition), h('td', { class: 'right' }, r.quantity), h('td', { class: 'right' }, typeof r.price === 'number' ? r.price.toFixed(2) : r.price),
          h('td', { class: 'muted' }, r.action), h('td', {}, matchCell(r))))))),
      h('div', { class: 'row', style: 'margin-top:1rem' },
        h('span', { class: 'muted' }, published
          ? `Written in one transaction to your region's primary (synchronous_commit = remote_apply): ${published.inserted} new, ${published.updated} updated, ${published.skipped} skipped.`
          : 'Rows with errors are skipped. You can fix them and import again.'),
        h('span', { class: 'spacer' }), publishBtn),
    );
  };

  main.replaceChildren(h('div', { class: 'page-head' }, h('h1', {}, 'Import products'), steps),
    h('div', { class: 'import-layout' }, left, right));
  render();
}

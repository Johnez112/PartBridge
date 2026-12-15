/**
 * Region overview for administrators (scenario 5, Part 1 figure 5): switch the viewed
 * region (written to the audit log), primary and replica state, replication mode and lag,
 * row counts read from the replica, catalogue copy, latest orders without personal data,
 * catalogue publication and in-doubt 2PC transactions with recovery.
 */
import { api, h, money, num, when, cc, statusBadge, toast } from '../api.js';

let current = 'FI';
const NAMES = { FI: 'Finland', SE: 'Sweden', NO: 'Norway', PL: 'Poland' };
const HEALTH_DOT = { healthy: '', lag: 'amber', degraded: 'amber', down: 'red' };
const HEALTH_BADGE = { healthy: 'green', lag: 'amber', degraded: 'amber', down: 'red' };

/**
 * Renders the region overview page.
 * @param {HTMLElement} main container
 * @returns {Promise<void>}
 */
export async function adminRegionsView(main) {
  let overview = await api('GET', '/api/admin/regions');
  let detail = null;
  let twopc = null;

  const seg = h('div', { class: 'seg' });
  const cards = h('div', { class: 'grid cols-4' });
  const ordersCard = h('section', { class: 'card' });
  const side = h('div', { class: 'grid' });
  const twopcCard = h('section', { class: 'card', style: 'margin-top:1rem' });

  /**
   * Loads one region's details (this is the audited "region switch").
   * @param {string} code region code
   * @returns {Promise<void>}
   */
  const switchTo = async (code) => {
    const from = current;
    current = code;
    renderSeg();
    detail = await api('GET', `/api/admin/regions/${code}?from=${from}`);
    renderDetail();
  };

  /**
   * Reloads everything (overview, current region, in-doubt transactions).
   * @returns {Promise<void>}
   */
  const refresh = async () => {
    [overview, twopc] = await Promise.all([api('GET', '/api/admin/regions'), api('GET', '/api/admin/twopc')]);
    detail = await api('GET', `/api/admin/regions/${current}?from=${current}`);
    renderSeg();
    renderDetail();
    renderSide();
    renderTwopc();
  };

  /**
   * Promotes the viewed region's replica after a confirmation (refused by the server
   * while the primary is still reachable).
   * @returns {Promise<void>}
   */
  const promote = async () => {
    if (!confirm(`Promote ${current.toLowerCase()}-replica to primary? Only do this when ${current.toLowerCase()}-primary is down.`)) return;
    try {
      const out = await api('POST', `/api/admin/regions/${current}/promote`);
      toast(`${out.promoted} is now the primary of ${out.region}`);
      await refresh();
    } catch (err) {
      toast(err.message, true);
    }
  };

  /**
   * Renders the region selector with health dots.
   * @returns {void}
   */
  const renderSeg = () => {
    seg.replaceChildren(...overview.regions.map((r) => h('button', { class: r.region === current ? 'on' : '', onclick: () => switchTo(r.region) },
      cc(r.region), NAMES[r.region], h('span', { class: `dot ${HEALTH_DOT[r.health.status]}` }))));
  };

  /**
   * Renders the four cards and the latest orders of the viewed region.
   * @returns {void}
   */
  const renderDetail = () => {
    if (!detail) return;
    const lc = current.toLowerCase();
    const w = detail.writer;
    const r = detail.reader;
    const standby = detail.replication[0];
    const d = detail.data || {};
    const promoted = w.node === `${lc}-replica`;
    cards.replaceChildren(
      h('section', { class: 'card' },
        h('div', { class: 'row' }, h('span', { class: `dot ${w.up ? '' : 'red'}` }), h('b', {}, w.node), h('span', { class: 'spacer' }), h('span', { class: 'badge teal' }, promoted ? 'Promoted' : 'Primary')),
        h('div', { class: 'kv' }, h('span', {}, 'Status'), h('span', {}, w.up ? (w.inRecovery ? 'In recovery' : 'Accepting writes') : 'Unreachable')),
        h('div', { class: 'kv' }, h('span', {}, 'Connections'), h('span', {}, w.up ? `${w.connections} / ${w.maxConnections}` : '–')),
        h('div', { class: 'kv' }, h('span', {}, 'Transactions / s'), h('span', {}, w.tps ?? '…')),
        h('div', { class: 'kv' }, h('span', {}, 'synchronous_standby_names'), h('span', { class: 'mono small' }, w.up ? (w.synchronousStandbyNames || "''") : '–'))),
      h('section', { class: 'card' },
        h('div', { class: 'row' }, h('span', { class: `dot ${r.up ? '' : 'red'}` }), h('b', {}, r.node), h('span', { class: 'spacer' }), h('span', { class: 'badge grey' }, 'Replica')),
        h('div', { class: 'kv' }, h('span', {}, 'Replication'), h('span', {}, standby ? (standby.sync_state === 'sync' ? 'Synchronous' : standby.sync_state === 'async' ? 'Asynchronous' : standby.sync_state) : r.up ? 'Not streaming' : 'Unreachable')),
        h('div', { class: 'kv' }, h('span', {}, 'Lag'), h('span', {}, standby?.replay_lag_s != null ? `${standby.replay_lag_s.toFixed(3)} s` : standby ? '0 s' : '–')),
        h('div', { class: 'kv' }, h('span', {}, 'Lag (bytes)'), h('span', {}, standby ? num(standby.lag_bytes) : '–')),
        h('div', { class: 'kv' }, h('span', {}, 'Transactions / s'), h('span', {}, r.up ? r.tps ?? '…' : '–'))),
      h('section', { class: 'card' }, h('b', {}, 'Data in this region'),
        d.error ? h('p', { class: 'muted' }, d.error) : [
          h('div', { class: 'kv' }, h('span', {}, 'Buyers'), h('span', {}, num(d.buyers))),
          h('div', { class: 'kv' }, h('span', {}, 'Sellers / listings'), h('span', {}, `${num(d.sellers)} / ${num(d.listings)}`)),
          h('div', { class: 'kv' }, h('span', {}, 'Orders (30 days)'), h('span', {}, num(d.orders_30d))),
          h('div', { class: 'kv' }, h('span', {}, 'Seller orders (30 days)'), h('span', {}, num(d.seller_orders_30d))),
          h('div', { class: 'muted small' }, `Read from ${detail.readFrom}`)]),
      h('section', { class: 'card' },
        h('div', { class: 'row' }, h('span', { class: `dot ${detail.subscription?.workerRunning ? '' : 'amber'}` }), h('b', {}, 'Catalogue copy'), h('span', { class: 'spacer' }), h('span', { class: 'badge grey' }, 'Logical repl.')),
        h('div', { class: 'kv' }, h('span', {}, 'Parts / vehicles'), h('span', {}, `${num(d.parts)} / ${num(d.models)}`)),
        h('div', { class: 'kv' }, h('span', {}, 'Last sync'), h('span', {}, detail.subscription?.lastMsgAgeS != null ? `${Math.round(detail.subscription.lastMsgAgeS)} s ago` : '–')),
        h('div', { class: 'kv' }, h('span', {}, 'Version'), h('span', {}, d.catalog_version ?? '–')),
        h('div', { class: 'kv' }, h('span', {}, 'Subscription'), h('span', { class: 'mono small' }, detail.subscription?.name ?? '–'))),
    );
    ordersCard.replaceChildren(
      h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, `Latest orders · ${NAMES[current]} region`), h('span', { class: 'spacer' }),
        h('span', { class: 'muted small' }, `Personal data hidden · read from ${detail.readFrom}`)),
      h('table', {}, h('thead', {}, h('tr', {}, ['Order', 'Buyer', 'Country', 'Sellers', 'Status', 'Total', 'Created'].map((t) => h('th', {}, t)))),
        h('tbody', {}, detail.orders.map((o) => h('tr', {},
          h('td', { class: 'mono' }, o.order_id), h('td', {}, o.buyer_label), h('td', {}, cc(o.buyer_country)),
          h('td', {}, `${o.seller_count} (${o.seller_regions.join(', ')})`), h('td', {}, statusBadge(o.status)),
          h('td', { class: 'right' }, money(o.total_amount, o.currency)), h('td', { class: 'muted' }, when(o.created_at)))))),
    );
  };

  /**
   * Renders the "All regions" list and the catalogue master card.
   * @returns {void}
   */
  const renderSide = () => {
    const c = overview.catalog;
    const note = h('input', { type: 'text', placeholder: 'Change note, e.g. New VW parts' });
    const pub = h('button', { class: 'btn small' }, 'Publish catalogue update');
    pub.addEventListener('click', async () => {
      pub.disabled = true;
      try {
        const out = await api('POST', '/api/admin/catalog/publish', { note: note.value || undefined });
        toast(`Version ${out.version.version} reached: ${out.arrivals.map((a) => `${a.region} ${a.ms === null ? 'not yet' : `${a.ms} ms`}`).join(', ')}`);
        await refresh();
      } catch (err) {
        toast(err.message, true);
      }
      pub.disabled = false;
    });
    side.replaceChildren(
      h('section', { class: 'card' }, h('h2', {}, 'All regions'),
        overview.regions.map((r) => h('div', { class: 'region-line' }, cc(r.region),
          h('div', {}, h('b', {}, NAMES[r.region]), h('div', { class: 'muted small' }, `${r.countries.join(', ')} · 2 nodes · writer ${r.writer.node}`)),
          h('span', { class: 'spacer' }), h('span', { class: `badge ${HEALTH_BADGE[r.health.status]}` }, r.health.label)))),
      h('section', { class: 'card' }, h('h2', {}, 'Catalogue master'),
        h('div', { class: 'kv' }, h('span', {}, 'catalog-db'), h('span', {}, c.up ? 'Healthy' : 'Unreachable')),
        h('div', { class: 'kv' }, h('span', {}, 'Version'), h('span', {}, c.version ?? '–')),
        h('div', { class: 'kv' }, h('span', {}, 'Published to'), h('span', {}, `${c.regionsUpToDate} / 4 regions`)),
        note, h('div', { style: 'height:.5rem' }), pub),
      h('section', { class: 'card' }, h('h2', {}, 'Health monitor'),
        (overview.events || []).length === 0 ? h('p', { class: 'muted small' }, 'No events. Nodes are probed every 3 s; a replica down for more than 10 s switches its primary to asynchronous mode.')
          : overview.events.map((e) => h('div', { class: 'small', style: 'margin:.35rem 0' }, h('span', { class: `rg ${e.region}` }, e.region), ` ${when(e.at)} ${e.message}`))),
    );
  };

  /**
   * Renders the in-doubt transactions card.
   * @returns {void}
   */
  const renderTwopc = () => {
    if (!twopc) { twopcCard.replaceChildren(h('h2', {}, 'In-doubt transactions (2PC)'), h('p', { class: 'muted' }, 'Loading…')); return; }
    const run = h('button', { class: 'btn small' }, 'Run recovery');
    run.addEventListener('click', async () => {
      run.disabled = true;
      try {
        const out = await api('POST', '/api/admin/twopc/recover', { minAgeSeconds: 5 });
        toast(out.actions.length ? out.actions.map((a) => `${a.gid}: ${a.action}`).join(' · ') : 'Nothing to recover (transactions younger than 5 s are left alone)');
        await refresh();
      } catch (err) {
        toast(err.message, true);
      }
      run.disabled = false;
    });
    twopcCard.replaceChildren(
      h('div', { class: 'row' }, h('h2', { style: 'margin:0' }, 'In-doubt transactions (2PC)'), h('span', { class: 'spacer' }),
        h('span', { class: 'muted small' }, 'Commit decision → COMMIT PREPARED; abort or no decision → ROLLBACK PREPARED (presumed abort). Runs automatically every 30 s for transactions older than 60 s.'), run),
      twopc.prepared.length === 0 ? h('p', { class: 'muted' }, 'No prepared transactions in any region.') : h('table', {},
        h('thead', {}, h('tr', {}, ['GID', 'Participant', 'Coordinator decision', 'Prepared', 'Age'].map((t) => h('th', {}, t)))),
        h('tbody', {}, twopc.prepared.map((p) => h('tr', {}, h('td', { class: 'mono' }, p.gid), h('td', {}, h('span', { class: `rg ${p.region}` }, p.region)),
          h('td', {}, h('span', { class: `badge ${p.decision === 'commit' ? 'green' : p.decision === 'pending' ? 'amber' : 'red'}` }, p.decision)),
          h('td', { class: 'muted' }, when(p.prepared)), h('td', {}, `${p.age_s} s`))))),
      twopc.lockedStock.length > 0 && [h('h3', { style: 'margin-top:1rem' }, 'Stock rows locked by prepared transactions'),
        h('table', {}, h('tbody', {}, twopc.lockedStock.map((l) => h('tr', {}, h('td', {}, h('span', { class: `rg ${l.region}` }, l.region)),
          h('td', { class: 'mono' }, l.listing_id), h('td', {}, l.title), h('td', {}, `stock ${l.quantity}`), h('td', { class: 'mono muted' }, l.gid)))))],
      twopc.unreachable.length > 0 && h('p', { class: 'banner amber' }, `Not reachable: ${twopc.unreachable.map((u) => u.region).join(', ')}`),
    );
  };

  main.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', {}, 'Region overview'),
      h('div', {}, h('div', { class: 'muted small' }, 'Viewing database'), seg), h('span', { class: 'spacer' }),
      h('button', { class: 'btn ghost', onclick: promote }, 'Promote replica…'),
      h('button', { class: 'btn ghost', onclick: refresh }, 'Refresh')),
    cards,
    h('div', { class: 'admin-layout' }, ordersCard, side),
    twopcCard,
  );
  renderSeg();
  renderSide();
  renderTwopc();
  detail = await api('GET', `/api/admin/regions/${current}`);
  renderDetail();
  twopc = await api('GET', '/api/admin/twopc');
  renderTwopc();
}

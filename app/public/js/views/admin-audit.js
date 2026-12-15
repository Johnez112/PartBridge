/**
 * Audit log (Part 1 section 5.6): admin region switches, customer-service reads of
 * personal data, catalogue publications and recovery runs, collected from every region's
 * append-only audit_log.
 */
import { api, h, when } from '../api.js';

/**
 * Renders the audit log page.
 * @param {HTMLElement} main container
 * @returns {Promise<void>}
 */
export async function adminAuditView(main) {
  const { entries, unreachable } = await api('GET', '/api/admin/audit?limit=300');
  main.replaceChildren(
    h('div', { class: 'page-head' }, h('h1', {}, 'Audit log'),
      h('span', { class: 'muted' }, 'Append-only: a trigger rejects UPDATE, DELETE and TRUNCATE in every region.')),
    unreachable.length > 0 && h('div', { class: 'banner amber' }, `Not reachable: ${unreachable.join(', ')}`),
    h('section', { class: 'card' }, entries.length === 0 ? h('div', { class: 'empty' }, 'No entries yet.') : h('table', {},
      h('thead', {}, h('tr', {}, ['Time', 'Stored in', 'Actor', 'From region', 'Action', 'Details'].map((t) => h('th', {}, t)))),
      h('tbody', {}, entries.map((e) => h('tr', {},
        h('td', { class: 'muted' }, when(e.at)),
        h('td', {}, h('span', { class: `rg ${e.stored_in}` }, e.stored_in)),
        h('td', {}, `${e.actor_role} #${e.actor_user_id ?? '–'}`),
        h('td', {}, e.actor_region ?? '–'),
        h('td', { class: 'mono' }, e.action),
        h('td', { class: 'mono small muted' }, JSON.stringify(e.details))))))),
  );
}

/** Escape every value from a user or API before inserting it into HTML. */
export function escapeHtml(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (character) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[character],
  );
}
export const formatTime = (timestamp) => new Date(timestamp).toLocaleString();
export const canManagePlant = (user) =>
  ['Admin', 'Plant Manager', 'Supervisor'].includes(user.role);

export function inputField(label, name, type = 'text', attributes = '') {
  return `<label>${label}<input name="${name}" type="${type}" required ${attributes}></label>`;
}
export function selectField(label, name, options) {
  return `<label>${label}<select name="${name}" aria-label="${escapeHtml(label)}" required>${options}</select></label>`;
}
export function optionsFor(records) {
  return records
    .map(
      (record) =>
        `<option value="${escapeHtml(record.id)}">${escapeHtml(record.id)} · ${escapeHtml(record.name)}</option>`,
    )
    .join('');
}
export function form(id, fields, submitLabel) {
  return `<form id="${id}">
    ${fields}
    <div class="error" role="alert"></div>
    <button type="submit">${submitLabel}</button>
  </form>`;
}
export function labelButton(kind, id) {
  return `<button class="link" data-label="${kind}" data-id="${escapeHtml(id)}" aria-label="Generate QR for ${escapeHtml(id)}">${icon('readers')} QR label</button>`;
}
export function locationLink(s, id) {
  const name = s.locations.find((l) => l.id === id)?.name || id;
  return `<button class="link" data-directory="locations" data-id="${escapeHtml(id)}">${escapeHtml(name)}</button>`;
}

export function pagedList(rows, headers) {
  const pages = [];
  const tag = headers ? 'tbody' : 'div';
  for (let start = 0; start < rows.length; start += 10) {
    pages.push(
      `<${tag} data-list-page="${start / 10}" ${start ? 'hidden' : ''}>${rows.slice(start, start + 10).join('')}</${tag}>`,
    );
  }
  const content = headers
    ? `<div class="table"><table>
    <thead><tr>${headers.map((header) => `<th>${header}</th>`).join('')}</tr></thead>
    ${pages.join('')}
  </table></div>`
    : pages.join('');
  if (pages.length <= 1) return content;
  return `<div class="paged-list">${content}<div class="pager">
    <span role="status">Page <span data-list-number>1</span> of ${pages.length} · ${rows.length} records</span>
    <div class="actions"><button type="button" class="btn" data-list-step="-1" disabled>Previous</button><button type="button" class="btn" data-list-step="1">Next</button></div>
  </div></div>`;
}
export function dataTable(headers, rows) {
  if (!rows.length) return '<div class="empty">No records yet.</div>';
  return pagedList(rows, headers);
}
export function pageTitle(title, subtitle) {
  return `<h1>${title}</h1><p class="subtitle">${subtitle}</p>`;
}

const paths = {
  trolley:
    'M2 4h3l2 13h14M9 5h10v9H9zM14 5v3M10 20a1 1 0 1 1-2 0 1 1 0 1 1 2 0m10 0a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  dashboard: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  kanban: 'M3 4h18v16H3zM9 4v16m6-16v16',
  fleet: 'M3 6h3m4 0h11M3 12h3m4 0h11M3 18h3m4 0h11',
  movement: 'M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M3 12h18M8 8v8m4-8v8m4-8v8',
  approvals: 'M9 5H5v16h14V5h-4M9 3h6v4H9zM8 14l3 3 5-6',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l3 2',
  reports: 'M3 3v18h18M8 17v-5m5 5V5m5 12V9',
  masters: 'M3 21V9l6 4V9l6 4 1-10h4l1 18zM7 17h1m4 0h1m4 0h1',
  policies: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zM13 14h4v6h-4z',
  audit: 'M12 2 3 6v6q0 6 9 10 9-4 9-10V6Z M8 12l3 3 5-6',
  readers: 'M3 4h7v7H3zm11 0h7v7h-7zM3 15h7v6H3zm11 0h3v3h4v3m-7 0h1m6-6v1',
  users: 'M15 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M3 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2',
  refresh: 'M20 10a8 8 0 0 0-15-2l-2 3m0-6v6h6m-5 3a8 8 0 0 0 15 2l2-3m0 6v-6h-6',
  logout: 'M11 3H4v18h7m-1-9h11m-5-5 5 5-5 5',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  check: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M8 12l3 3 5-6',
  transit: 'M2 7h15m-5-5 5 5-5 5m10 5H7m5-5-5 5 5 5',
  upload: 'M12 16V3m-6 6 6-6 6 6M4 14v6h16v-6',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2',
  search: 'M17 10A7 7 0 1 1 3 10a7 7 0 1 1 14 0m-2 5 6 6',
  eye: 'M2 12q10-15 20 0-10 15-20 0M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 4v3',
};
export function icon(name) {
  return `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}

export function paginate(s, items) {
  const page = Math.min(s.pageIndex || 0, Math.max(0, Math.ceil(items.length / 10) - 1));
  return {
    items: items.slice(page * 10, page * 10 + 10),
    controls: pager(page, (page + 1) * 10 < items.length, items.length),
  };
}
export function pager(page, more, total) {
  if (!page && !more) return '';
  return `<div class="pager"><span role="status">Page ${page + 1}${total ? ' of ' + Math.ceil(total / 10) + ' · ' + total + ' records' : ''}</span><div class="actions"><button class="btn" data-turn="${page - 1}" ${!page ? 'disabled' : ''}>Previous</button><button class="btn" data-turn="${page + 1}" ${!more ? 'disabled' : ''}>Next</button></div></div>`;
}

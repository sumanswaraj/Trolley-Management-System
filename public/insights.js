import {
  escapeHtml as e,
  formatTime,
  form,
  dataTable,
  optionsFor,
  inputField,
  selectField,
  canManagePlant,
  pageTitle,
  paginate,
  pagedList,
  labelButton,
  locationLink,
} from './ui.js';

export const reportOptions = {
  daily: 'Daily movements',
  history: 'Movement history',
  exceptions: 'Exceptions',
  utilization: 'Fleet utilization',
  locations: 'Location occupancy',
  products: 'Products and batches',
  overdue: 'Overdue assets',
  outside: 'Outside plant',
  returns: 'External returns',
  pm: 'Preventive maintenance',
  analytics: 'Plant analytics',
};
export const kinds = [
  'Transfer',
  'Issue',
  'Return',
  'Dispatch',
  'Receipt',
  'Production',
  'Assembly',
  'Quality',
  'Maintenance',
  'Relocation',
];
export const choices = (items) => items.map((v) => `<option>${e(v)}</option>`).join('');
const dateInput = (n) =>
  n ? new Date(n - new Date(n).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
export function downloadButtons(params) {
  return `<div class="actions exports">${['csv', 'xlsx', 'pdf'].map((ext, i) => `<button class="btn" data-download="${e(new URLSearchParams({ ...params, format: ext }))}">${['Export CSV', 'Excel', 'PDF'][i]}</button>`).join('')}</div>`;
}
const areaField = (value = '') =>
  `<label>Destination group<select name="movementType"><option value="">All areas</option>${['Outbound', 'Inbound', 'Store', 'Production', 'Assembly', 'Quality', 'FG Storage', 'Other'].map((name) => `<option ${name === value ? 'selected' : ''}>${name}</option>`).join('')}</select></label>`;
export function filters(s, audit) {
  const f = s.filters || {};
  return `<section class="card">${form(
    'history-filter',
    `<div class="import-columns">
 <label>Search<input name="q" placeholder="${audit ? 'User, action or details' : 'ID, batch or notes'}" value="${e(f.q)}"></label>
 </div><details ${Object.keys(f).some((k) => k !== 'q') ? 'open' : ''}><summary>More filters</summary><div class="import-columns mt">
 <label>${audit ? 'Entity' : 'Asset ID'}<input name="trolley" value="${e(f.trolley)}"></label>
 <label>Operator<input name="operator" value="${e(f.operator)}"></label>
 <label>From<input type="datetime-local" name="from" value="${dateInput(f.from)}"></label><label>To<input type="datetime-local" name="to" value="${dateInput(f.to)}"></label>
 ${
   audit
     ? `<label>Action<input name="action" value="${e(f.action)}"></label>`
     : `<label>Location<select name="location"><option value="">All locations</option>${optionsFor(s.locations)}</select></label>
 ${areaField(f.movementType)}<label>Product<select name="product"><option value="">All products</option>${optionsFor(s.products)}</select></label>
 <label>Status<select name="state"><option value="">All statuses</option>${choices(['Pending', 'In Transit', 'Received', 'Rejected'])}</select></label>
 <label>Type<select name="movement_type"><option value="">All types</option>${choices(kinds)}</select></label>`
 }</div></details>`,
    'Apply filters',
  )}
 <div class="row"><button class="link" data-page="${audit ? 'audit' : 'history'}">Clear filters</button>${audit ? '' : downloadButtons({ ...f, kind: 'history' })}</div></section>`;
}
export function reportsView(s, analytics = false) {
  const { report: r, reportData: d, reportKind: kind = 'daily' } = s;
  const range = ['daily', 'history', 'exceptions', 'analytics'].includes(kind);
  const params = range
    ? { kind, from: r.from, to: r.to, movementType: s.filters?.movementType || '' }
    : kind === 'pm'
      ? { kind, month: s.pm.month }
      : { kind };
  let content = '';
  if (d && kind !== 'pm') {
    const { items, controls } = paginate(s, d.rows);
    content = `<section class="card mt"><div class="row"><h3>${e(d.title)} · ${d.rows.length}</h3>${downloadButtons(params)}</div>
 ${range ? `<p class="hint">${e(formatTime(r.from))} – ${e(formatTime(r.to))} (local time) · Daily totals use UTC</p>` : ''}
 ${kind === 'daily' ? timingView(r) : ''}${analytics ? charts(d.rows) : ''}
 ${dataTable(
   d.columns.map(e),
   items.map((row) => `<tr>${row.map((v) => `<td>${e(v ?? '—')}</td>`).join('')}</tr>`),
 )}${controls}</section>`;
  }
  return (
    pageTitle(
      analytics ? 'Analytics' : 'Operational reports',
      range
        ? 'Movement dates use local time. Downloaded timestamps and daily totals use UTC.'
        : 'Current plant records',
    ) +
    `<section class="card">${
      analytics
        ? ''
        : `<label>Report<select id="report-kind">${Object.entries(reportOptions)
            .map(
              ([id, label]) =>
                `<option value="${id}" ${id === kind ? 'selected' : ''}>${label}</option>`,
            )
            .join('')}</select></label>`
    }
 ${range ? form('report-filter', `<div class="import-columns">${areaField(s.filters?.movementType)}${inputField('From (local time)', 'from', 'datetime-local', `value="${dateInput(r.from)}"`)}${inputField('To (local time)', 'to', 'datetime-local', `value="${dateInput(r.to)}"`)}</div>`, 'Calculate report') : ''}
 ${
   kind === 'daily'
     ? `<div class="cards">${[
         ['Requested', r.totals.requested],
         ['Received', r.totals.received || 0],
         ['Rejected', r.totals.rejected || 0],
         [
           'Mean hours to receipt',
           r.totals.mean_receipt_ms == null ? '—' : (r.totals.mean_receipt_ms / 3600000).toFixed(2),
         ],
       ]
         .map(
           ([label, value]) =>
             `<div class="card metric"><span>${label}</span><strong>${value}</strong></div>`,
         )
         .join('')}</div>`
     : ''
 }</section>` +
    content
  );
}
function charts(rows) {
  return `<div class="grid">${[
    'Fleet status',
    'Location',
    'Requests',
    'Arrivals',
    'Movements per asset',
    'Late movements',
    'Return hours',
  ]
    .map((label) => {
      const points = rows.filter(([name]) => name === label);
      const max = Math.max(1, ...points.map((r) => r[2]));
      return `<section><h3>${label}</h3>${pagedList(points.map(([, key, n]) => `<div class="area">${e(key)}<progress value="${n}" max="${max}"></progress>${n}</div>`)) || '<p class="hint">No activity</p>'}</section>`;
    })
    .join('')}</div>`;
}
const asset = (id) =>
  `<button class="link" data-page="scan" data-asset="${e(id)}">${e(id)}</button>`;
export function alertsView(s) {
  const decide = canManagePlant(s.user) || s.user.role === 'Quality User';
  const { items, controls } = paginate(s, s.incidents || []);
  return (
    pageTitle('Alerts', 'Review reported incidents and load mismatches.') +
    `<section class="card"><details><summary>Report an issue</summary>${form('raise', selectField('Asset', 'trolley', choices(s.trolleys.map((t) => t.id))) + selectField('Priority', 'priority', choices(['Normal', 'High', 'Critical'])) + inputField('Issue', 'issue'), 'Report issue')}</details>
 ${dataTable(
   ['Asset', 'Issue', 'Priority', 'Status', 'Updated', 'Action'],
   items.map(
     (i) =>
       `<tr><td>${asset(i.trolley)}</td><td>${e(i.issue)}</td><td>${e(i.priority)}</td><td>${e(i.stage)}<small>${e(i.note)}</small></td><td>${formatTime(i.updated)}</td><td>${decide ? (i.stage === 'Resolved' ? ['Reopen'] : i.stage === 'Open' ? ['Acknowledge', 'Resolve'] : ['Resolve']).map((action) => `<button class="btn" data-follow="${action.toLowerCase()}" data-version="${i.version}" data-id="${i.id}">${action}</button>`).join('') : ''}</td></tr>`,
   ),
 )}${controls}</section>
 <section class="card mt"><h3>My notifications</h3>${pagedList((s.notices || []).map((n) => `<div class="row"><p>${asset(n.trolley)} · ${e(n.message)}<small>${formatTime(n.created)}</small></p>${n.seen ? '' : `<button class="btn" data-follow="read" data-id="${n.id}">Mark read</button>`}</div>`)) || 'No notifications'}</section>`
  );
}
export function overdueView(s) {
  const now = Date.now();
  const { items, controls } = paginate(
    s,
    (s.deadlines || []).filter((d) => d.due <= now + 3600000),
  );
  return (
    pageTitle('Overdue assets', 'Past due or due in the next hour.') +
    `<section class="card">${dataTable(
      ['Asset', 'Location', 'Reason', 'Deadline', 'Follow-up'],
      items.map((d) => {
        const t = s.trolleys.find((t) => t.id === d.trolley);
        return `<tr><td>${asset(d.trolley)}</td><td>${e(d.location)}</td><td>${e(d.reason)}</td><td>${formatTime(d.due)}<small>${d.due > now ? 'Due soon' : Math.ceil((now - d.due) / 60000) + ' min late'}</small></td><td>${canManagePlant(s.user) && d.due <= now ? `<button class="btn" data-follow="remind" data-asset="${e(d.trolley)}" data-reason="${e(d.reason)}">Remind</button>` : ''}${t && !t.move && t.home !== t.location ? `<button class="btn" data-return="${e(t.id)}">Return</button>` : ''}</td></tr>`;
      }),
    )}${controls}${downloadButtons({ kind: 'overdue' })}</section>`
  );
}
export function assetTools(s, t) {
  const hidden = `<input type="hidden" name="trolley" value="${e(t.id)}">`;
  return `${s.assetPhoto?.jpeg ? `<img alt="Asset" class="asset-photo" src="data:image/jpeg;base64,${e(s.assetPhoto.jpeg)}">` : ''}
 <button class="link" data-trail="${e(t.id)}">Full movement history</button>
 ${t.last_source ? `<p>Last receipt · From ${e(t.last_source)} · ${e(t.last_receiver)}</p>` : ''}
 ${t.inspection_result ? `<p>Load inspection · ${e(t.inspection_result)}</p>` : ''}
 ${t.product && !t.move && (canManagePlant(s.user) || s.user.role === 'Quality User') ? `<details><summary>Inspect load</summary>${form('inspections', hidden + `<input type="hidden" name="version" value="${t.version}">` + inputField('Product code', 'product') + inputField('Batch', 'batch') + selectField('Result', 'result', choices(['Pending', 'Passed', 'Failed'])), 'Record inspection')}</details>` : ''}
 ${t.active && !t.move && canManagePlant(s.user) ? `<details><summary>Service status · ${e(t.disposition || 'Operational')}</summary>${form('service-status', `<input type="hidden" name="id" value="${e(t.id)}"><input type="hidden" name="version" value="${t.version}">` + selectField('Change to', 'disposition', choices(t.disposition === 'Maintenance' ? ['Operational'] : ['Maintenance'])), 'Update status')}</details>` : ''}
 <details><summary>Verify product and batch</summary>${form('verify', hidden + selectField('Product', 'product', optionsFor(s.products)) + inputField('Batch', 'batch'), 'Verify load')}</details>
 ${canManagePlant(s.user) ? `<details><summary>Edit asset</summary>${form('edit-asset', hidden + `<input type="hidden" name="version" value="${t.version}">` + inputField('Type', 'type', 'text', `value="${e(t.type)}"`) + inputField('Capacity', 'capacity', 'number', `min="1" step="any" value="${t.capacity}"`) + `<label>Photo<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label>${t.active ? '<label class="check"><input type="checkbox" name="deactivate">Deactivate asset</label>' : '<p>Pass inspection to activate this asset.</p>'}`, 'Save changes')}</details>` : ''}`;
}

function locationDetails(s, place) {
  const here = [],
    inbound = [],
    outbound = [];
  for (const trolley of s.trolleys) {
    const move = trolley.move;
    if (move?.state === 'In Transit') {
      if (move.destination === place.id) inbound.push(trolley);
      if (move.source === place.id) outbound.push(trolley);
    } else if (trolley.location === place.id) here.push(trolley);
  }
  const list = (title, rows, direction) => `<section class="card mt">
    <h3>${title} · ${rows.length}</h3>
    ${
      pagedList(
        rows.map(
          (t) => `<article class="location-asset">
      <div>${asset(t.id)}<small>${e(t.type)} · ${e(t.kind)}</small></div>
      <div>${direction ? `${direction === 'source' ? 'From' : 'To'} ${locationLink(s, t.move[direction])}<small>Due ${formatTime(t.move.expected)}</small>` : e(t.stage)}</div>
      <div>${t.qty ? `${e(t.batch)} · ${e(t.qty)} / ${e(t.capacity)}` : 'Empty'}</div>
      ${labelButton('trolleys', t.id)}
    </article>`,
        ),
      ) || '<p class="hint">No assets</p>'
    }
    </section>`;
  return `<button class="link" data-page="locations">← All locations</button>
    <div class="heading mt"><h1>${e(place.name)}</h1>${labelButton('locations', place.id)}</div>
    <p class="subtitle">${e(place.id)} · ${e(place.external ? 'Outside plant' : place.area || 'Other')}${place.bays ? ' · ' + e(place.bays) + ' bays' : ''} · Minimum available ${e(place.minimum || 0)}</p>
    ${list('At this location', here)}
    <div class="grid">${list('Arriving', inbound, 'source')}${list('Departed', outbound, 'destination')}</div>`;
}

export function directory(s, page) {
  const locations = page === 'locations';
  const place = locations && s.locations.find((l) => l.id === s.filters?.location);
  if (place) return locationDetails(s, place);
  const { items, controls } = paginate(s, locations ? s.locations : s.products);
  return (
    pageTitle(
      locations ? 'Locations' : 'Products and materials',
      locations
        ? 'Select a location to see assets on site, arrivals and departures.'
        : 'Select a product to see its current loads.',
    ) +
    (locations
      ? `<div class="actions"><button class="btn" data-page="scan">Scan location</button>${canManagePlant(s.user) ? '<button class="btn primary" data-page="masters">Add location</button>' : ''}</div>`
      : '') +
    `<section class="card mt ${locations ? 'locations-table' : ''}">${dataTable(
      locations
        ? ['Location', 'Area', 'On site / bays', 'Available', 'Minimum', 'Label']
        : ['Product', 'Part number', 'Customer', 'Group', 'Pack size', 'On assets'],
      items.map((item) => {
        const rows = s.trolleys.filter((t) =>
          locations
            ? t.location === item.id && t.move?.state !== 'In Transit'
            : t.product === item.id,
        );
        const link = `<button class="link" data-directory="${page}" data-id="${e(item.id)}">${e(item.name)}</button><small>${e(item.id)}</small>`;
        return locations
          ? `<tr><td>${link}</td><td>${e(item.external ? 'Outside plant' : item.area || 'Other')}</td><td data-name="On site / bays">${rows.length} / ${item.bays || '—'}</td><td data-name="Available">${rows.filter((t) => t.stage === 'Available').length}</td><td data-name="Minimum">${item.minimum || 0}</td><td>${labelButton('locations', item.id)}</td></tr>`
          : `<tr><td>${link}</td><td>${e(item.part_number || item.id)}</td><td>${e(item.customer)}</td><td>${e(item.part_group || item.category)}</td><td>${item.packaging_qty || '—'}</td><td>${rows.reduce((sum, t) => sum + t.qty, 0)} ${e(item.unit)}</td></tr>`;
      }),
    )}${controls}${downloadButtons({ kind: page })}</section>`
  );
}
export function timingView(report) {
  const line = (rows, name) => {
    const total = rows.reduce((n, r) => n + r.completed, 0);
    return total
      ? `<span><b>${rows.reduce((n, r) => n + r.on_time, 0)} / ${total}</b> ${name} on time</span>`
      : '';
  };
  const counts =
    line(report?.performance || [], 'arrivals') + line(report?.returns || [], 'returns');
  return counts ? `<div class="row mt">${counts}</div>` : '';
}

import { assetTools, timingView, downloadButtons } from './insights.js';
import {
  escapeHtml as e,
  icon,
  canManagePlant,
  formatTime,
  pageTitle,
  form,
  inputField,
  selectField,
  optionsFor,
  dataTable,
  paginate,
  pagedList,
  labelButton,
  locationLink,
} from './ui.js';

const today = (ts) => ts && new Date(ts).toDateString() === new Date().toDateString();
const tones = {
  Available: 'green',
  'In Use': 'amber',
  'In Transit': 'blue',
  'Outside Plant': 'purple',
  Pending: 'amber',
  Hold: 'red',
  Maintenance: 'red',
  Verify: 'purple',
  Inactive: 'grey',
  Received: 'green',
  Rejected: 'red',
  Overdue: 'red',
  Closed: 'green',
};
export const badge = (value) => `<span class="badge ${tones[value] || 'blue'}">${e(value)}</span>`;
const go = (page, label, id = '') =>
  `<button class="link" data-page="${page}" data-asset="${e(id)}">${e(label)} ${icon('arrow')}</button>`;
const assetLink = (id) =>
  `<button class="link" data-page="scan" data-asset="${e(id)}">${e(id)}</button>`;
const openJob = (j) => !['Scheduled', 'Closed'].includes(j.stage);
const assetOptions = (s, assets = s.trolleys) =>
  '<option value="">Choose asset</option>' +
  assets
    .map((t) => `<option ${t.id === s.selected ? 'selected' : ''}>${e(t.id)}</option>`)
    .join('');
const location = (s, id) => s.locations.find((l) => l.id === id)?.name || id;
const route = (s, m) => e(location(s, m.source)) + ' → ' + e(location(s, m.destination));
export function prepareAssets(s) {
  const moves = new Map(
    (s.activeMovements || s.movements)
      .filter((m) => ['Pending', 'In Transit'].includes(m.state))
      .map((m) => [m.trolley, m]),
  );
  const jobs = new Map((s.jobs || []).filter(openJob).map((j) => [j.trolley, j]));
  const holds = new Set((s.holds || []).map((h) => h.trolley));
  return s.trolleys.map((t) => {
    const job = jobs.get(t.id),
      move = moves.get(t.id);
    const stage = job
      ? job.stage === 'Verify'
        ? 'Verify'
        : 'Maintenance'
      : holds.has(t.id)
        ? 'Hold'
        : t.active === 0
          ? 'Inactive'
          : move?.state || t.status;
    return { ...t, stage, move, job, area: location(s, t.location) };
  });
}
export function matches(s, t, q) {
  return [
    t.id,
    t.kind,
    t.type,
    t.area,
    t.stage,
    t.batch,
    t.product,
    s.products.find((p) => p.id === t.product)?.name,
  ]
    .join(' ')
    .toLowerCase()
    .includes(q.trim().toLowerCase());
}
function metrics(items) {
  return `<div class="cards">${items.map(([name, count, symbol, color, page]) => `<button class="card metric ${color}" data-page="${page}"><span>${name}</span><strong>${count}</strong><i>${icon(symbol)}</i></button>`).join('')}</div>`;
}
const fleetStatuses = [
  ['Available', 'Available', 'green'],
  ['In Use', 'In use', 'amber'],
  ['In Transit', 'In transit', 'blue'],
  ['Pending', 'Pending', 'pending-tone'],
  ['Outside Plant', 'Outside plant', 'outside-tone'],
  ['Hold', 'Hold', 'red'],
  ['Maintenance', 'Maintenance', 'purple'],
  ['Verify', 'User acceptance', 'verify-tone'],
  ['Inactive', 'Inactive', 'grey'],
];

export function dashboard(s) {
  const assets = s.trolleys;
  const count = (name) => assets.filter((t) => t.stage === name).length;
  const active = assets.filter((t) => t.active !== 0);
  const checked = active.filter((t) => today(t.checked)).length;
  const due = new Map(
    (s.deadlines || []).filter((d) => d.due < Date.now()).map((d) => [d.trolley, d]),
  );
  const late = assets.filter((t) => due.has(t.id) || t.move?.expected < Date.now());
  const groups = fleetStatuses.map(([stage, label, color]) => [label, count(stage), color]);
  const unclassified = assets.length - groups.reduce((sum, group) => sum + group[1], 0);
  if (unclassified) groups.push(['Other', unclassified, 'grey']);
  let offset = 0;
  const point = (n) => {
    const angle = (2 * Math.PI * n) / assets.length;
    return `${60 + 50 * Math.cos(angle)} ${60 + 50 * Math.sin(angle)}`;
  };
  const ring = groups
    .map(([, n, color], i) => {
      if (!n) return '';
      const attrs = `class="${color}" data-slice="${i}" stroke="currentColor"`;
      if (n === assets.length) return `<circle ${attrs} cx="60" cy="60" r="50"/>`;
      const start = point(offset);
      offset += n;
      return `<path ${attrs} d="M${start} A50 50 0 ${n > assets.length / 2 ? 1 : 0} 1 ${point(offset)}"/>`;
    })
    .join('');
  const areas = s.locations.map((l) => ({
    ...l,
    available: assets.filter((t) => t.location === l.id && t.stage === 'Available').length,
  }));
  const alerts = [
    ...(s.incidents || [])
      .filter((i) => i.stage !== 'Resolved')
      .map((i) => [i.priority, i.trolley, e(i.issue), 'alerts']),
    ...(s.limits?.transit_limit && count('In Transit') >= s.limits.transit_limit
      ? [['Limit', 'In transit', 'Confirm arrivals', 'inbound']]
      : []),
    ...areas
      .filter((l) => l.available < l.minimum)
      .map((l) => ['Low stock', l.name, l.available + ' of ' + l.minimum + ' available', 'fleet']),
    ...late.map((t) => [
      'Overdue',
      t.id,
      t.move ? route(s, t.move) : e(due.get(t.id)?.reason),
      'overdue',
    ]),
    ...assets
      .filter((t) => t.stage === 'Pending' && !late.includes(t))
      .map((t) => ['Pending', t.id, route(s, t.move), 'approvals']),
    ...assets
      .filter((t) => t.inspection === 'Re-tag' && !t.job)
      .map((t) => ['Re-tag', t.id, e(t.area), 'checks']),
    ...assets
      .filter(
        (t) => t.job || t.stage === 'Hold' || (t.stage === 'Inactive' && canManagePlant(s.user)),
      )
      .map((t) => [
        t.stage,
        t.id,
        e(t.job?.issue || t.area),
        t.job
          ? t.job.kind === 'PM'
            ? 'maintenance'
            : 'jobs'
          : t.stage === 'Hold'
            ? 'inbound'
            : 'checks',
      ]),
    ...(s.jobs || [])
      .filter((j) => j.stage === 'Scheduled' && j.due < Date.now())
      .map((j) => ['Overdue', j.trolley, 'Preventive maintenance', 'maintenance']),
  ];
  const page = paginate(s, alerts);
  return `<div class="heading"><div>${pageTitle('Plant overview', new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}</div>
    <button class="btn primary" data-page="scan">${icon('movement')} Scan asset</button></div>
    ${metrics([
      ['Total assets', assets.length, 'trolley', 'blue', 'fleet'],
      ['Available', count('Available'), 'check', 'green', 'kanban'],
      ['In transit', count('In Transit'), 'transit', 'blue', 'inbound'],
      ['Overdue', late.length, 'clock', 'red', 'overdue'],
      ['Maintenance', count('Maintenance'), 'policies', 'purple', 'maintenance'],
    ])}
    ${!assets.length && canManagePlant(s.user) ? `<div class="callout">${s.locations.length ? go('register', 'Register your first trolley or bin') : go('masters', 'Add a location to get started')}</div>` : ''}
    <div class="grid overview">
      <section class="card"><h3>Fleet status</h3><div class="distribution" role="group" aria-label="Fleet status">
        <div class="ring"><svg viewBox="0 0 120 120" fill="none" stroke-width="15" aria-hidden="true"><circle cx="60" cy="60" r="50" stroke="#eef2f7"/>${ring}</svg><div role="status" aria-atomic="true"><strong>${assets.length}</strong><span>Assets</span></div></div>
        <div class="legend">${groups.map(([label, n, c], i) => `<button type="button" data-slice="${i}" aria-pressed="false"><i class="${c}"></i><span>${label}</span><b>${n}</b></button>`).join('')}</div></div>
        <div class="row"><b>Daily checks</b><span>${checked} of ${active.length}</span></div><progress value="${checked}" max="${active.length || 1}"></progress>${go('checks', 'Open checklist')}
      </section>
      <section class="card"><div class="row"><h3>Action centre</h3>${badge(alerts.length + ' open')}</div><div class="alert-list">${
        page.items
          .map(
            ([stage, id, summary, page]) =>
              `<button class="alert" data-page="${page}" data-asset="${['Limit', 'Low stock'].includes(stage) ? '' : e(id)}">${badge(stage)}<span><b>${e(id)}</b><small>${summary}</small></span>${icon('arrow')}</button>`,
          )
          .join('') || `<div class="empty green">${icon('check')}<p>No outstanding alerts</p></div>`
      }</div>${page.controls}</section>
      <section class="card"><div class="row"><h3>Availability by location</h3>${go('kanban', 'View board')}</div>
        <div class="area-list">${
          pagedList(
            areas.map((l) => {
              const n = l.available;
              return `<div class="area">${locationLink(s, l.id)}<progress max="${l.minimum || Math.max(1, ...areas.map((a) => a.available))}" value="${n}"></progress><b>${n}${l.minimum ? '/' + l.minimum : ''}</b></div>`;
            }),
          ) || '<div class="empty">No locations yet</div>'
        }</div></section>
      <section class="card"><div class="row"><h3>Recent movements</h3>${go('history', 'View all')}</div>${timingView(s.timings)}
        ${
          s.movements
            .slice(0, 5)
            .map(
              (m) =>
                `<div class="row item"><div>${assetLink(m.trolley)}<small>${route(s, m)}</small></div>${badge(m.judgement || m.state)}</div>`,
            )
            .join('') || '<div class="empty">No movements yet</div>'
        }</section>
    </div>${performanceView(s.performance || [])}`;
}
function performanceView(days) {
  const cols = Array.from({ length: 7 }, (_, i) => {
    const day = new Date(Date.now() - (6 - i) * 86400000).toISOString().slice(0, 10);
    return days.find((r) => r.day === day) || { day, requested: 0, received: 0, rejected: 0 };
  });
  const peak = Math.max(1, ...cols.map((d) => d.requested));
  return `<section class="card mt"><div class="row"><h3>Movement performance</h3>${go('reports', 'View reports')}</div><p class="hint">Last 7 days by request date (UTC)</p>
    <div class="bar-chart" role="group" aria-label="Daily movement counts">${cols
      .map((d) => {
        const description = `${d.day} UTC · ${d.requested} requested · ${d.received} received · ${d.rejected} rejected`;
        return `<button type="button" data-day="${d.day}" aria-pressed="false" aria-label="${e(description)}"><b>${d.requested}</b><svg viewBox="0 0 60 82" aria-hidden="true">${['requested', 'received', 'rejected'].map((key, i) => `<rect rx="2" x="${i * 18 + 4}" y="${81 - (80 * d[key]) / peak}" height="${(80 * d[key]) / peak}" width="15" fill="${['#236cc5', '#10835e', '#c44135'][i]}"/>`).join('')}</svg>${e(d.day.slice(5))}</button>`;
      })
      .join('')}</div>
    <div class="actions" role="status" aria-atomic="true"><b class="blue">Requested</b><b class="green">Received</b><b class="red">Rejected</b></div></section>`;
}

export function board(s, assets) {
  const visibleCards = 4;
  const dueTime = new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const ticket = (t) => {
    const move = t.move;
    const overdue = move && move.expected < Date.now();
    const load = t.qty ? e(t.batch) + ' · ' + e(t.qty) + ' / ' + e(t.capacity) : 'Empty';
    return `<button class="card ticket" data-page="scan" data-asset="${e(t.id)}">
      <b>${e(t.id)}</b>
      <small${move ? ' class="ticket-detail"' : ''}>${e(t.type)}</small>
      ${move ? `<small class="${overdue ? 'red' : 'blue ticket-compact'}">${overdue ? 'Overdue' : 'Due ' + e(dueTime.format(move.expected))}</small>` : ''}
      <span>${move ? `<span class="ticket-detail">${e(location(s, move.source))} </span>→ ${e(location(s, move.destination))}` : e(t.area)}</span>
      <small>${t.job ? e(t.job.issue) : load}</small>
      <small class="ticket-detail">${move ? 'Due ' + e(formatTime(move.expected)) : 'Home · ' + e(location(s, t.home))}</small>
      <small class="ticket-detail">Capacity · ${e(t.capacity)} ${e(t.unit)}</small>
    </button>`;
  };
  const limit = s.limits?.transit_limit;
  const inTransit = s.trolleys.filter((t) => t.stage === 'In Transit').length;
  return (
    (limit
      ? `<div class="callout limit">In transit · ${inTransit} / ${limit}${inTransit >= limit ? ' · Confirm arrivals before departing.' : ''}</div>`
      : '') +
    fleetStatuses
      .map(([stage, , color], index) => {
        const list = assets.filter((t) => t.stage === stage);
        if (!list.length && assets.length !== s.trolleys.length) return '';
        const title = stage === 'Verify' ? 'User acceptance' : stage;
        const cardsId = `lane-cards-${index}`;
        return `<details class="lane ${color}" aria-label="${title}" ${list.length ? 'open' : ''}>
          <summary class="row lane-title"><b>${title}</b><span>${list.length}</span></summary>
          ${
            list.length
              ? `<div class="lane-cards" id="${cardsId}">
            ${list.slice(0, visibleCards).map(ticket).join('')}
            ${list.length > visibleCards ? `<div class="ticket-detail">${list.slice(visibleCards).map(ticket).join('')}</div>` : ''}
          </div>
          <button class="lane-more" aria-expanded="false" aria-controls="${cardsId}">Show more</button>`
              : '<p class="hint">No assets</p>'
          }
        </details>`;
      })
      .join('')
  );
}

export function fleetFilters(s) {
  return `<div class="filters"><input type="search" id="search" placeholder="Search ID, product or batch" aria-label="Search fleet">
  <select id="area" aria-label="Location"><option value="">All locations</option>${optionsFor(s.locations)}</select>
  <select id="stage" aria-label="Asset status"><option value="">All statuses</option>${[...new Set(s.trolleys.map((t) => t.stage))].map((x) => `<option>${e(x)}</option>`).join('')}</select>
  <select id="group" aria-label="Plant area"><option value="">All areas</option>${[...new Set(s.locations.map((l) => l.area).filter(Boolean))].map((x) => `<option>${e(x)}</option>`).join('')}</select>
  <select id="type" aria-label="Asset type"><option value="">All types</option>${[...new Set(s.trolleys.map((t) => t.type))].map((type) => `<option>${e(type)}</option>`).join('')}</select></div>`;
}

export const camera = `<div class="actions"><button class="btn" id="start-camera">${icon('movement')} Scan with camera</button><button class="btn" id="stop-camera" hidden>Stop camera</button></div>
  <video id="scan-video" class="scan-video" autoplay muted playsinline hidden></video><p id="scan-status" class="hint" role="status"></p>`;

export function scanView(s) {
  const t = s.trolleys.find((a) => a.id === s.selected);
  return (
    pageTitle(
      'Scan QR / tag',
      'Scan a trolley, bin or location QR code. For a location, you can also enter LOC: followed by its ID.',
    ) +
    `<div class="grid"><section class="card">
  ${form('lookup', inputField('Asset ID, tag or location QR', 'code', 'text', `autocomplete="off" value="${e(s.selected)}"`), 'Look up')}${camera}</section>
  ${
    t
      ? `<section class="card"><div class="row"><h3>${e(t.id)}</h3>${badge(t.stage)}</div>
    <p>${e(t.kind)} · ${e(t.type)}</p>
    <p>${t.move?.state === 'In Transit' ? 'Last confirmed' : 'Current location'} · ${locationLink(s, t.location)} (${e(t.location)})</p>
    ${t.move ? `<p>${route(s, t.move)} · Due ${formatTime(t.move.expected)}</p>` : ''}
    <p>Load · ${t.qty} / ${t.capacity} ${e(t.unit)} · ${e(t.product || 'Empty')} ${e(t.batch)}</p>
    <p>Home · ${e(location(s, t.home))}${t.max_kg ? ' · Max ' + t.max_kg + ' kg' : ''}${t.pm_days ? ' · PM every ' + t.pm_days + ' days' : ''}</p>
    <p>Last check · ${t.checked ? e(t.inspection) + ' · ' + formatTime(t.checked) : 'Not checked'}</p>
    <div class="actions">${t.job ? go(t.job.kind === 'PM' ? 'maintenance' : 'jobs', 'Review job', t.id) : t.stage === 'Pending' ? go('approvals', 'Review approval', t.id) : t.move || t.stage === 'Hold' ? go('inbound', 'Review receipt', t.id) : go('checks', 'Inspect asset', t.id) + (t.active ? go('movement', 'Record departure', t.id) + go('jobs', 'Report defect', t.id) : '')}</div>
    ${t.stage === 'In Use' ? `<button class="btn mt" id="unload" data-version="${t.version}">Confirm unload</button>` : ''}
    <p>${labelButton('trolleys', t.id)}</p>${assetTools(s, t)}</section>`
      : ''
  }</div>
    ${
      t
        ? `<section class="card mt"><h3>Last movements</h3>${dataTable(
            ['Time', 'Route', 'Requested by', 'Status'],
            (s.timeline || []).map(
              (m) =>
                `<tr><td>${formatTime(m.created)}</td><td>${route(s, m)}</td><td>${e(m.requester)}</td><td>${badge(m.judgement || m.state)}</td></tr>`,
            ),
          )}</section>`
        : ''
    }`
  );
}
const criteria = {
  label: ['Tag / QR label', 'Readable at 30 cm within 2 seconds'],
  body: ['Bin body', 'No cracks, holes or deformation'],
  wheels: ['Wheels & castors', 'Rolls straight for 3 m, play ≤ 2 mm'],
  brake: ['Brake / lock · Critical', 'Brake holds under load'],
  frame: ['Frame & handle · Critical', 'No cracks or sharp edges, bend ≤ 5 mm'],
  slots: ['Shelves & slots', 'All present, flat and labelled'],
  clean: ['Cleanliness & load', 'No debris or oil, load matches record'],
};
const photoField =
  '<label>Photo (optional)<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label>';
export function checklist(t) {
  if (!t) return '';
  const items =
    t.kind === 'Bin'
      ? ['label', 'body', 'clean']
      : ['label', 'wheels', 'brake', 'frame', 'slots', 'clean'];
  return `<p>${e(t.area)} · ${t.active ? 'Daily check' : 'Commissioning'}</p>${items
    .map(
      (
        item,
      ) => `<fieldset class="row"><div><b>${criteria[item][0]}</b><small>${criteria[item][1]}</small></div>
  ${['OK', 'NG'].map((v) => `<label><input type="radio" name="${item}" value="${v}" required><span>${v}</span></label>`).join('')}</fieldset>`,
    )
    .join('')}
  <label>Defect details (required for NG)<input name="note" maxlength="500"></label>${photoField}`;
}
const action = (a) => `<input type="hidden" name="action" value="${a}">`;
export function checks(s) {
  const eligible = s.trolleys.filter(
    (t) => !t.job && !t.move && t.stage !== 'Hold' && (t.active || canManagePlant(s.user)),
  );
  return (
    pageTitle('Daily health check', 'Check each item before use. Report any defect as NG.') +
    `<div class="grid"><section class="card">
  ${form('inspect', action('inspect') + selectField('Trolley / bin', 'trolley', assetOptions(s, eligible)) + `<div id="criteria">${checklist(eligible.find((t) => t.id === s.selected))}</div>`, 'Save inspection')}</section>
  <section class="card"><h3>Inspection status</h3>${dataTable(
    ['Asset', 'Location', 'Today'],
    s.trolleys.map(
      (t) =>
        `<tr><td>${assetLink(t.id)}</td><td>${e(t.area)}</td><td>${today(t.checked) ? badge(t.inspection) : '—'}</td></tr>`,
    ),
  )}</section></div>`
  );
}
function jobActions(s, j) {
  const manager = canManagePlant(s.user);
  const button = (action, label) =>
    `<button class="btn" data-job="${j.id}" data-asset="${e(j.trolley)}" data-step="${action}">${label}</button>`;
  if (['Reported', 'Scheduled'].includes(j.stage))
    return manager ? button('start', 'Start work') : '';
  if (j.stage === 'In repair' && j.technician === s.user.id)
    return button('finish', 'Submit repair');
  if (
    j.stage === 'Verify' &&
    j.technician !== s.user.id &&
    (j.kind === 'PM'
      ? manager || s.user.role === 'Quality User'
      : j.reporter === s.user.id || (manager && Date.now() - j.repaired >= 7200000))
  )
    return button('accept', 'Accept') + button('reopen', 'Reopen');
  return '';
}
export function maintenance(s, repair) {
  const jobs = (s.jobs || []).filter((j) => !repair || j.kind === 'Repair');
  const eligible = s.trolleys.filter(
    (t) => !t.job && !t.move && t.stage !== 'Hold' && (repair || !t.pm_days),
  );
  return (
    pageTitle(
      repair ? 'NG feedback' : 'Maintenance',
      repair
        ? 'Report a fault, review the repair and accept or reopen it.'
        : 'Preventive maintenance and repairs. Work in progress blocks departures.',
    ) +
    `<div class="grid"><section class="card"><h3>${repair ? 'Report a defect' : 'Schedule maintenance'}</h3>
  ${!repair && !canManagePlant(s.user) ? go('jobs', 'Report a defect') : form('job', action(repair ? 'fault' : 'schedule') + selectField('Asset', 'trolley', assetOptions(s, eligible)) + (repair ? inputField('What went wrong?', 'note', 'text', 'maxlength="500"') + photoField : inputField('Repeat every (days)', 'days', 'number', 'min="1" max="3650"')), repair ? 'Report defect' : 'Schedule PM')}</section>
  <section class="card"><h3>Work queue</h3>${[
    'Scheduled',
    'Reported',
    'In repair',
    'Verify',
    'Closed',
  ]
    .filter((stage) => !repair || stage !== 'Scheduled')
    .map(
      (stage) =>
        `<div class="row item">${stage === 'Closed' ? 'Closed in the last 24 hours' : stage === 'Verify' ? 'Awaiting acceptance' : stage}<b>${jobs.filter((j) => j.stage === stage).length}</b></div>`,
    )
    .join('')}</section></div>
  <dialog id="work-dialog"><div class="row"><h3 id="work-title"></h3><button class="btn" id="close-work">Cancel</button></div>
  ${form('work', '<input type="hidden" name="job"><input type="hidden" name="action"><input type="hidden" name="trolley">' + inputField('Details', 'note', 'text', 'maxlength="500"') + photoField, 'Save')}</dialog>
  <section class="card mt"><h3>Tickets</h3>${dataTable(
    ['Asset', 'Issue / repair', 'Due', 'Technician', 'Stage', 'Actions'],
    jobs
      .sort((a, b) => Number(b.trolley === s.selected) - Number(a.trolley === s.selected))
      .map(
        (j) =>
          `<tr><td>${assetLink(j.trolley)}<small>${j.kind} #${j.id}</small></td><td>${e(j.issue)}<small>${e(j.reported_by)}</small>${e(j.work)}<div class="actions">${['before', 'after'].map((phase) => (j[phase + '_photo'] ? `<a href="/api/job-photos/${j[phase + '_photo']}" target="_blank" rel="noopener">${phase} photo</a>` : '')).join('')}</div>${j.reopens ? '<small>Reopened ' + j.reopens + ' times</small>' : ''}</td><td>${formatTime(j.due)} ${j.due < Date.now() && !j.closed ? badge('Overdue') : ''}</td><td>${e(j.assigned_to || '—')}</td><td>${badge(j.stage)}</td><td><div class="actions">${jobActions(s, j)}</div></td></tr>`,
      ),
  )}</section>`
  );
}

export function pmReport(s) {
  if (!s.pm) return '';
  const { month, rows } = s.pm;
  return `<section class="card mt pm"><div class="row"><h3>Preventive maintenance · ${e(month)}</h3><button class="btn" id="print">Print / PDF</button></div>

  ${downloadButtons({ kind: 'pm', month })}
  ${form('pm', inputField('Due month (UTC)', 'month', 'month', `value="${e(month)}"`), 'View report')}
  ${dataTable(
    ['Asset type', 'Planned', 'Done', 'Overdue', 'On time'],
    rows.map(
      (r) =>
        `<tr><td>${e(r.kind)} · ${e(r.type)}</td><td>${r.planned}</td><td>${r.done}</td><td>${r.overdue}</td><td>${Math.round((100 * r.on_time) / r.planned)}%</td></tr>`,
    ),
  )}</section>`;
}
export function inbound(s) {
  const station = s.filters?.station;
  const holds = station ? [] : s.holds || [];
  const arrivals = [
    ...holds,
    ...(s.activeMovements || s.movements).filter((m) => m.state === 'In Transit'),
  ].filter(
    (m) =>
      !station ||
      (m.id === s.filters.receiptId && m.trolley === s.selected && m.destination === station),
  );
  const { items, controls } = paginate(
    s,
    arrivals.sort((a, b) => Number(b.trolley === s.selected) - Number(a.trolley === s.selected)),
  );
  return `<div class="grid">${
    items
      .map((m) => {
        const held = m.judgement === 'Hold';
        const options = held
          ? ['Accept', 'Reject']
          : ['Accept', 'Deviation', 'Hold', 'Reject', 'Asset fault'];
        const spares = s.trolleys.filter(
          (t) =>
            t.stage === 'Available' &&
            t.location === m.destination &&
            t.capacity >= m.qty &&
            t.type === s.trolleys.find((a) => a.id === m.trolley)?.type,
        );
        return `<section class="card"><div class="row"><h3>${e(m.trolley)}</h3>${badge(held ? 'Hold' : m.expected < Date.now() ? 'Overdue' : m.state)}</div>
    <small>Movement #${e(m.id)} · Requested by ${e(m.requester)}</small><p>${route(s, m)} · ${formatTime(m.expected)}</p><p>${e(m.product || 'Empty')} · ${e(m.batch)} · Qty ${m.qty}</p>
    ${held ? `<p>${e(m.receipt_note)}</p>` : '<small>Check the destination, asset condition, part, batch, quantity and quality.</small>'}
    ${
      held && !['Admin', 'Quality User'].includes(s.user.role)
        ? 'Waiting for quality review'
        : form(
            'receipt-' + m.id,
            action(held ? 'resolve' : 'receive') +
              (station
                ? `<input type="hidden" name="station" value="${e(station)}"><input type="hidden" name="scannedTrolley" value="${e(m.trolley)}">`
                : '') +
              (held
                ? `<p>Counted: ${m.counted}</p>`
                : inputField(
                    'Counted quantity (±' + s.limits.tolerance + '%)',
                    'counted',
                    'number',
                    `min="0" step="any" value="${m.qty}"`,
                  )) +
              selectField(
                'Judgement',
                'judgement',
                options
                  .map(
                    (v) =>
                      `<option value="${v}">${v === 'Deviation' ? 'Accept with deviation' : v}</option>`,
                  )
                  .join(''),
              ) +
              `<label hidden>Issue<select name="issue"><option value="">Choose issue</option><option>RJ-Q01 · Short quantity</option><option>RJ-Q02 · Excess quantity</option><option>RJ-P01 · Wrong part</option><option>RJ-B02 · Dirty bin</option><option>RJ-T01 · Wheel damaged</option><option>RJ-R01 · Wrong destination</option><option>Other</option></select></label><label hidden>Remarks<input name="note" maxlength="500"></label><label hidden>Expected return<input name="expected" type="datetime-local"></label>
    ${m.qty ? `<label hidden>Transfer load to spare<select name="spare">${assetOptions(s, spares)}</select></label>` : ''}`,
            held ? 'Confirm decision' : 'Confirm arrival',
          )
    }</section>`;
      })
      .join('') || '<div class="card empty">No arrivals waiting</div>'
  }</div>${controls}`;
}

import {
  escapeHtml as escape,
  formatTime,
  canManagePlant,
  inputField,
  selectField,
  form,
  dataTable,
  pageTitle,
} from './ui.js';

export const plantAreas = ['Production', 'Store', 'Assembly', 'Quality', 'FG Storage', 'Other'];
export const locationName = (state, id) =>
  state.locations.find((location) => location.id === id)?.name || id || '—';
export const productName = (state, id) =>
  state.products.find((product) => product.id === id)?.name || (id ? id : 'Empty');
export const openMovements = (state) =>
  (state.activeMovements || state.movements).filter((movement) =>
    ['Pending', 'In Transit'].includes(movement.state),
  );

export function optionList(values, selected = '') {
  return values
    .map((value) => `<option ${value === selected ? 'selected' : ''}>${escape(value)}</option>`)
    .join('');
}

export function movementTypeOptions(selected) {
  return (
    '<option value="">All movements</option>' +
    optionList(['Outbound', 'Inbound', ...plantAreas], selected)
  );
}

function metrics(cards) {
  return `<div class="cards">${cards
    .map(([label, count, detail, target]) => {
      const inside = `<span>${label}</span><strong>${count}</strong>${
        detail ? `<small>${detail}</small>` : ''
      }`;
      return target
        ? `<button class="card metric metric-link" data-page="${target}">${inside}</button>`
        : `<div class="card metric">${inside}</div>`;
    })
    .join('')}</div>`;
}

const trolleyStatus = (trolley) => (trolley.active === 0 ? 'Inactive' : trolley.status);

function fleetCounts(state) {
  const active = state.trolleys.filter((trolley) => trolley.active !== 0);
  const transit = openMovements(state).filter((movement) => movement.state === 'In Transit');
  const atArea = (area, loaded = false) =>
    active.filter(
      (trolley) =>
        trolley.status !== 'In Transit' &&
        (!loaded || trolley.qty > 0) &&
        state.locations.some(
          (location) =>
            location.id === trolley.location && !location.external && location.area === area,
        ),
    ).length;
  const count = (status) => active.filter((trolley) => trolley.status === status).length;
  return {
    total: state.trolleys.length,
    active: active.length,
    inactive: state.trolleys.length - active.length,
    available: count('Available'),
    inUse: count('In Use'),
    maintenance: count('Maintenance'),
    inPlant: active.filter(
      (trolley) =>
        trolley.status !== 'In Transit' &&
        state.locations.some((location) => location.id === trolley.location && !location.external),
    ).length,
    transit: transit.length,
    outbound: transit.filter((move) =>
      state.locations.some((location) => location.id === move.destination && location.external),
    ).length,
    noMovement: active.filter((trolley) => !trolley.last_requested_at).length,
    atArea,
  };
}

function masterMetrics(state) {
  const fleet = fleetCounts(state);
  const percent = (value) =>
    `${fleet.total ? Math.round((value / fleet.total) * 100) : 0}% of registered assets`;
  return metrics([
    ['Total trolleys / bins', fleet.total],
    ['In use', fleet.inUse, percent(fleet.inUse)],
    ['Under maintenance', fleet.maintenance],
    ['Inactive', fleet.inactive, percent(fleet.inactive)],
  ]);
}

function fleetMetrics(state) {
  const fleet = fleetCounts(state);
  return metrics([
    ['Total trolleys / bins', fleet.total, 'Registered assets'],
    ['In plant', fleet.inPlant, 'At a confirmed plant location'],
    ['In transit', fleet.transit, `${fleet.outbound} outbound`],
    ['Maintenance', fleet.maintenance],
    ['No movement', fleet.noMovement, 'Active assets with no departure'],
  ]);
}

function overdueMovements(state, now = Date.now()) {
  const deadlines = [
    ...openMovements(state)
      .filter((movement) => movement.state === 'In Transit')
      .map((movement) => ({
        ...movement,
        deadlineType: 'Arrival',
      })),
    ...(state.openReturns || []).map((cycle) => ({
      trolley: cycle.trolley,
      requester: cycle.requester,
      destination: cycle.customer_location,
      expected: cycle.return_due,
      deadlineType: 'Return to plant',
    })),
  ].sort((a, b) => a.expected - b.expected);
  return {
    overdue: deadlines.filter((movement) => movement.expected < now),
    dueSoon: deadlines.filter(
      (movement) => movement.expected >= now && movement.expected <= now + 30 * 60000,
    ),
  };
}

const fleetColors = ['#157c6a', '#1260aa', '#765ab3', '#bd3d45', '#ad7215', '#687c93'];

function fleetPie(groups) {
  const total = groups.reduce((sum, [, count]) => sum + count, 0);
  if (!total) return '<p class="empty">No active trolley or bin records.</p>';
  let offset = 0;
  const rings = groups
    .map(([, count], index) => {
      const length = (count / total) * 100;
      const ring = count
        ? `<circle cx="64" cy="64" r="49" pathLength="100" fill="none" stroke="${fleetColors[index]}"
        stroke-width="22" stroke-dasharray="${length} 100" stroke-dashoffset="${-offset}" transform="rotate(-90 64 64)"/>`
        : '';
      offset += length;
      return ring;
    })
    .join('');
  return `<div class="fleet-distribution">
    <div class="donut"><svg viewBox="0 0 128 128" aria-hidden="true">${rings}</svg><strong>${total}</strong></div>
    <ul class="chart-legend">${groups
      .map(
        ([label, count], index) =>
          `<li><svg viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="5" fill="${fleetColors[index]}"/></svg>
      <span>${label}</span><b>${count}</b></li>`,
      )
      .join('')}</ul>
  </div>`;
}

function movementPerformance(days, outcome) {
  if (!days?.length) return `<p class="empty">No ${outcome} in this selection.</p>`;
  const maximum = Math.max(...days.map((day) => day.completed), 1);
  return `<ul class="performance-bars" aria-label="Daily on-time and total ${outcome}">
    ${days
      .map(
        (day) => `<li><time datetime="${escape(day.day)}">${escape(day.day)}</time>
      <svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true">
        <rect width="${(day.completed / maximum) * 100}" height="10" fill="#d4e0ec"/>
        <rect width="${(day.on_time / maximum) * 100}" height="10" fill="#157c6a"/>
      </svg><span>${day.on_time} / ${day.completed}</span></li>`,
      )
      .join('')}
  </ul>`;
}

export function dashboardView(state) {
  const fleet = fleetCounts(state);
  const now = Date.now();
  const { overdue } = overdueMovements(state, now);
  const fg = fleet.atArea('FG Storage', true);
  const activeStock = state.trolleys.filter(
    (trolley) =>
      trolley.active !== 0 &&
      trolley.status === 'In Use' &&
      state.locations.some(
        (location) => location.id === trolley.location && location.area === 'FG Storage',
      ),
  ).length;
  const open = openMovements(state);
  const overdueAssets = new Set(overdue.map((movement) => movement.trolley));
  const overdueInTransit = open.filter(
    (movement) => movement.state === 'In Transit' && overdueAssets.has(movement.trolley),
  ).length;
  const overdueOutside = state.trolleys.filter(
    (trolley) => trolley.status === 'Outside Plant' && overdueAssets.has(trolley.id),
  ).length;
  const groups = [
    ['Available', fleet.available],
    ['In transit', fleet.transit - overdueInTransit],
    ['Finished goods (loaded)', activeStock],
    ['Overdue', overdueInTransit + overdueOutside],
    ['Maintenance', fleet.maintenance],
    [
      'Other active',
      fleet.active -
        fleet.available -
        fleet.transit -
        activeStock -
        fleet.maintenance -
        overdueOutside,
    ],
  ];
  const attention = [
    ...overdue.map((movement) => [
      movement.trolley,
      movement.deadlineType === 'Arrival' ? 'Overdue arrival' : 'Overdue return',
      formatTime(movement.expected),
    ]),
    ...open
      .filter((movement) => movement.state === 'Pending')
      .map((movement) => [movement.trolley, 'Awaiting approval', movement.requester || '—']),
    ...state.trolleys
      .filter((trolley) => trolley.active !== 0 && trolley.inspection_result === 'Failed')
      .map((trolley) => [trolley.id, 'Inspection failed', trolley.batch]),
  ];
  const filter = state.dashboardFilter || {};
  const report = state.dashboardReport;
  return `${pageTitle('Plant overview', 'Live trolley and bin status, movement performance and operational alerts.')}
    ${metrics([
      ['Total trolleys / bins', fleet.total, 'Registered assets', 'fleet'],
      ['Available', fleet.available, 'Empty and ready to allocate'],
      ['In use', fleet.inUse, 'Loaded at a plant location'],
      ['In transit', fleet.transit, 'Awaiting physical receipt'],
      ['Overdue', overdueAssets.size, 'Past the expected arrival or return', 'overdue'],
      ['Maintenance', fleet.maintenance, 'Out of service or under preventive maintenance'],
      ['At production', fleet.atArea('Production')],
      ['FG storage', fg, 'Loaded assets'],
      ['At assembly', fleet.atArea('Assembly')],
      ['At quality', fleet.atArea('Quality')],
    ])}
    ${!state.locations.length ? '<div class="callout">Start in Plant setup to register locations, parts, trolleys and bins.</div>' : ''}
    <div class="grid">
      <section class="card">
        <h3>Trolley availability</h3>
        <p class="hint">Current distribution of active trolleys and bins</p>
        ${fleetPie(groups)}
      </section>
      <section class="card">
        <h3>Movement performance</h3>
        ${form(
          'dashboard-filter',
          `<label>Date (local time)<input name="date" type="date" value="${escape(filter.date)}"></label>` +
            selectField(
              'Movement type',
              'movementType',
              movementTypeOptions(filter.movementType),
            ).replace(' required>', '>'),
          'Apply filters',
        )}
        <p class="hint">${filter.date ? 'Selected local date' : 'Last 30 days'} · Day (UTC) · On time / total</p>
        <h4>Returns to plant with a deadline</h4>
        ${movementPerformance(report?.returns, 'scheduled returns')}
        <h4>Confirmed arrivals</h4>
        ${movementPerformance(report?.performance, 'confirmed arrivals')}
      </section>
    </div>
    <section class="card mt">
      <h3>Operational alerts</h3>
      ${
        attention.length
          ? dataTable(
              ['Trolley / bin', 'Alert', 'Details'],
              attention.map(
                ([id, alert, detail]) =>
                  `<tr><td>${escape(id)}</td><td>${alert}</td><td>${escape(detail)}</td></tr>`,
              ),
            )
          : '<p class="empty">No overdue movements, pending approvals or failed inspections.</p>'
      }
    </section>`;
}

export function overdueView(state) {
  const now = Date.now();
  const { overdue, dueSoon } = overdueMovements(state, now);
  const section = (title, movements, empty, late) => `<section class="card">
    <h3>${title}</h3>
    ${
      movements.length
        ? dataTable(
            [
              'Trolley / bin',
              'Deadline',
              'Location',
              'Requested by',
              'Expected',
              late ? 'Delay' : 'Due in',
            ],
            movements.map(
              (movement) => `<tr><td>${escape(movement.trolley)}</td>
        <td>${escape(movement.deadlineType)}</td><td>${escape(locationName(state, movement.destination))}</td><td>${escape(movement.requester)}</td>
        <td>${formatTime(movement.expected)}</td>
        <td><span class="badge${late ? ' late' : ''}">${Math.ceil(Math.abs(now - movement.expected) / 60000)} min</span></td></tr>`,
            ),
          )
        : `<p class="empty">${empty}</p>`
    }
  </section>`;
  return `${pageTitle('Overdue trolleys / bins', 'Follow up on arrivals and returns approaching or past their expected time.')}
    <div class="grid">
      ${section('Overdue now', overdue, 'Nothing overdue.', true)}
      ${section('Due in the next 30 minutes', dueSoon, 'Nothing due in the next half hour.', false)}
    </div>`;
}

export function trolleyDetails(state, trolley) {
  const part = state.products.find((product) => product.id === trolley.product);
  const label = `/api/trolleys/${encodeURIComponent(trolley.id)}/label`;
  return `<section class="card detail-panel">
    <div class="card-heading"><h3>${escape(trolley.id)} details</h3>
      <button class="btn" type="button" data-close-detail>Close details</button></div>
    <div class="trolley-detail">
      <img src="${trolley.has_photo ? `/api/trolleys/${encodeURIComponent(trolley.id)}/photo` : label}"
        alt="${trolley.has_photo ? 'Trolley or bin photo' : 'Trolley or bin QR label'}" width="128" height="128">
      <dl class="asset-data">
        <dt>Type</dt><dd>${escape(trolley.type)}</dd>
        <dt>Status</dt><dd>${escape(trolleyStatus(trolley))}</dd>
        <dt>Current location</dt><dd>${escape(locationName(state, trolley.location))}</dd>
        <dt>Part / material</dt><dd>${escape(part ? `${part.part_number || part.id} · ${part.name}` : productName(state, trolley.product))}</dd>
        <dt>Batch</dt><dd>${escape(trolley.batch || '—')}</dd>
        ${
          part
            ? `<dt>Customer</dt><dd>${escape(part.customer || '—')}</dd>
        <dt>Packaging quantity</dt><dd>${part.packaging_qty == null ? '—' : escape(`${part.packaging_qty} ${part.unit}`)}</dd>
        <dt>Part group</dt><dd>${escape(part.part_group || '—')}</dd>`
            : ''
        }
        <dt>Load / capacity</dt><dd>${trolley.qty} / ${trolley.capacity} ${escape(trolley.unit || 'pcs')}</dd>
        <dt>Last route</dt><dd>${
          trolley.last_source
            ? `${escape(locationName(state, trolley.last_source))} → ${escape(locationName(state, trolley.last_destination))}`
            : 'No movement recorded'
        }</dd>
        <dt>Requested by</dt><dd>${escape(trolley.last_requester || '—')}</dd>
        <dt>Requested at</dt><dd>${trolley.last_requested_at ? formatTime(trolley.last_requested_at) : '—'}</dd>
        <dt>Received by</dt><dd>${escape(trolley.last_receiver || '—')}</dd>
        <dt>Received at</dt><dd>${trolley.last_received_at ? formatTime(trolley.last_received_at) : '—'}</dd>
      </dl>
    </div>
    <a href="${label}" target="_blank" rel="noopener">Open QR label</a>
    ${
      canManagePlant(state.user)
        ? `<div class="grid mt">
      ${form(
        'trolley-status',
        `<input type="hidden" name="id" value="${escape(trolley.id)}">` +
          selectField(
            'Operational status',
            'disposition',
            optionList(
              ['Operational', 'Maintenance', 'Inactive'],
              ['Maintenance', 'Inactive'].includes(trolleyStatus(trolley))
                ? trolleyStatus(trolley)
                : 'Operational',
            ),
          ),
        'Save status',
      )}
      ${form(
        'trolley-photo',
        `<input type="hidden" name="id" value="${escape(trolley.id)}">` +
          inputField(
            'Trolley / bin photo',
            'photo',
            'file',
            'accept="image/jpeg,image/png,image/webp"',
          ),
        'Save photo',
      )}
    </div>`
        : ''
    }
  </section>`;
}

function partColumns(part) {
  return `<td>${escape(part?.part_number || part?.id || '—')}</td>
    <td>${escape(part?.customer || '—')}</td>
    <td>${part?.packaging_qty == null ? '—' : escape(`${part.packaging_qty} ${part.unit}`)}</td>
    <td>${escape(part?.part_group || '—')}</td>`;
}

export function fleetTable(state, trolleys = state.trolleys, master = false) {
  const qrLink = (trolley) =>
    `<a href="/api/trolleys/${encodeURIComponent(trolley.id)}/label" target="_blank" rel="noopener">QR label</a>`;
  const detail = (trolley) =>
    `<button type="button" class="btn" data-trolley-detail="${escape(trolley.id)}">View details</button>`;
  const desktop = dataTable(
    [
      'ID',
      'Type',
      'Location',
      'Status',
      'Product / batch',
      'Load',
      ...(master ? ['Part number', 'Customer', 'Packaging quantity', 'Part group'] : []),
      'Last movement',
      'Actions',
    ],
    trolleys.map(
      (trolley) => `<tr>
      <td><b>${escape(trolley.id)}</b></td><td>${escape(trolley.type)}</td>
      <td>${escape(locationName(state, trolley.location))}</td>
      <td><span class="badge">${escape(trolleyStatus(trolley))}</span></td>
      <td>${escape(productName(state, trolley.product))}<div class="hint">${escape(trolley.batch)}</div></td>
      <td>${trolley.qty} / ${trolley.capacity} ${escape(trolley.unit || 'pcs')}</td>
      ${master ? partColumns(state.products.find((part) => part.id === trolley.product)) : ''}
      <td>${trolley.last_requested_at ? formatTime(trolley.last_received_at || trolley.last_requested_at) : '—'}
        <div class="hint">${escape(trolley.last_receiver || trolley.last_requester)}</div></td>
      <td><div class="actions">${detail(trolley)} ${qrLink(trolley)}</div></td>
    </tr>`,
    ),
  );
  const mobile = trolleys.length
    ? trolleys
        .map(
          (trolley) => `<article class="mobile-trolley">
    <div class="card-heading"><h3>${escape(trolley.id)}</h3><span class="badge">${escape(trolleyStatus(trolley))}</span></div>
    <dl><dt>Location</dt><dd>${escape(locationName(state, trolley.location))}</dd>
      <dt>Type</dt><dd>${escape(trolley.type)}</dd>
      <dt>Product</dt><dd>${escape(productName(state, trolley.product))}</dd>
      <dt>Batch</dt><dd>${escape(trolley.batch || '—')}</dd>
      <dt>Load</dt><dd>${trolley.qty} / ${trolley.capacity} ${escape(trolley.unit || 'pcs')}</dd></dl>
    <div class="actions">${detail(trolley)} ${qrLink(trolley)}</div>
  </article>`,
        )
        .join('')
    : '<p class="empty">No matching trolleys or bins.</p>';
  return `<div class="fleet-table">${desktop}</div><div class="trolley-cards">${mobile}</div>`;
}

export function fleetView(state, master = false) {
  const types = [...new Set(state.trolleys.map((trolley) => trolley.type))].sort();
  const groups = [...new Set(state.products.map((part) => part.part_group).filter(Boolean))].sort();
  const statuses = [...new Set(state.trolleys.map(trolleyStatus))].sort();
  return `${pageTitle(
    master ? 'Trolley master' : 'Trolley fleet',
    master
      ? 'Registered trolleys and bins, their capacities and service status.'
      : 'Live locations, loads and recent movements for trolleys and bins.',
  )}
    ${master ? masterMetrics(state) : fleetMetrics(state)}
    ${master && canManagePlant(state.user) ? '<button class="btn primary" data-page="masters">Register trolley / bin</button>' : ''}
    <div class="fleet-filters">
      <label>Search fleet<input id="search" type="search" placeholder="ID, trolley type, location, part or user"></label>
      <label>Status<select id="fleet-status" aria-label="Status"><option value="">All statuses</option>${optionList(statuses)}</select></label>
      <label>Location<select id="fleet-location" aria-label="Location"><option value="">All locations</option>${state.locations
        .map(
          (location) => `<option value="${escape(location.id)}">${escape(location.name)}</option>`,
        )
        .join('')}</select></label>
      <label>Type<select id="fleet-type" aria-label="Type"><option value="">All types</option>${optionList(types)}</select></label>
      <label>Part group<select id="fleet-group" aria-label="Part group"><option value="">All groups</option>${optionList(groups)}</select></label>
      <button class="btn" type="button" data-clear-fleet>Clear filters</button>
    </div>
    <div id="trolley-details" tabindex="-1">${
      state.selectedTrolley ? trolleyDetails(state, state.selectedTrolley) : ''
    }</div>
    <section class="card mt" id="fleet">${fleetTable(state, state.trolleys, master)}</section>`;
}

export function filterFleet(state, { search, status, location, type, group }) {
  const query = search.trim().toLowerCase();
  return state.trolleys.filter((trolley) => {
    const part = state.products.find((product) => product.id === trolley.product);
    return (
      (!status || trolleyStatus(trolley) === status) &&
      (!location || trolley.location === location) &&
      (!type || trolley.type === type) &&
      (!group || part?.part_group === group) &&
      [
        trolley.id,
        trolley.type,
        trolley.location,
        locationName(state, trolley.location),
        trolley.product,
        part?.name,
        part?.part_number,
        trolley.last_requester,
        trolley.last_receiver,
      ]
        .join(' ')
        .toLowerCase()
        .includes(query)
    );
  });
}

import { directory } from './insights.js';
import { masterImportView } from './master-import.js';
import { filters, reportsView, overdueView, alertsView, kinds, choices } from './insights.js';
import {
  badge,
  prepareAssets,
  dashboard,
  checks,
  maintenance,
  scanView,
  board,
  fleetFilters,
  inbound,
  camera,
  pmReport,
} from './operations.js';
import { policyView } from './policy-views.js';
import { readerView } from './reader-views.js';
import {
  icon,
  labelButton,
  locationLink,
  escapeHtml as escape,
  formatTime,
  canManagePlant,
  inputField,
  selectField,
  optionsFor,
  form,
  dataTable,
  paginate,
  pager,
  pageTitle,
} from './ui.js';

const locationName = (state, id) =>
  state.locations.find((location) => location.id === id)?.name || id;
const productName = (state, id) =>
  state.products.find((product) => product.id === id)?.name || 'Empty';
const openMovements = (state) =>
  (state.activeMovements || state.movements).filter((movement) =>
    ['Pending', 'In Transit'].includes(movement.state),
  );

const brand = `<div class="brand"><i>${icon('trolley')}</i><div>Trolley Management Software<small>Plant operations</small></div></div>`;
export function loginView() {
  return `<main class="login"><div class="illustration">${brand}<img src="/warehouse.svg" alt=""></div>
  <section><div class="login-form">${brand}<h1>Sign in</h1>
    <p class="subtitle">Enter your plant account details.</p>
    ${form(
      'login',
      `<label>Username<span class="field">${icon('users')}<input name="username" autocomplete="username" placeholder="Enter your username" required></span></label>
    <label for="password">Password</label><div class="field">${icon('lock')}<input type="password" name="password" id="password" autocomplete="current-password" placeholder="Enter your password" required>
    <button type="button" id="reveal" aria-label="Show password" aria-pressed="false">${icon('eye')}</button></div>`,
      'Sign in ' + icon('arrow'),
    )}
  </div></section></main>`;
}

export function fleetTable(state, trolleys = state.trolleys) {
  const position = (t) =>
    t.move?.state === 'In Transit'
      ? `${locationLink(state, t.move.source)} → ${locationLink(state, t.move.destination)}`
      : locationLink(state, t.location);
  const desktop = dataTable(
    ['ID', 'Type', 'Location', 'State', 'Product / batch', 'Load', 'Label'],
    trolleys.map(
      (trolley) => `<tr>
    <td><button class="link" data-page="scan" data-asset="${escape(trolley.id)}">${escape(trolley.id)}</button></td>
    <td>${escape(trolley.type)}</td>
    <td>${position(trolley)}</td>
    <td>${badge(trolley.stage || trolley.status)}</td>
    <td>${escape(productName(state, trolley.product))}<div class="hint">${escape(trolley.batch)}</div></td>
    <td>${trolley.qty} / ${trolley.capacity} ${escape(trolley.unit || 'pcs')}</td>
    <td>${labelButton('trolleys', trolley.id)}</td>
  </tr>`,
    ),
  );
  const mobile = trolleys.length
    ? trolleys
        .map(
          (trolley) => `<article class="mobile-trolley">
    <div class="card-heading"><h3><button class="link" data-page="scan" data-asset="${escape(trolley.id)}">${escape(trolley.id)}</button></h3>${badge(trolley.stage || trolley.status)}</div>
    <dl><dt>Location</dt><dd>${position(trolley)}</dd>
      <dt>Type</dt><dd>${escape(trolley.type)}</dd>
      <dt>Product</dt><dd>${escape(productName(state, trolley.product))}</dd>
      <dt>Batch</dt><dd>${escape(trolley.batch || '—')}</dd>
      <dt>Load</dt><dd>${trolley.qty} / ${trolley.capacity} ${escape(trolley.unit || 'pcs')}</dd></dl>
    ${labelButton('trolleys', trolley.id)}
  </article>`,
        )
        .join('')
    : '<div class="empty">No records yet.</div>';
  return `<div class="fleet-table">${desktop}</div><div class="trolley-cards">${mobile}</div>`;
}

function movementTable(state, movements, mode = 'history') {
  return dataTable(
    [
      'Trolley',
      'Route',
      'State',
      'Requested',
      mode === 'history' ? 'Expected / received' : 'Actions',
    ],
    movements.map((movement) => {
      let actions = '—';
      if (
        mode === 'approve' &&
        canApprove(state, movement) &&
        movement.requested_by !== state.user.id
      ) {
        actions = `<button class="btn" data-action="approve" data-id="${movement.id}">Approve</button>
        <button class="btn danger" data-action="reject" data-id="${movement.id}">Reject</button><button class="btn" data-action="correct" data-id="${movement.id}">Request correction</button>`;
      }
      return `<tr>
      <td><b>${escape(movement.trolley)}</b><small>Movement #${escape(movement.id)}</small><div class="hint">${escape(productName(state, movement.product))} · ${movement.qty}</div></td>
      <td>${escape(locationName(state, movement.source))} → ${escape(locationName(state, movement.destination))}</td>
      <td>${badge(movement.correction ? 'Correction' : movement.judgement || movement.state)}<small>${escape(movement.movement_type)} ${escape(movement.remarks)} ${escape(movement.decision_reason)}</small>${movement.revision_of ? '<small>Revision of #' + movement.revision_of + '</small>' : ''}${movement.correction && movement.requested_by === state.user.id ? `<button class="link" data-revise="${movement.id}">Revise request</button>` : ''}<small>${escape(movement.receipt_issue)} ${escape(movement.receipt_note)}</small>${movement.counted != null ? `<small>Counted: ${movement.counted}</small>` : ''}${movement.requires_quality ? '<div class="hint">Quality release required</div>' : ''}<div class="hint">${escape(JSON.parse(movement.policy_flags || '[]').join('; '))}</div>${movement.exception_reason ? `<div class="hint">Exception: ${escape(movement.exception_reason)}</div>` : ''}</td>
      <td>${formatTime(movement.created)}<div class="hint">${escape(movement.requester)}</div></td>
      <td>${mode === 'history' ? `${formatTime(movement.expected)}<small>${movement.received ? formatTime(movement.received) : ''}</small>${movement.receiver ? `<small>Received by ${escape(movement.receiver)}</small>` : ''}` : `<div class="actions">${actions}</div>`}</td>
    </tr>`;
    }),
  );
}

function stationHeader(state) {
  const place = state.locations.find((l) => l.id === state.filters?.station);
  if (!place) return '';
  return `<div class="callout row station-header"><div><small>Active station</small><b>${escape(place.name)} · ${escape(place.id)}</b></div>
    <button class="btn" id="change-station">Change station</button></div>`;
}

function stationView(state) {
  const active = state.filters?.station;
  const last = state.filters?.last;
  return (
    pageTitle(
      'Station scan',
      'Scan the location first, then each trolley or bin at that station.',
    ) +
    stationHeader(state) +
    `<div class="grid"><section class="card">
    <h3>${active ? '2 · Scan trolley or bin' : '1 · Scan station QR'}</h3>
    ${camera}
    ${form('lookup', inputField(active ? 'Trolley ID or tag' : 'Location QR code', 'code', 'text', `autocomplete="off" placeholder="${active ? 'Scan asset label' : 'LOC:…'}"`), active ? 'Check trolley' : 'Set station')}
    </section>
    <section class="card">
      ${last ? `<div class="callout" role="status"><b>${escape(last.id)} · ${escape(last.status)}</b><br>Movement #${escape(last.movement)} · ${escape(last.route)}</div>` : ''}
      <h3>${active ? 'At this station' : 'How to record a move'}</h3>
      ${
        active
          ? `<p>Ready for the next trolley. Check the station above before scanning.</p>
      <p>${state.trolleys.filter((t) => t.location === active && t.move?.state !== 'In Transit').length} on site · ${state.trolleys.filter((t) => t.move?.state === 'In Transit' && t.move.destination === active).length} arriving</p>
      ${locationLink(state, active)}`
          : '<p>At departure, scan the station and trolley. Choose the next station and confirm the load.</p><p>At arrival, scan the receiving station and the same trolley. Check the quantity and confirm receipt.</p><button class="link" data-page="locations">Find station QR labels</button>'
      }
    </section></div>`
  );
}

function movementView(state) {
  const station = state.filters?.station;
  return `<div class="grid">
      <section class="card"><div class="row"><h3>Record departure</h3><button type="button" class="link" id="discard-draft" hidden>Discard draft</button></div>
        <div class="callout" id="draft-conflict" role="alert" hidden><p></p><button type="button" class="btn" id="review-draft">I’ve reviewed the changes</button></div>
        ${station ? '' : camera}
        ${form(
          'move',
          (station ? `<input type="hidden" name="station" value="${escape(station)}">` : '') +
            inputField(
              'Scan / trolley ID',
              'trolley',
              'text',
              station ? 'readonly' : 'list="trolley-list" autocomplete="off"',
            ) +
            `<datalist id="trolley-list">${state.trolleys.map((trolley) => `<option value="${escape(trolley.id)}"></option>`).join('')}</datalist>` +
            '<div id="load-info" hidden></div>' +
            selectField(
              'Destination',
              'destination',
              '<option value="">Choose destination</option>' +
                optionsFor(state.locations.filter((l) => l.id !== station)),
            ) +
            `<label>Product<select name="product" aria-label="Product"><option value="">Empty trolley</option>${optionsFor(state.products)}</select></label>` +
            inputField('Batch', 'batch', 'text', 'value="EMPTY"') +
            inputField(
              'Quantity (capacity units)',
              'qty',
              'number',
              'min="0" step="any" value="0"',
            ) +
            inputField('Expected arrival / return', 'expected', 'datetime-local') +
            '<label id="return-time" hidden>Expected return to plant (optional)<input type="datetime-local" name="returnDue"></label>' +
            selectField('Movement type', 'movement_type', choices(kinds)) +
            '<label>Remarks<input name="remarks" maxlength="500"></label>' +
            (station
              ? ''
              : '<label class="check"><input name="completed" type="checkbox">Already received at destination</label>') +
            '<div id="rule-preview" role="status" hidden></div><label>Exception reason (only if policy mismatch)<input name="exceptionReason" maxlength="500" placeholder="Explain why an override is needed"></label>',
          'Record movement',
        )}
      </section>
      <section class="card"><h3>Recent departures</h3>
        ${dataTable(
          ['Asset', 'Destination', 'Expected', 'Status'],
          state.movements
            .slice(0, 10)
            .map(
              (m) =>
                `<tr><td>${escape(m.trolley)}</td><td>${escape(locationName(state, m.destination))}</td><td>${formatTime(m.expected)}</td><td>${badge(m.judgement || m.state)}</td></tr>`,
            ),
        )}
      <button class="link mt" data-page="history">View all movements</button></section></div>`;
}

function registerView(state) {
  if (!canManagePlant(state.user)) return '';
  return (
    pageTitle('Add trolley / bin', 'New assets stay inactive until they pass inspection.') +
    (state.locations.length
      ? `<div class="register">    <section class="card">
      ${form(
        'trolleys',
        selectField('Asset kind', 'kind', '<option>Trolley</option><option>Bin</option>') +
          inputField('Asset ID / QR value', 'id', 'text', 'maxlength="40"') +
          inputField('Asset type', 'type') +
          '<label>Purchase date<input type="date" name="purchased"></label><label>Cost centre<input name="costCentre" maxlength="120"></label><label>Maximum load (kg)<input type="number" name="maxKg" min="0.01" step="any"></label>' +
          inputField(
            'Capacity (same units as load quantity)',
            'capacity',
            'number',
            'min="1" step="any"',
          ) +
          inputField('Capacity unit', 'unit', 'text', 'value="pcs" maxlength="20"') +
          selectField('Initial location', 'location', optionsFor(state.locations)) +
          '<label>PM interval in days (optional)<input name="days" type="number" min="1" max="3650"></label>' +
          (state.user.role === 'Admin'
            ? '<label>RFID tag (optional)<input name="tag" maxlength="128"></label>'
            : ''),
        'Save and inspect',
      )}
    </section>
</div>`
      : '<button class="btn" data-page="masters">Add a location first</button>')
  );
}

function mastersView(state) {
  const title = pageTitle('Plant setup', 'Add locations and products before registering assets.');
  if (!canManagePlant(state.user))
    return (
      title + '<div class="callout">A supervisor or administrator can configure the plant.</div>'
    );
  return `${title}<div class="actions"><button class="btn" data-page="import">Upload a CSV</button></div><div class="grid mt">
    <section class="card"><h3>Location</h3><p class="hint">Give each physical bay or station a unique ID. Use one location with a bay capacity for a shared parking area.</p>
      ${form(
        'locations',
        inputField('Location ID', 'id', 'text', 'maxlength="40" placeholder="ASM-01"') +
          inputField('Name', 'name') +
          inputField('Minimum available assets', 'minimum', 'number', 'min="0" value="0"') +
          selectField(
            'Plant area',
            'area',
            choices(['Other', 'Production', 'Store', 'Assembly', 'Quality', 'FG Storage']),
          ) +
          '<label>Bay capacity<input type="number" min="1" name="bays"></label><label>Holding time (minutes)<input type="number" min="1" name="holding_minutes"></label>' +
          '<label class="check"><input name="external" type="checkbox">Outside plant</label>',
        'Add location',
      )}
    </section>
    <section class="card"><h3>Product</h3>
      ${form('products', inputField('Product code', 'id') + inputField('Product name', 'name') + inputField('Category', 'category', 'text', 'value="Unspecified"') + inputField('Quantity unit', 'unit', 'text', 'value="pcs" maxlength="20"') + '<label>Part number<input name="part_number"></label><label>Part group<input name="part_group"></label><label>Customer<input name="customer"></label><label>Packaging quantity<input type="number" name="packaging_qty" min="0.001" step="any"></label>', 'Add product')}
    </section>
    <section class="card registered"><div class="row"><h3>Registered records</h3><button class="btn" data-page="register">Register asset</button></div>
      ${dataTable(
        ['Location', 'QR', 'Minimum'],
        state.locations.map(
          (location) =>
            `<tr><td>${locationLink(state, location.id)}<small>${escape(location.id)}</small></td><td>${labelButton('locations', location.id)}</td><td>${location.minimum || 0}</td></tr>`,
        ),
      )}
      ${dataTable(
        ['Product', 'Name'],
        state.products.map(
          (product) =>
            `<tr><td>${escape(product.id)}</td><td>${escape(product.name)}<small>${escape([product.part_number, product.customer, product.part_group, product.packaging_qty].filter(Boolean).join(' · '))}</small></td></tr>`,
        ),
      )}
    </section>
  </div>`;
}

function usersView(state) {
  return `${pageTitle('User management', 'Each operator signs in with their own account. Deactivation keeps history and revokes sessions.')}
    <div class="grid"><section class="card"><h3>Create user</h3>
      ${form(
        'users',
        inputField('Username', 'username', 'text', 'autocomplete="username"') +
          inputField('Full name', 'name') +
          inputField(
            'Password (12+ characters)',
            'password',
            'password',
            'minlength="12" autocomplete="new-password"',
          ) +
          selectField(
            'Role',
            'role',
            '<option value="" disabled selected>Choose a role</option>' +
              ['Operator', 'Store User', 'Quality User', 'Supervisor', 'Plant Manager', 'Admin']
                .map((role) => `<option>${role}</option>`)
                .join(''),
          ) +
          '<p class="callout" id="admin-warning" role="status" hidden>Admins can manage accounts, change plant rules, issue reader credentials and approve other users’ requests.</p>',
        'Create user',
      )}
    </section><section class="card accounts"><h3>Accounts</h3>
      ${dataTable(
        ['User', 'Role', 'Status', 'Action'],
        (state.accounts || []).map(
          (user) => `<tr>
        <td>${escape(user.name)}<div class="hint">${escape(user.username)}</div></td>
        <td>${escape(user.role)}</td><td>${user.active ? 'Active' : 'Inactive'}</td>
        <td class="account-action">${user.active && user.id !== state.user.id ? `<button class="btn danger" data-deactivate="${user.id}">Deactivate</button>` : '—'}</td>
      </tr>`,
        ),
      )}
    </section></div>`;
}

function auditView(rows) {
  if (!rows.length) return dataTable([], []);
  const table = dataTable(
    ['Time', 'User', 'Action', 'Entity', 'Details'],
    rows.map(
      (event) =>
        `<tr><td>${formatTime(event.ts)}</td><td>${escape(event.actor_name)}</td><td>${escape(event.action)}</td><td>${escape(event.entity)}</td><td>${escape(event.detail)}</td></tr>`,
    ),
  );
  const cards = rows
    .map(
      (event) => `<article>
    <h3>${escape(event.action)}</h3>
    <div>${escape(event.actor_name)} · ${escape(event.entity)}</div>
    <time datetime="${new Date(event.ts).toISOString()}">${formatTime(event.ts)}</time>
    <details><summary>Details</summary><p>${escape(event.detail)}</p></details>
  </article>`,
    )
    .join('');
  return `<div class="audit-list">${table}<div class="audit-cards">${cards}</div></div>`;
}

function pageContent(state, page) {
  switch (page) {
    case 'dashboard':
      return dashboard(state);
    case 'scan':
      return scanView(state);
    case 'jobs':
      return maintenance(state, true);
    case 'maintenance':
      return maintenance(state, false);
    case 'checks':
      return checks(state);
    case 'register':
      return registerView(state);
    case 'kanban':
      return (
        pageTitle('Kanban board', 'Select an asset to see its load, history and next steps.') +
        fleetFilters(state) +
        `<div id="board">${board(state, state.trolleys)}</div>`
      );
    case 'fleet':
      return (
        pageTitle('Trolley fleet', 'Location updates after receipt is confirmed.') +
        fleetFilters(state) +
        `<section class="card" id="fleet">${fleetTable(state)}</section>`
      );
    case 'station':
      return stationView(state);
    case 'movement':
    case 'inbound':
      if (state.filters?.station)
        return (
          pageTitle(
            page === 'movement' ? 'Confirm departure' : 'Confirm receipt',
            'Check the station and trolley before saving.',
          ) +
          stationHeader(state) +
          '<button class="link" id="cancel-station-asset">← Scan another trolley</button>' +
          (page === 'movement' ? movementView(state) : inbound(state))
        );
      return (
        '<div class="heading"><h1>Move or scan a trolley</h1><button class="btn primary" data-page="station">Scan station first</button></div><p class="subtitle">Use a station QR label for repeated departures and receipts.</p>' +
        `<div class="tabs"><button data-page="movement" aria-pressed="${page === 'movement'}">Outbound · Departure</button><button data-page="inbound" aria-pressed="${page === 'inbound'}">Inbound · Receipt (${openMovements(state).filter((m) => m.state === 'In Transit').length + (state.holds || []).length})</button></div>` +
        (page === 'movement' ? movementView(state) : inbound(state))
      );

    case 'locations':
    case 'products':
      return directory(state, page);
    case 'import':
      return masterImportView(state);
    case 'overdue':
      return overdueView(state);
    case 'alerts':
      return alertsView(state);
    case 'analytics':
      return reportsView(state, true);
    case 'approvals': {
      const queue = openMovements(state)
        .filter((m) => m.state === 'Pending')
        .sort(
          (a, b) => Number(b.trolley === state.selected) - Number(a.trolley === state.selected),
        );
      const { items, controls } = paginate(state, queue);
      return (
        pageTitle(
          'Approval queue',
          'An independent approver reviews outside, quality and exception requests.',
        ) + `<section class="card">${movementTable(state, items, 'approve')}${controls}</section>`
      );
    }
    case 'history':
    case 'audit': {
      const audit = page === 'audit';
      const data = state[page + 'Page'];
      const rows = (data?.items || (audit ? state.audit : state.movements)).slice(0, 10);
      return (
        pageTitle(
          audit ? 'Audit trail' : 'Movement history',
          audit ? 'Review changes made by plant users.' : 'Review departures and receipts.',
        ) +
        filters(state, audit) +
        `<section class="card mt">${
          audit ? auditView(rows) : movementTable(state, rows)
        }${pager(state.pageIndex, !!data?.nextCursor)}</section>`
      );
    }
    case 'policies':
      return policyView(state);
    case 'readers':
      return readerView(state, state.readerSecret);
    case 'reports':
      return reportsView(state) + (state.reportKind === 'pm' ? pmReport(state) : '');
    case 'masters':
      return mastersView(state);
    case 'users':
      return state.user.role === 'Admin'
        ? usersView(state)
        : '<p>Administrator access required.</p>';
    default:
      return dashboard(state);
  }
}

export function workspaceView(state, page) {
  const s = state.trolleys[0]?.stage ? state : { ...state, trolleys: prepareAssets(state) };
  const admin = s.user.role === 'Admin';
  const manager = canManagePlant(s.user);
  const pending = openMovements(s).filter((m) => m.state === 'Pending').length;
  const groups = [
    [
      'Monitor',
      [
        ['dashboard', 'Overview'],
        ['kanban', 'Kanban board'],
        ['fleet', 'Trolley fleet'],
        ['locations', 'Locations', 'masters'],
        ['products', 'Products and materials', 'trolley'],
        ['overdue', 'Overdue assets', 'clock'],
        ['alerts', 'Alerts', 'approvals', (s.notices || []).filter((n) => !n.seen).length],
      ],
    ],
    [
      'Operate',
      [
        ['station', 'Station scan', 'movement'],
        ['scan', 'Scan QR / tag', 'readers'],
        ['movement', 'Move / scan'],
        ['approvals', 'Approvals', 'approvals', pending],
        ['checks', 'Daily health check', 'check'],
        [
          'jobs',
          'NG feedback',
          'history',
          (s.jobs || []).filter((j) => j.kind === 'Repair' && j.stage !== 'Closed').length,
        ],
        ['maintenance', 'Maintenance', 'policies'],
      ],
    ],
    [
      'Analyse',
      [
        ['history', 'Movement history'],
        ['reports', 'Reports'],
        ['analytics', 'Analytics', 'reports'],
      ],
    ],
    [
      'Configure',
      manager
        ? [
            ['register', 'Add trolley / bin', 'trolley'],
            ['masters', 'Plant setup'],
            ['import', 'Bulk upload', 'upload'],
            ['policies', 'Plant rules'],
            ...(admin
              ? [
                  ['readers', 'Readers & tags'],
                  ['users', 'User management'],
                ]
              : []),
            ['audit', 'Audit trail'],
          ]
        : [],
    ],
  ];
  return `<div class="shell">
    <aside>${brand}<button id="menu" aria-expanded="false" aria-controls="navigation">${icon('fleet')} Menu</button><nav id="navigation" aria-label="Plant operations">
    ${groups
      .map(([title, items]) =>
        items.length
          ? `<h4>${title}</h4>${items
              .map(([id, name, symbol, n]) => {
                const current =
                  (s.filters?.station ? 'station' : page === 'inbound' ? 'movement' : page) === id;
                return `<button data-page="${id}" aria-label="${name}" ${current ? 'aria-current="page"' : ''}>${icon(symbol || id)}${name}${n ? `<b>${n}</b>` : ''}</button>`;
              })
              .join('')}`
          : '',
      )
      .join(
        '',
      )}<label class="theme">Theme<select id="theme"><option value="auto">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label></nav></aside>
    <main><header>
      <div class="quick">${icon('search')}<input type="search" id="quick" aria-label="Find an asset" placeholder="Search ID, product, batch…"><div id="results" hidden></div></div>
      <button class="btn" id="refresh" aria-label="Refresh" title="Refresh">${icon('refresh')}</button>
      <div class="person"><i>${eInitial(s.user.name)}</i><div><b>${escape(s.user.name)}</b><small>${escape(s.user.role)}</small></div></div>
      <button class="btn" id="logout" aria-label="Sign out" title="Sign out">${icon('logout')}<span>Sign out</span></button>
    </header><div class="content" data-view="${page}">${pageContent(s, page)}</div></main></div>`;
}
const eInitial = (name) => escape(name.slice(0, 1).toUpperCase());

function canApprove(state, movement) {
  const user = state.user;
  const external = state.locations.find(
    (location) => location.id === movement.destination,
  )?.external;
  const flags = JSON.parse(movement.policy_flags || '[]');
  return movement.requires_quality
    ? user.role === 'Admin' || (!flags.length && !external && user.role === 'Quality User')
    : canManagePlant(user);
}

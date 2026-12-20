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
  escapeHtml as escape,
  formatTime,
  canManagePlant,
  inputField,
  selectField,
  optionsFor,
  form,
  dataTable,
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

const brand = `<div class="brand"><i>${icon('trolley')}</i><div>Smart Trolley<small>Plant operations</small></div></div>`;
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
  const desktop = dataTable(
    ['ID', 'Type', 'Location', 'State', 'Product / batch', 'Load', 'Label'],
    trolleys.map(
      (trolley) => `<tr>
    <td><button class="link" data-page="scan" data-asset="${escape(trolley.id)}">${escape(trolley.id)}</button></td>
    <td>${escape(trolley.type)}</td>
    <td>${escape(locationName(state, trolley.location))}</td>
    <td>${badge(trolley.stage || trolley.status)}</td>
    <td>${escape(productName(state, trolley.product))}<div class="hint">${escape(trolley.batch)}</div></td>
    <td>${trolley.qty} / ${trolley.capacity} ${escape(trolley.unit || 'pcs')}</td>
    <td><a href="/api/trolleys/${encodeURIComponent(trolley.id)}/label" target="_blank" rel="noopener">QR label</a></td>
  </tr>`,
    ),
  );
  const mobile = trolleys.length
    ? trolleys
        .map(
          (trolley) => `<article class="mobile-trolley">
    <div class="card-heading"><h3><button class="link" data-page="scan" data-asset="${escape(trolley.id)}">${escape(trolley.id)}</button></h3>${badge(trolley.stage || trolley.status)}</div>
    <dl><dt>Location</dt><dd>${escape(locationName(state, trolley.location))}</dd>
      <dt>Type</dt><dd>${escape(trolley.type)}</dd>
      <dt>Product</dt><dd>${escape(productName(state, trolley.product))}</dd>
      <dt>Batch</dt><dd>${escape(trolley.batch || '—')}</dd>
      <dt>Load</dt><dd>${trolley.qty} / ${trolley.capacity} ${escape(trolley.unit || 'pcs')}</dd></dl>
    <a href="/api/trolleys/${encodeURIComponent(trolley.id)}/label" target="_blank" rel="noopener">QR label</a>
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
        <button class="btn danger" data-action="reject" data-id="${movement.id}">Reject</button>`;
      }
      return `<tr>
      <td><b>${escape(movement.trolley)}</b><div class="hint">${escape(productName(state, movement.product))} · ${movement.qty}</div></td>
      <td>${escape(locationName(state, movement.source))} → ${escape(locationName(state, movement.destination))}</td>
      <td>${badge(movement.judgement || movement.state)}<small>${escape(movement.receipt_issue)} ${escape(movement.receipt_note)}</small>${movement.counted != null ? `<small>Counted: ${movement.counted}</small>` : ''}${movement.requires_quality ? '<div class="hint">Quality release required</div>' : ''}<div class="hint">${escape(JSON.parse(movement.policy_flags || '[]').join('; '))}</div>${movement.exception_reason ? `<div class="hint">Exception: ${escape(movement.exception_reason)}</div>` : ''}</td>
      <td>${formatTime(movement.created)}<div class="hint">${escape(movement.requester)}</div></td>
      <td>${mode === 'history' ? `${formatTime(movement.expected)}<small>${movement.received ? formatTime(movement.received) : ''}</small>` : `<div class="actions">${actions}</div>`}</td>
    </tr>`;
    }),
  );
}

function movementView(state) {
  return `<div class="grid">
      <section class="card"><h3>Record departure</h3>
        ${camera}
        ${form(
          'move',
          inputField(
            'Scan / trolley ID',
            'trolley',
            'text',
            'list="trolley-list" autocomplete="off"',
          ) +
            `<datalist id="trolley-list">${state.trolleys.map((trolley) => `<option value="${escape(trolley.id)}"></option>`).join('')}</datalist>` +
            '<div id="load-info" hidden></div>' +
            selectField(
              'Destination',
              'destination',
              '<option value="">Choose destination</option>' + optionsFor(state.locations),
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
            '<div id="rule-preview" role="status" hidden></div><label>Exception reason (only if policy mismatch)<input name="exceptionReason" maxlength="500" placeholder="Explain why an override is needed"></label>',
          'Record movement',
        )}
      </section>
      <section class="card"><h3>Recent departures</h3>
        ${dataTable(
          ['Asset', 'Destination', 'Expected', 'Status'],
          state.movements
            .slice(0, 8)
            .map(
              (m) =>
                `<tr><td>${escape(m.trolley)}</td><td>${escape(locationName(state, m.destination))}</td><td>${formatTime(m.expected)}</td><td>${badge(m.judgement || m.state)}</td></tr>`,
            ),
        )}
      </section></div>`;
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
  return `${title}<div class="grid">
    <section class="card"><h3>Location</h3>
      ${form(
        'locations',
        inputField('Location ID', 'id') +
          inputField('Name', 'name') +
          inputField('Minimum available assets', 'minimum', 'number', 'min="0" value="0"') +
          '<label class="check"><input name="external" type="checkbox">Outside plant</label>',
        'Add location',
      )}
    </section>
    <section class="card"><h3>Product</h3>
      ${form('products', inputField('Product code', 'id') + inputField('Product name', 'name') + inputField('Category', 'category', 'text', 'value="Unspecified"') + inputField('Quantity unit', 'unit', 'text', 'value="pcs" maxlength="20"'), 'Add product')}
    </section>
    <section class="card"><div class="row"><h3>Registered records</h3><button class="btn" data-page="register">Register asset</button></div>
      ${dataTable(
        ['Location ID', 'Name', 'Minimum'],
        state.locations.map(
          (location) =>
            `<tr><td>${escape(location.id)}</td><td>${escape(location.name)}${location.external ? ' · Outside plant' : ''}</td><td>${location.minimum || 0}</td></tr>`,
        ),
      )}
      ${dataTable(
        ['Product', 'Name'],
        state.products.map(
          (product) => `<tr><td>${escape(product.id)}</td><td>${escape(product.name)}</td></tr>`,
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
            ['Admin', 'Supervisor', 'Operator', 'Quality User', 'Store User']
              .map((role) => `<option>${role}</option>`)
              .join(''),
          ),
        'Create user',
      )}
    </section><section class="card"><h3>Accounts</h3>
      ${dataTable(
        ['User', 'Role', 'Status', 'Action'],
        (state.accounts || []).map(
          (user) => `<tr>
        <td>${escape(user.name)}<div class="hint">${escape(user.username)}</div></td>
        <td>${escape(user.role)}</td><td>${user.active ? 'Active' : 'Inactive'}</td>
        <td>${user.active && user.id !== state.user.id ? `<button class="btn danger" data-deactivate="${user.id}">Deactivate</button>` : '—'}</td>
      </tr>`,
        ),
      )}
    </section></div>`;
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
    case 'movement':
    case 'inbound':
      return (
        pageTitle('Move or scan a trolley', '') +
        `<div class="tabs"><button data-page="movement" aria-pressed="${page === 'movement'}">Outbound · Departure</button><button data-page="inbound" aria-pressed="${page === 'inbound'}">Inbound · Receipt (${openMovements(state).filter((m) => m.state === 'In Transit').length + (state.holds || []).length})</button></div>` +
        (page === 'movement' ? movementView(state) : inbound(state))
      );

    case 'approvals':
      return `${pageTitle('Approval queue', 'An independent authorized approver reviews outside, quality and exception requests.')}
      <section class="card">${movementTable(
        state,
        openMovements(state).filter((movement) => movement.state === 'Pending'),
        'approve',
      )}</section>`;
    case 'history':
      return `${pageTitle('Movement history', 'Review departures and receipts.')}
      <button class="btn" data-export="movements">Export CSV</button>
      <section class="card">${movementTable(state, state.historyPage?.items || state.movements)}</section>
      ${state.historyPage?.nextCursor ? '<button class="btn mt" data-more="history">Load older movements</button>' : ''}`;
    case 'audit':
      return `${pageTitle('Audit trail', 'Review changes made by plant users.')}
      <section class="card">${dataTable(
        ['Time', 'User', 'Action', 'Entity', 'Details'],
        (state.auditPage?.items || state.audit).map(
          (event) => `<tr>
        <td>${formatTime(event.ts)}</td><td>${escape(event.actor_name)}</td><td>${escape(event.action)}</td>
        <td>${escape(event.entity)}</td><td>${escape(event.detail)}</td>
      </tr>`,
        ),
      )}</section>${state.auditPage?.nextCursor ? '<button class="btn mt" data-more="audit">Load older audit events</button>' : ''}`;
    case 'policies':
      return policyView(state);
    case 'readers':
      return readerView(state, state.readerSecret);
    case 'reports':
      return reportsView(state) + pmReport(state);
    case 'masters':
      return mastersView(state);
    case 'users':
      return state.user.role === 'Admin'
        ? usersView(state)
        : '<p>Administrator access required.</p>';
    default:
      return dashboardView(state);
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
      ],
    ],
    [
      'Operate',
      [
        ['scan', 'Scan trolley / bin', 'readers'],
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
      ],
    ],
    [
      'Configure',
      manager
        ? [
            ['register', 'Add trolley / bin', 'trolley'],
            ['masters', 'Plant setup'],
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
                const current = (page === 'inbound' ? 'movement' : page) === id;
                return `<button data-page="${id}" aria-label="${name}" ${current ? 'aria-current="page"' : ''}>${icon(symbol || id)}${name}${n ? `<b>${n}</b>` : ''}</button>`;
              })
              .join('')}`
          : '',
      )
      .join('')}</nav></aside>
    <main><header>
      <div class="quick">${icon('search')}<input type="search" id="quick" aria-label="Find an asset" placeholder="Search ID, product, batch…"><div id="results" hidden></div></div>
      <button class="btn" id="refresh" aria-label="Refresh" title="Refresh">${icon('refresh')}</button>
      <div class="person"><i>${eInitial(s.user.name)}</i><div><b>${escape(s.user.name)}</b><small>${escape(s.user.role)}</small></div></div>
      <button class="btn" id="logout" aria-label="Sign out" title="Sign out">${icon('logout')}<span>Sign out</span></button>
    </header><div class="content">${pageContent(s, page)}</div></main></div>`;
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

function reportsView(state) {
  const report = state.report;
  return `${pageTitle('Operational reports', 'Calculated from recorded movements; the daily buckets use UTC.')}
    <section class="card">
      ${form('report-filter', inputField('From (local time)', 'from', 'datetime-local') + inputField('To (local time)', 'to', 'datetime-local'), 'Calculate report')}
      ${
        report
          ? `<div class="cards">
        ${[
          ['Requested', report.totals.requested],
          ['Received', report.totals.received || 0],
          ['Rejected', report.totals.rejected || 0],
          [
            'Mean request-to-receipt (hours)',
            report.totals.mean_receipt_ms === null
              ? '—'
              : (report.totals.mean_receipt_ms / 3600000).toFixed(2),
          ],
        ]
          .map(
            ([title, value]) =>
              `<div class="card metric"><span>${title}</span><strong>${value}</strong></div>`,
          )
          .join('')}
      </div><p class="hint">${formatTime(report.from)} to ${formatTime(report.to)}. The mean includes time waiting for approval.</p>
      ${dataTable(
        ['Day (UTC)', 'Requested movements'],
        report.daily.map((day) => `<tr><td>${escape(day.day)}</td><td>${day.count}</td></tr>`),
      )}`
          : ''
      }
    </section>`;
}

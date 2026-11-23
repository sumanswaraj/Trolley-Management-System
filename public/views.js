import { masterImportView } from './master-import.js';
import { policyView } from './policy-views.js';
import { readerView } from './reader-views.js';
import {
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

import {
  dashboardView,
  fleetView,
  overdueView,
  locationName,
  productName,
  openMovements,
  optionList,
  movementTypeOptions,
  plantAreas,
} from './fleet-views.js';
export { fleetTable } from './fleet-views.js';

export function loginView() {
  return `<section class="login"><div class="card">
    <h1>Smart Trolley Management</h1>
    <p class="subtitle">Sign in to your plant workspace.</p>
    ${form(
      'login',
      inputField('Username', 'username', 'text', 'autocomplete="username"') +
        inputField('Password', 'password', 'password', 'autocomplete="current-password"'),
      'Sign in',
    )}
    <p class="hint">First login: admin and the password configured on your server.</p>
  </div></section>`;
}

function movementTable(state, movements, mode = 'history') {
  return dataTable(
    ['Trolley', 'Route', 'State', 'Requested', 'Actions'],
    movements.map((movement) => {
      let actions = '—';
      if (mode === 'receive') {
        actions = `<button class="btn primary" data-action="receive" data-id="${movement.id}">Confirm arrival</button>`;
      } else if (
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
      <td><span class="badge">${escape(movement.state)}</span>${movement.requires_quality ? '<div class="hint">Quality release required</div>' : ''}<div class="hint">${escape(JSON.parse(movement.policy_flags || '[]').join('; '))}</div>${movement.exception_reason ? `<div class="hint">Exception: ${escape(movement.exception_reason)}</div>` : ''}</td>
      <td>${formatTime(movement.created)}<div class="hint">${escape(movement.requester)}</div>
        ${movement.return_due ? `<div class="hint">Return by ${formatTime(movement.return_due)}</div>` : ''}</td>
      <td><div class="actions">${actions}</div></td>
    </tr>`;
    }),
  );
}

function cameraControls(hint) {
  return `<div class="actions"><button class="btn" id="start-camera">Scan with camera</button><button class="btn" id="stop-camera" hidden>Stop camera</button></div>
    <video id="scan-video" class="scan-video" autoplay muted playsinline hidden></video>
    <p id="scan-status" class="hint" role="status">${hint}</p>`;
}

function scanView() {
  return `${pageTitle('Scan trolley / bin', 'Identify an asset by its QR label or permanent ID.')}
    <div class="grid"><section class="card">
      ${cameraControls('Point the camera at the QR label, or use a USB scanner or manual entry below.')}
      ${form('scan-lookup', inputField('Trolley / bin ID', 'trolley', 'text', 'autocomplete="off"'), 'Find asset')}
    </section><div id="trolley-details" tabindex="-1" aria-label="Scanned asset details">
      <section class="card"><p class="empty">Waiting for a scan or ID.</p></section>
    </div></div>`;
}

function movementView(state) {
  return `${pageTitle('Move or scan a trolley', 'Record a departure or confirm a physical arrival. Use Trolley fleet to view current locations.')}
    <div class="grid">
      <section class="card"><h3>Record departure</h3>
        ${cameraControls('A scan fills the form. Check the load and destination before submitting.')}
        ${form(
          'move',
          inputField(
            'Scan / trolley ID',
            'trolley',
            'text',
            'list="trolley-list" autocomplete="off"',
          ) +
            `<datalist id="trolley-list">${state.trolleys.map((trolley) => `<option value="${escape(trolley.id)}"></option>`).join('')}</datalist>` +
            selectField(
              'Destination',
              'destination',
              '<option value="">Select destination</option>' + optionsFor(state.locations),
            ) +
            '<p class="hint route-summary" id="movement-route" role="status">Select a trolley and destination to see the movement type.</p>' +
            selectField(
              'Product',
              'product',
              '<option value="">Empty trolley</option>' + optionsFor(state.products),
            ) +
            inputField('Batch', 'batch', 'text', 'value="EMPTY"') +
            inputField(
              'Quantity (capacity units)',
              'qty',
              'number',
              'min="0" step="any" value="0"',
            ) +
            inputField('Expected arrival / return', 'expected', 'datetime-local') +
            '<label id="return-deadline" hidden>Expected return to plant (optional)<input name="returnDue" type="datetime-local" disabled></label>' +
            '<label>Exception reason (only if policy mismatch)<input name="exceptionReason" maxlength="500" placeholder="Explain why an override is needed"></label>',
          'Record movement',
        )}
      </section>
      <section class="card"><h3>Confirm arrival</h3>
        ${movementTable(
          state,
          openMovements(state).filter((movement) => movement.state === 'In Transit'),
          'receive',
        )}
        <p class="hint">Confirm only after the physical trolley reaches its destination.</p>
      </section>
    </div>`;
}

const optionalField = (label, name, type = 'text', attrs = '') =>
  `<label>${label}<input name="${name}" type="${type}" ${attrs}></label>`;
const partFields = () =>
  optionalField(
    'Part number (defaults to product code)',
    'part_number',
    'text',
    'maxlength="120"',
  ) +
  optionalField('Customer', 'customer', 'text', 'maxlength="120"') +
  optionalField(
    'Packaging quantity for this customer',
    'packaging_qty',
    'number',
    'min="0" step="any"',
  ) +
  optionalField('Part-number group', 'part_group', 'text', 'maxlength="120"');

function mastersView(state) {
  const title = pageTitle('Plant setup', 'Create real plant records. IDs must be unique.');
  if (!canManagePlant(state.user))
    return (
      title + '<div class="callout">A supervisor or administrator can configure the plant.</div>'
    );
  return `${title}<div class="actions"><button class="btn" data-page="import">Bulk import CSV</button></div><div class="grid mt">
    <section class="card"><h3>Location</h3>
      ${form(
        'locations',
        inputField('Location ID', 'id') +
          inputField('Name', 'name') +
          selectField('Plant area', 'area', optionList(plantAreas, 'Other')) +
          '<label class="check"><input name="external" type="checkbox">Outside plant</label>',
        'Add location',
      )}
      ${
        state.locations.some((location) => !location.external)
          ? `<h3 class="mt">Classify an existing location</h3>
        ${form(
          'location-area',
          selectField(
            'Internal location',
            'id',
            optionsFor(state.locations.filter((location) => !location.external)),
          ) + selectField('Area for existing location', 'area', optionList(plantAreas, 'Other')),
          'Save area',
        )}`
          : ''
      }
    </section>
    <section class="card"><h3>Product / part</h3>
      ${form('products', inputField('Product code', 'id') + inputField('Product name', 'name') + inputField('Category', 'category', 'text', 'value="Unspecified"') + inputField('Quantity unit', 'unit', 'text', 'value="pcs" maxlength="20"') + partFields(), 'Add product')}
      ${
        state.products.length
          ? `<h3 class="mt">Edit part details</h3>
        ${form(
          'part-details',
          selectField(
            'Existing product',
            'id',
            '<option value="">Choose product</option>' + optionsFor(state.products),
          ) + partFields(),
          'Save part details',
        )}`
          : ''
      }}
    </section>
    <section class="card"><h3>Trolley / bin</h3>
      ${form(
        'trolleys',
        inputField('Trolley ID / QR value', 'id') +
          inputField('Trolley / bin type', 'type') +
          inputField(
            'Capacity (same units as load quantity)',
            'capacity',
            'number',
            'min="1" step="any"',
          ) +
          inputField('Capacity unit', 'unit', 'text', 'value="pcs" maxlength="20"') +
          selectField('Initial location', 'location', optionsFor(state.locations)),
        'Register trolley / bin',
      )}
    </section>
    <section class="card"><h3>Registered masters</h3>
      ${dataTable(
        ['Location ID', 'Name'],
        state.locations.map(
          (location) =>
            `<tr><td>${escape(location.id)}</td><td>${escape(location.name)} · ${escape(location.external ? 'Outside plant' : location.area || 'Other')}</td></tr>`,
        ),
      )}
      ${dataTable(
        ['Part number', 'Part name', 'Customer', 'Packaging quantity', 'Part group'],
        state.products.map(
          (
            product,
          ) => `<tr><td>${escape(product.part_number || product.id)}</td><td>${escape(product.name)}</td>
          <td>${escape(product.customer || '—')}</td><td>${escape(product.packaging_qty == null ? '—' : `${product.packaging_qty} ${product.unit}`)}</td>
          <td>${escape(product.part_group || '—')}</td></tr>`,
        ),
      )}
    </section>
  </div>`;
}

function materialsView(state) {
  const canInspect = canManagePlant(state.user) || state.user.role === 'Quality User';
  const assignments = state.trolleys.filter((trolley) => trolley.active !== 0 && trolley.product);
  return `${pageTitle('Products & materials', 'Verify the part and batch on a trolley or bin and review the current load inspection.')}
    <div class="grid">
      <section class="card"><h3>Verify a load</h3>
        ${form(
          'verify-load',
          inputField('Trolley / bin ID', 'trolley') +
            selectField(
              'Part scanned',
              'product',
              '<option value="">Select part</option>' + optionsFor(state.products),
            ) +
            inputField('Batch scanned', 'batch') +
            (canInspect
              ? selectField(
                  'Inspection result',
                  'result',
                  '<option value="verify">Verify only</option>' +
                    optionList(['Pending', 'Passed', 'Failed']),
                )
              : ''),
          canInspect ? 'Verify / save inspection' : 'Verify load',
        )}
        <p id="verification-result" class="hint" role="status"></p>
      </section>
      <section class="card"><h3>Parts in use</h3>
        ${dataTable(
          ['Part number', 'Name', 'Customer', 'Loaded assets'],
          state.products.map(
            (part) => `<tr><td>${escape(part.part_number || part.id)}</td>
            <td>${escape(part.name)}</td><td>${escape(part.customer || '—')}</td>
            <td>${assignments.filter((trolley) => trolley.product === part.id).length}</td></tr>`,
          ),
        )}
      </section>
    </div>
    <section class="card mt"><h3>Material and inspection status</h3>
      ${dataTable(
        ['Trolley / bin', 'Part and batch', 'Quantity', 'Material status', 'Inspection status'],
        assignments.map(
          (trolley) => `<tr>
          <td>${escape(trolley.id)}</td>
          <td>${escape(productName(state, trolley.product))}<div class="hint">${escape(trolley.batch)}</div></td>
          <td>${trolley.qty} ${escape(trolley.unit || 'pcs')}</td>
          <td>${escape(trolley.status === 'In Use' ? 'Loaded in plant' : trolley.status)}
            <div class="hint">${escape(trolley.status === 'In Transit' ? 'Awaiting receipt' : locationName(state, trolley.location))}</div></td>
          <td><span class="badge${trolley.inspection_result === 'Failed' ? ' late' : ''}">${escape(trolley.inspection_result || 'Not recorded')}</span>
            ${trolley.inspected_at ? `<div class="hint">${escape(trolley.inspector)} · ${formatTime(trolley.inspected_at)}</div>` : ''}</td>
        </tr>`,
        ),
      )}
    </section>`;
}

function usersView(state) {
  return `${pageTitle('User management', 'Each operator signs in with their own account. Deactivation keeps history and revokes sessions.')}
    <div class="grid"><section class="card"><h3>Create user</h3>
      ${form(
        'users',
        inputField('Username', 'username') +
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
      return dashboardView(state);
    case 'fleet':
      return fleetView(state);
    case 'trolley-master':
      return fleetView(state, true);
    case 'scan':
      return scanView();
    case 'overdue':
      return overdueView(state);
    case 'materials':
      return materialsView(state);
    case 'movement':
      return movementView(state);
    case 'approvals':
      return `${pageTitle('Approval queue', 'An independent authorized approver reviews outside, quality and exception requests.')}
      <section class="card">${movementTable(
        state,
        openMovements(state).filter((movement) => movement.state === 'Pending'),
        'approve',
      )}</section>`;
    case 'history':
      return `${pageTitle('Movement history', 'Paged history from the full database. Recorded events only.')}
      <button class="btn" data-export="movements">Export CSV</button>
      <section class="card">${movementTable(state, state.historyPage?.items || state.movements)}</section>
      ${state.historyPage?.nextCursor ? '<button class="btn mt" data-more="history">Load older movements</button>' : ''}`;
    case 'audit':
      return `${pageTitle('Audit trail', 'Paged audit history. Supervisors and administrators only.')}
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
      return reportsView(state);
    case 'import':
      return masterImportView(state);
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
  const navigation = [
    ['dashboard', 'Overview'],
    ['trolley-master', 'Trolley master'],
    ['scan', 'Scan trolley / bin'],
    ['fleet', 'Trolley fleet'],
    ['overdue', 'Overdue trolleys / bins'],
    ['movement', 'Move / scan'],
    ['approvals', 'Approvals'],
    ['history', 'Movement history'],
    ['materials', 'Products & materials'],
    ['reports', 'Reports'],
    ['masters', 'Plant setup'],
  ];
  if (canManagePlant(state.user))
    navigation.push(
      ['import', 'Bulk import'],
      ['policies', 'Plant rules'],
      ['audit', 'Audit trail'],
    );
  if (state.user.role === 'Admin')
    navigation.push(['readers', 'Readers & tags'], ['users', 'User management']);
  return `<div class="shell">
    <aside><h2>Smart Trolley</h2><p>PLANT OPERATIONS</p><nav>
      ${navigation.map(([id, title]) => `<button data-page="${id}" class="${page === id ? 'on' : ''}" ${page === id ? 'aria-current="page"' : ''}>${title}</button>`).join('')}
    </nav></aside>
    <main><header>
      <div><b>${escape(state.user.name)}</b><small>${escape(state.user.role)} · Shared workspace</small></div>
      <div class="actions"><button class="btn" id="refresh">Refresh</button><button class="btn" id="logout">Sign out</button></div>
    </header><div class="content">${pageContent(state, page)}</div></main>
  </div>`;
}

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
      ${form(
        'report-filter',
        inputField('From (local time)', 'from', 'datetime-local') +
          inputField('To (local time)', 'to', 'datetime-local') +
          selectField('Movement type', 'movementType', movementTypeOptions()).replace(
            ' required>',
            '>',
          ),
        'Calculate report',
      )}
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

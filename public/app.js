import { clearMasterImport, invalidateMasterImport, submitMasterImport } from './master-import.js';
import { QrScanner } from './scanner.js';
import { api } from './api.js';
import { loginView, workspaceView } from './views.js';
import { fleetTable, filterFleet, trolleyDetails } from './fleet-views.js';

const application = document.getElementById('app');
let state = null;
let currentPage = 'dashboard';
let mutationPending = false;
let scanner = null;
let readerSecret = null;
let selectedTrolleyId = null;
let dashboardFilter = {};
const fleetInputs = {
  search: 'search',
  status: 'fleet-status',
  location: 'fleet-location',
  type: 'fleet-type',
  group: 'fleet-group',
};
let fleetFilters = {};

function notify(message) {
  const notice = document.getElementById('notice');
  notice.textContent = message;
  notice.style.display = 'block';
  setTimeout(() => {
    notice.style.display = 'none';
  }, 4000);
}
function stopCamera() {
  scanner?.stop();
  scanner = null;
  const stop = document.getElementById('stop-camera');
  if (stop) stop.hidden = true;
}
function showLogin() {
  stopCamera();
  readerSecret = null;
  clearMasterImport();
  state = null;
  currentPage = 'dashboard';
  selectedTrolleyId = null;
  dashboardFilter = {};
  fleetFilters = {};
  application.innerHTML = loginView();
}
function render() {
  stopCamera();
  state.readerSecret = readerSecret;
  state.dashboardFilter = dashboardFilter;
  state.selectedTrolley = state.trolleys.find((trolley) => trolley.id === selectedTrolleyId);
  application.innerHTML = workspaceView(state, currentPage);
  if (currentPage === 'fleet' || currentPage === 'trolley-master') applyFleetFilters();
  if (currentPage === 'scan' && state.selectedTrolley) showDetails(state.selectedTrolley, false);
  if (currentPage === 'masters') updateMasterFields(document.getElementById('location-area'));
}
function reportQuery(parameters = {}) {
  const query = new URLSearchParams();
  if (parameters.date) {
    const start = new Date(parameters.date + 'T00:00:00');
    const nextDay = new Date(start);
    nextDay.setDate(nextDay.getDate() + 1);
    query.set('from', start.getTime());
    query.set('to', nextDay.getTime() - 1);
  }
  if (parameters.from) query.set('from', new Date(parameters.from).getTime());
  if (parameters.to) query.set('to', new Date(parameters.to).getTime());
  if (parameters.movementType) query.set('movementType', parameters.movementType);
  return api(`reports/summary?${query}`);
}

async function refresh() {
  const page = currentPage;
  try {
    const updatedState = await api('state');
    if (updatedState.user.role === 'Admin') updatedState.accounts = await api('users');
    if (page === 'policies' && ['Admin', 'Supervisor'].includes(updatedState.user.role))
      updatedState.policy = await api('policies');
    if (page === 'readers' && updatedState.user.role === 'Admin')
      updatedState.readerData = await api('readers');
    if (page === 'history') updatedState.historyPage = await api('history');
    if (page === 'audit' && ['Admin', 'Supervisor'].includes(updatedState.user.role))
      updatedState.auditPage = await api('audit');
    if (page === 'reports') updatedState.report = await reportQuery();
    if (page === 'dashboard') updatedState.dashboardReport = await reportQuery(dashboardFilter);
    if (page !== currentPage) return;
    state = updatedState;
    render();
  } catch (error) {
    if (error.status === 401) showLogin();
    throw error;
  }
}

/** Keep a request key on the form so a network retry cannot duplicate departure. */
async function submitMovement(form, input) {
  const trolley = state.trolleys.find((record) => record.id === input.trolley.trim());
  if (!trolley) throw new Error('Unknown trolley ID');
  const payload = {
    ...input,
    trolley: trolley.id,
    qty: Number(input.qty),
    version: trolley.version,
    expected: new Date(input.expected).getTime(),
    returnDue: input.returnDue ? new Date(input.returnDue).getTime() : undefined,
  };
  const signature = JSON.stringify(payload);
  if (form.dataset.signature !== signature) {
    form.dataset.signature = signature;
    form.dataset.requestKey = crypto.randomUUID();
  }
  await api('movements', { ...payload, key: form.dataset.requestKey });
}

application.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (mutationPending) return;
  const form = event.target;
  // Named form controls such as 'id' can shadow DOM properties.
  const formId = form.getAttribute('id');
  const submit = form.querySelector('button[type=submit]');
  const errorLabel = form.querySelector('.error');
  mutationPending = true;
  submit.disabled = true;
  errorLabel.textContent = '';
  try {
    const input = Object.fromEntries(new FormData(form));
    if (formId === 'login') {
      await api('login', input);
      await refresh();
      return;
    }
    if (formId.startsWith('import-')) {
      await submitMasterImport(formId, input);
      if (formId === 'import-apply') await refresh();
      else render();
      document.getElementById('import-review')?.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (formId === 'dashboard-filter') {
      state.dashboardReport = await reportQuery(input);
      dashboardFilter = input;
      render();
      return;
    }
    if (formId === 'report-filter') {
      state.report = await reportQuery(input);
      render();
      return;
    }
    if (formId === 'scan-lookup') {
      const trolley = findTrolley(input.trolley);
      if (!trolley) throw new Error('No trolley or bin matches this ID.');
      stopCamera();
      showDetails(trolley);
      return;
    }
    if (formId === 'verify-load') {
      const trolley = findTrolley(input.trolley);
      const result = document.getElementById('verification-result');
      result.textContent = '';
      if (
        !trolley ||
        trolley.active === 0 ||
        trolley.product !== input.product ||
        trolley.batch !== input.batch.trim()
      )
        throw new Error('The part and batch do not match an active trolley or bin.');
      if (!input.result || input.result === 'verify') {
        result.textContent = `Part and batch match ${trolley.id}.`;
        return;
      }
      await api('inspections', {
        ...input,
        batch: input.batch.trim(),
        trolley: trolley.id,
        version: trolley.version,
      });
    } else if (formId === 'move') await submitMovement(form, input);
    else if (formId === 'trolley-status') await api('trolleys/status', input);
    else if (formId === 'trolley-photo')
      await api('trolleys/photo', { id: input.id, jpeg: await encodePhoto(input.photo) });
    else if (formId === 'location-area') await api('locations/area', input);
    else if (formId === 'part-details' || formId === 'products') {
      input.packaging_qty = input.packaging_qty === '' ? null : Number(input.packaging_qty);
      await api(formId === 'part-details' ? 'products/details' : 'products', input);
    } else if (formId.startsWith('policy-')) {
      const kind = formId.replace('policy-', '');
      if (kind === 'settings') {
        for (const key of ['enforce_routes', 'enforce_categories', 'scope_operations'])
          input[key] = form.elements[key].checked;
      }
      if (kind === 'routes') input.requires_quality = form.elements.requires_quality.checked;
      if (kind === 'scopes') {
        input.user_id = Number(input.user_id);
        input.can_depart = form.elements.can_depart.checked;
        input.can_receive = form.elements.can_receive.checked;
      }
      await api(`policies/${kind}`, input);
    } else if (formId === 'readers') readerSecret = await api('readers', input);
    else {
      if (formId === 'locations') input.external = form.elements.external.checked;
      if (formId === 'trolleys') input.capacity = Number(input.capacity);
      await api(formId, input);
    }
    notify('Saved successfully');
    await refresh();
  } catch (error) {
    if (error.status === 401 && formId !== 'login') showLogin();
    else errorLabel.textContent = error.message;
  } finally {
    mutationPending = false;
    submit.disabled = false;
  }
});

const findTrolley = (value) => state.trolleys.find((trolley) => trolley.id === value.trim());

function showDetails(trolley, focus = true) {
  selectedTrolleyId = trolley.id;
  const container = document.getElementById('trolley-details');
  container.innerHTML = trolleyDetails(state, trolley);
  if (focus) container.focus();
}

function applyFleetFilters() {
  const filters = {};
  for (const [key, id] of Object.entries(fleetInputs)) {
    const input = document.getElementById(id);
    input.value = fleetFilters[key] || '';
    filters[key] = input.value;
  }
  document.getElementById('fleet').innerHTML = fleetTable(
    state,
    filterFleet(state, filters),
    currentPage === 'trolley-master',
  );
}

function updateMovementRoute(form) {
  const trolley = findTrolley(form.elements.trolley.value);
  const destination = state.locations.find(
    (location) => location.id === form.elements.destination.value,
  );
  const source = state.locations.find((location) => location.id === trolley?.location);
  const deadline = document.getElementById('return-deadline');
  const returnApplies = Boolean(source && !source.external && destination?.external);
  deadline.hidden = !returnApplies;
  form.elements.returnDue.disabled = !returnApplies;
  const summary = document.getElementById('movement-route');
  if (!source || !destination) {
    summary.textContent = 'Select a trolley and destination to see the movement type.';
    return;
  }
  const type = destination.external ? 'Outbound' : `Inbound · ${destination.area || 'Other'}`;
  summary.textContent = `${source.name} → ${destination.name} · ${type}`;
}

function updateMasterFields(form) {
  if (!form) return;
  if (form.getAttribute('id') === 'location-area') {
    const location = state.locations.find((record) => record.id === form.elements.id.value);
    form.elements.area.value = location?.area || 'Other';
  } else if (form.getAttribute('id') === 'part-details') {
    const part = state.products.find((record) => record.id === form.elements.id.value);
    for (const name of ['part_number', 'customer', 'packaging_qty', 'part_group'])
      form.elements[name].value = part?.[name] ?? '';
  }
}

async function encodePhoto(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 12000000)
    throw new Error('Choose a JPEG, PNG or WebP image smaller than 12 MB.');
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    for (const size of [384, 256, 160]) {
      const scale = Math.min(1, size / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const jpeg = canvas.toDataURL('image/jpeg', 0.75).split(',')[1];
      if (jpeg.length <= 28000) return jpeg;
    }
    throw new Error('This photo could not be resized. Choose a smaller image.');
  } finally {
    image.close();
  }
}

application.addEventListener('input', (event) => {
  const key = Object.keys(fleetInputs).find((name) => fleetInputs[name] === event.target.id);
  if (key) {
    fleetFilters[key] = event.target.value;
    applyFleetFilters();
  }
  if (event.target.form?.id === 'move' && ['trolley', 'destination'].includes(event.target.name))
    updateMovementRoute(event.target.form);
});
application.addEventListener('change', (event) => {
  if (['import-file', 'import-map'].includes(event.target.form?.getAttribute('id')))
    invalidateMasterImport();
  if (event.target.name === 'id') updateMasterFields(event.target.form);
});

async function exportMovements() {
  const fields = [
    'id',
    'trolley',
    'source',
    'destination',
    'state',
    'product',
    'batch',
    'qty',
    'created',
    'received',
    'return_due',
    'exception_reason',
    'decision_reason',
  ];
  const csvCell = (value) =>
    '"' +
    String(value ?? '')
      .replace(/^[\s]*[=+@-]/, "'$&")
      .replace(/"/g, '""') +
    '"';
  const rows = [fields.join(',')];
  let cursor = null;
  do {
    const page = await api(`history?limit=100${cursor ? '&before=' + cursor : ''}`);
    rows.push(
      ...page.items.map((record) => fields.map((field) => csvCell(record[field])).join(',')),
    );
    cursor = page.nextCursor;
  } while (cursor);
  const url = URL.createObjectURL(new Blob([rows.join('\r\n')], { type: 'text/csv' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'trolley-movements.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function startCamera() {
  const video = document.getElementById('scan-video');
  const status = document.getElementById('scan-status');
  scanner = new QrScanner(
    video,
    (value) => {
      const trolley = findTrolley(value);
      if (!trolley) {
        status.textContent = 'QR value does not match a registered trolley or bin.';
        return false;
      }
      const form = document.getElementById('move');
      if (!form) {
        document.getElementById('scan-lookup').elements.trolley.value = trolley.id;
        showDetails(trolley);
        status.textContent = `Scanned ${trolley.id}.`;
        document.getElementById('stop-camera').hidden = true;
        return true;
      }
      form.elements.trolley.value = trolley.id;
      form.elements.product.value = trolley.product || '';
      form.elements.qty.value = trolley.qty;
      form.elements.batch.value = trolley.batch || 'EMPTY';
      updateMovementRoute(form);
      status.textContent = `Scanned ${trolley.id}. Check the load and destination before recording departure.`;
      document.getElementById('stop-camera').hidden = true;
      return true;
    },
    (message) => {
      status.textContent = message;
      document.getElementById('stop-camera').hidden = true;
    },
  );
  status.textContent = 'Allow camera access, then point at the trolley QR label.';
  document.getElementById('stop-camera').hidden = false;
  try {
    await scanner.start();
  } catch (error) {
    stopCamera();
    status.textContent = error.message || 'Camera could not open. Use manual input.';
  }
}

application.addEventListener('click', async (event) => {
  const button = event.target.closest('button');
  if (!button || mutationPending) return;
  try {
    if (button.dataset.page) {
      readerSecret = null;
      if (button.dataset.page !== 'import') clearMasterImport();
      selectedTrolleyId = null;
      fleetFilters = {};
      currentPage = button.dataset.page;
      await refresh();
    } else if (button.hasAttribute('data-trolley-detail')) {
      showDetails(findTrolley(button.dataset.trolleyDetail));
    } else if (button.hasAttribute('data-close-detail')) {
      selectedTrolleyId = null;
      const details = document.getElementById('trolley-details');
      details.replaceChildren();
      if (currentPage === 'scan') document.getElementById('scan-lookup').elements.trolley.focus();
      else document.getElementById('search').focus();
    } else if (button.hasAttribute('data-clear-fleet')) {
      fleetFilters = {};
      applyFleetFilters();
    } else if (button.id === 'refresh') await refresh();
    else if (button.id === 'logout') {
      await api('logout', {});
      showLogin();
    } else if (button.id === 'start-camera') {
      button.disabled = true;
      await startCamera();
    } else if (button.id === 'stop-camera') stopCamera();
    else if (button.id === 'hide-secret') {
      readerSecret = null;
      render();
    } else if (button.dataset.more) {
      mutationPending = true;
      const key = button.dataset.more === 'history' ? 'historyPage' : 'auditPage';
      const next = await api(`${button.dataset.more}?before=${state[key].nextCursor}`);
      state[key] = { items: [...state[key].items, ...next.items], nextCursor: next.nextCursor };
      render();
    } else if (button.dataset.readerRotate || button.dataset.readerDisable) {
      mutationPending = true;
      button.disabled = true;
      if (
        !window.confirm(
          'This change immediately invalidates the current reader credential. Continue?',
        )
      )
        return;
      if (button.dataset.readerRotate)
        readerSecret = await api('readers/rotate', { id: button.dataset.readerRotate });
      else await api('readers/deactivate', { id: button.dataset.readerDisable });
      await refresh();
    } else if (button.dataset.action || button.dataset.deactivate) {
      mutationPending = true;
      button.disabled = true;
      if (button.dataset.deactivate) {
        if (!window.confirm('Deactivate this user and end all their sessions?')) return;
        await api('users/deactivate', { id: Number(button.dataset.deactivate) });
      } else {
        let reason = '';
        const movement = (state.activeMovements || state.movements).find(
          (record) => record.id === Number(button.dataset.id),
        );
        if (
          button.dataset.action === 'approve' &&
          JSON.parse(movement.policy_flags || '[]').length
        ) {
          reason =
            window.prompt('Why is this policy exception approved? Enter at least 10 characters.') ||
            '';
          if (!reason) return;
        }
        await api(`movements/${button.dataset.id}/${button.dataset.action}`, { reason });
      }
      notify('Record updated');
      await refresh();
    } else if (button.dataset.export) {
      mutationPending = true;
      button.disabled = true;
      await exportMovements();
    }
  } catch (error) {
    if (error.status === 401) showLogin();
    notify(error.message);
  } finally {
    mutationPending = false;
    button.disabled = false;
  }
});

refresh().catch((error) => {
  if (error.status === 401) showLogin();
  else {
    showLogin();
    notify('Cannot reach the server. Check the connection and try signing in.');
  }
});
// Preserve unsaved form input. A dashboard with its applied filters can refresh.
setInterval(async () => {
  const activeForm = application.querySelector('form');
  const dashboardUnchanged =
    activeForm?.getAttribute('id') === 'dashboard-filter' &&
    activeForm.elements.date.value === (dashboardFilter.date || '') &&
    activeForm.elements.movementType.value === (dashboardFilter.movementType || '');
  if (
    !state ||
    mutationPending ||
    scanner ||
    (activeForm && !dashboardUnchanged) ||
    application.contains(document.activeElement) ||
    currentPage === 'history' ||
    currentPage === 'audit'
  )
    return;
  try {
    await refresh();
  } catch (error) {
    if (error.status !== 401) notify('Refresh failed. Displayed data may be out of date.');
  }
}, 15000);

window.addEventListener('pagehide', stopCamera);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
});

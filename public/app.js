import { prepareAssets, board, matches, checklist } from './operations.js';
import { escapeHtml as escape } from './ui.js';
let selected = '';
let generation = 0;
import { QrScanner } from './scanner.js';
import { api } from './api.js';
import { loginView, workspaceView, fleetTable } from './views.js';

const application = document.getElementById('app');
let state = null;
let currentPage = 'dashboard';
let mutationPending = false;
let scanner = null;
let readerSecret = null;

function setPending(value) {
  mutationPending = value;
  for (const button of application.querySelectorAll('nav [data-page]')) button.disabled = value;
}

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
  generation++;
  selected = '';
  currentPage = 'dashboard';
  stopCamera();
  readerSecret = null;
  state = null;
  application.innerHTML = loginView();
}
function render() {
  stopCamera();
  state.selected = selected;
  state.readerSecret = readerSecret;
  application.innerHTML = workspaceView(state, currentPage);
  if (currentPage === 'movement' && selected) {
    document.getElementById('move').elements.trolley.value = selected;
    updateLoad(true);
  }
  if (document.getElementById('search')) filterFleet();
  const nav = application.querySelector('nav [aria-current]');
  if (nav && innerWidth <= 850) nav.parentElement.scrollLeft = nav.offsetLeft - 12;
}
async function refresh() {
  const request = ++generation;
  try {
    const updatedState = await api('state');
    updatedState.trolleys = prepareAssets(updatedState);
    if (currentPage === 'scan' && selected)
      updatedState.timeline = (
        await api('history?limit=5&trolley=' + encodeURIComponent(selected))
      ).items;
    if (currentPage === 'reports') updatedState.pm = await api('reports/pm');
    if (['users', 'policies'].includes(currentPage) && updatedState.user.role === 'Admin')
      updatedState.accounts = await api('users');
    if (currentPage === 'policies' && ['Admin', 'Supervisor'].includes(updatedState.user.role))
      updatedState.policy = await api('policies');
    if (currentPage === 'readers' && updatedState.user.role === 'Admin')
      updatedState.readerData = await api('readers');
    if (currentPage === 'history') updatedState.historyPage = await api('history');
    if (currentPage === 'audit' && ['Admin', 'Supervisor'].includes(updatedState.user.role))
      updatedState.auditPage = await api('audit');
    if (currentPage === 'reports') updatedState.report = await api('reports/summary');
    if (request !== generation) return;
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
  };
  const signature = JSON.stringify(payload);
  if (form.dataset.signature !== signature) {
    form.dataset.signature = signature;
    form.dataset.requestKey = crypto.randomUUID();
  }
  const saved = await api('movements', { ...payload, key: form.dataset.requestKey });
  selected = trolley.id;
  currentPage = saved.state === 'Pending' ? 'approvals' : 'inbound';
}

async function photoData(file) {
  if (!file.size) return '';
  if (file.size > 12000000 || !['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
    throw new Error('Choose a JPEG, PNG or WebP file up to 12 MB.');
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  try {
    for (const size of [640, 480, 320, 200]) {
      const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const encoded = canvas.toDataURL('image/jpeg', 0.7).split(',')[1];
      if (encoded.length <= 27304) return encoded;
    }
    throw new Error('Choose a smaller photo.');
  } finally {
    bitmap.close();
  }
}
application.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (mutationPending) return;
  const form = event.target;
  // Named form controls such as 'id' can shadow DOM properties.
  const formId = form.getAttribute('id');
  const submit = form.querySelector('button[type=submit]');
  const errorLabel = form.querySelector('.error');
  setPending(true);
  submit.disabled = true;
  errorLabel.textContent = '';
  try {
    const input = Object.fromEntries(new FormData(form));
    if (formId === 'login') {
      await api('login', input);
      await refresh();
      return;
    }
    if (formId === 'report-filter') {
      state.report = await api(
        `reports/summary?from=${new Date(input.from).getTime()}&to=${new Date(input.to).getTime()}`,
      );
      render();
      return;
    }
    if (formId === 'lookup') {
      selected = (await api('scan?code=' + encodeURIComponent(input.code.trim()))).id;
      await refresh();
      return;
    }
    if (formId === 'pm') {
      state.pm = await api('reports/pm?month=' + encodeURIComponent(input.month));
      render();
      return;
    }
    if (formId === 'inspect' || formId === 'job' || formId === 'work') {
      if (input.photo) input.photo = await photoData(input.photo);
      if (input.job) input.job = Number(input.job);
      if (input.days) input.days = Number(input.days);
      await api('operations', input);
      selected = '';
      if (input.action === 'inspect') {
        const failed = ['body', 'wheels', 'frame', 'clean', 'brake', 'slots'].some(
          (key) => input[key] === 'NG',
        );
        if (
          failed ||
          (input.label === 'NG' && !state.trolleys.find((t) => t.id === input.trolley)?.active)
        )
          currentPage = 'jobs';
      }
    } else if (formId.startsWith('receipt-')) {
      if (input.counted !== undefined) input.counted = Number(input.counted);
      if (input.expected) input.expected = new Date(input.expected).getTime();
      await api('movements/' + formId.slice(8) + '/' + input.action, input);
    } else if (formId === 'move') await submitMovement(form, input);
    else if (formId.startsWith('policy-')) {
      const kind = formId.replace('policy-', '');
      if (kind === 'settings') {
        input.transit_limit = Number(input.transit_limit);
        input.tolerance = Number(input.tolerance);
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
      if (formId === 'locations') {
        input.minimum = Number(input.minimum);
        input.external = form.elements.external.checked;
      }
      if (input.maxKg) input.maxKg = Number(input.maxKg);
      if (formId === 'trolleys') input.capacity = Number(input.capacity);
      if (input.days) input.days = Number(input.days);
      await api(formId, input);
      if (formId === 'trolleys') {
        currentPage = 'checks';
        selected = input.id.trim();
      }
    }
    notify('Saved successfully');
    await refresh();
  } catch (error) {
    if (error.status === 401 && formId !== 'login') showLogin();
    else errorLabel.textContent = error.message;
  } finally {
    setPending(false);
    submit.disabled = false;
  }
});

let previewTimer;
let previewVersion = 0;
function previewRules(form, t) {
  clearTimeout(previewTimer);
  const version = ++previewVersion;
  const message = document.getElementById('rule-preview');
  message.hidden = true;
  if (!t || !form.checkValidity()) return;
  previewTimer = setTimeout(async () => {
    const input = Object.fromEntries(new FormData(form));
    try {
      const result = await api('movements/check', {
        ...input,
        version: t.version,
        qty: Number(input.qty),
        expected: new Date(input.expected).getTime(),
      });
      if (version !== previewVersion || !form.isConnected) return;
      const warnings = [...result.flags];
      if (result.requiresQuality) warnings.push('Quality release required');
      if (result.external) warnings.push('Outside plant');
      message.textContent = warnings.length
        ? 'Approval required · ' + warnings.join(' · ')
        : 'Plant checks passed';
      message.className = warnings.length ? 'amber' : 'green';
    } catch (error) {
      if (version !== previewVersion || !form.isConnected) return;
      if (error.status === 401) {
        showLogin();
        return;
      }
      message.textContent = error.message;
      message.className = 'red';
    }
    message.hidden = false;
  }, 300);
}

function updateLoad(fill) {
  const form = document.getElementById('move');
  if (!form) return;
  const fields = form.elements;
  const t = state.trolleys.find((t) => t.id === fields.trolley.value.trim());
  const info = document.getElementById('load-info');
  info.hidden = !t;
  fields.qty.removeAttribute('max');
  form.querySelector('[type=submit]').disabled = false;
  if (!t) {
    previewRules(form, null);
    return;
  }
  if (fill) {
    fields.product.value = t.product || '';
    fields.batch.value = t.batch || 'EMPTY';
    fields.qty.value = t.qty;
  }
  const qty = Number(fields.qty.value);
  const warning =
    qty > t.capacity ? 'Over capacity' : qty > t.capacity * 0.9 ? 'Check the load is secure' : '';
  const ready = ['Available', 'In Use', 'Outside Plant'].includes(t.stage);
  fields.qty.max = t.capacity;
  previewRules(form, t);
  info.innerHTML = `<b>${escape(t.area)} · ${escape(t.stage)}</b><small>${qty} / ${t.capacity} ${escape(t.unit)} · ${Math.round((qty / t.capacity) * 100)}%</small><progress value="${Math.min(t.capacity, Math.max(0, qty))}" max="${t.capacity}"></progress><small>${warning}</small>`;
  form.querySelector('[type=submit]').disabled = !ready || qty > t.capacity;
}
function filterFleet() {
  const search = document.getElementById('search');
  if (!search) return;
  const area = document.getElementById('area').value;
  const type = document.getElementById('type').value;
  const list = state.trolleys.filter(
    (t) =>
      (!area || t.location === area) &&
      (!type || type === t.type) &&
      matches(state, t, search.value),
  );
  const target = document.getElementById('board') || document.getElementById('fleet');
  target.innerHTML = list.length
    ? target.id === 'board'
      ? board(state, list)
      : fleetTable(state, list)
    : '<div class="empty">No matching assets</div>';
}
application.addEventListener('input', ({ target }) => {
  if (target.name === 'counted') {
    const field = target.form.elements.judgement;
    const sent = Number(target.defaultValue);
    const delta = Math.abs(Number(target.value) - sent);
    field.value =
      delta === 0
        ? 'Accept'
        : delta * 100 > sent * state.limits.tolerance + 1e-8
          ? 'Hold'
          : 'Deviation';
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }
  if (target.id === 'quick') {
    const results = document.getElementById('results');
    results.hidden = !target.value.trim();
    results.innerHTML =
      state.trolleys
        .filter((t) => matches(state, t, target.value))
        .slice(0, 7)
        .map(
          (t) =>
            `<button data-page="scan" data-asset="${escape(t.id)}"><b>${escape(t.id)}</b> · ${escape(t.area)} · ${escape(t.stage)}</button>`,
        )
        .join('') || '<p>No matching assets</p>';
  }
  if (['area', 'type', 'search'].includes(target.id)) filterFleet();
  if (target.form?.getAttribute('id') === 'move') updateLoad(target.name === 'trolley');
});
application.addEventListener('change', ({ target }) => {
  if (target.name === 'judgement') {
    for (const key of ['note', 'issue', 'expected', 'spare']) {
      const field = target.form.elements[key];
      if (!field) continue;
      field.required = ['note', 'issue'].includes(key)
        ? target.value !== 'Accept'
        : key === 'expected'
          ? target.value === 'Reject'
          : target.value === 'Asset fault';
      field.parentElement.hidden = !field.required;
    }
  }
  if (target.name === 'trolley' && target.closest('#inspect'))
    document.getElementById('criteria').innerHTML = checklist(
      state.trolleys.find((t) => t.id === target.value),
    );
});
document.addEventListener('click', ({ target }) => {
  const results = document.getElementById('results');
  if (results && !target.closest('.quick')) results.hidden = true;
});
application.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') document.getElementById('results')?.setAttribute('hidden', '');
  if (event.target.id === 'quick' && event.key === 'Enter')
    document.querySelector('#results:not([hidden]) button')?.click();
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
    'exception_reason',
    'decision_reason',
    'judgement',
    'receipt_note',
    'receipt_issue',
    'counted',
    'spare',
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
  stopCamera();
  scanner = new QrScanner(
    video,
    (value) => {
      if (currentPage === 'scan') {
        const form = document.getElementById('lookup');
        form.elements.code.value = value;
        form.requestSubmit();
        return true;
      }
      const trolley = state.trolleys.find((record) => record.id === value.trim());
      if (!trolley) {
        status.textContent = 'QR value does not match a registered trolley.';
        return false;
      }
      const form = document.getElementById('move');
      form.elements.trolley.value = trolley.id;
      form.elements.product.value = trolley.product || '';
      form.elements.qty.value = trolley.qty;
      form.elements.batch.value = trolley.batch || 'EMPTY';
      updateLoad(false);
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
    if (button.id === 'menu') {
      const nav = document.getElementById('navigation');
      button.setAttribute('aria-expanded', String(nav.classList.toggle('expanded')));
    } else if (button.id === 'unload') {
      if (!window.confirm('Has the entire load been removed?')) return;
      setPending(true);
      await api('operations', {
        action: 'unload',
        trolley: selected,
        version: Number(button.dataset.version),
      });
      await refresh();
    } else if (button.id === 'reveal') {
      const field = document.getElementById('password');
      field.type = field.type === 'password' ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(field.type === 'text'));
      button.setAttribute('aria-label', field.type === 'text' ? 'Hide password' : 'Show password');
    } else if (button.id === 'print') window.print();
    else if (button.id === 'close-work') document.getElementById('work-dialog').close();
    else if (button.dataset.job) {
      const { step, asset, job } = button.dataset;
      if (['finish', 'reopen'].includes(step)) {
        const form = document.getElementById('work');
        form.reset();
        form.elements.job.value = job;
        form.elements.action.value = step;
        form.elements.trolley.value = asset;
        document.getElementById('work-title').textContent =
          step === 'finish' ? 'Repair and test results' : 'Reason for reopening';
        document.getElementById('work-dialog').showModal();
        return;
      }
      if (
        step === 'accept' &&
        !window.confirm('Have you verified the work and confirmed the asset is safe?')
      )
        return;
      setPending(true);
      await api('operations', { action: step, trolley: asset, job: Number(job) });
      await refresh();
    } else if (button.dataset.page) {
      selected = button.dataset.asset || '';
      window.scrollTo(0, 0);
      readerSecret = null;
      currentPage = button.dataset.page;
      await refresh();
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
      setPending(true);
      const key = button.dataset.more === 'history' ? 'historyPage' : 'auditPage';
      const next = await api(`${button.dataset.more}?before=${state[key].nextCursor}`);
      state[key] = { items: [...state[key].items, ...next.items], nextCursor: next.nextCursor };
      render();
    } else if (button.dataset.readerRotate || button.dataset.readerDisable) {
      setPending(true);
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
      setPending(true);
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
      setPending(true);
      button.disabled = true;
      await exportMovements();
    }
  } catch (error) {
    if (error.status === 401) showLogin();
    notify(error.message);
  } finally {
    setPending(false);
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
// Never redraw a page with an active form or destroy an operator's unsaved input.
setInterval(async () => {
  if (
    !state ||
    mutationPending ||
    scanner ||
    application.querySelector('form') ||
    application.querySelector('nav.expanded') ||
    application.querySelector('#quick')?.value ||
    application.querySelector('#search') ||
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

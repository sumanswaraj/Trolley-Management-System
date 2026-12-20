import {
  clearMasterImport,
  invalidateMasterImport,
  submitMasterImport,
  csvTemplate,
} from './master-import.js';
import { paginate } from './ui.js';
import { prepareAssets, board, matches, checklist } from './operations.js';
import { escapeHtml as escape } from './ui.js';
let departureDraft = null;
const chartSelections = new Map();
let pageIndex = 0,
  cursors = [],
  filters = {},
  reportKind = 'daily',
  revision = null,
  returning = false;
function resetPages() {
  chartSelections.clear();
  pageIndex = 0;
  cursors = [];
  filters = {};
  reportKind = 'daily';
  revision = null;
  returning = false;
  clearMasterImport();
}
let selected = '';
let generation = 0;
import { QrScanner } from './scanner.js';
import { api, labelUrl } from './api.js';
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
  departureDraft = null;
  resetPages();
  generation++;
  selected = '';
  currentPage = 'dashboard';
  stopCamera();
  readerSecret = null;
  state = null;
  application.innerHTML = loginView();
}
function bindChart(chart, field, show) {
  const items = Array.from(chart.querySelectorAll(`[data-${field}]`));
  const pinned = () => chartSelections.get(field);
  function display(value) {
    for (const item of items) {
      const id = item.dataset[field];
      item.classList.toggle('highlight', id === value);
      if (item.matches('button')) item.setAttribute('aria-pressed', String(id === pinned()));
    }
    show(items.find((item) => item.matches('button') && item.dataset[field] === value));
  }
  for (const item of items) {
    const id = item.dataset[field];
    item.addEventListener('pointerenter', (event) => {
      if (event.pointerType !== 'touch') display(id);
    });
    item.addEventListener('pointerleave', () => display(pinned()));
    item.addEventListener('focus', () => {
      if (item.matches(':focus-visible')) display(id);
    });
    item.addEventListener('blur', () => display(pinned()));
    item.addEventListener('click', () => {
      if (pinned() === id) chartSelections.delete(field);
      else chartSelections.set(field, id);
      display(pinned());
    });
  }
  chart.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      chartSelections.delete(field);
      display();
    }
  });
  display(pinned());
}
function bindOverview() {
  const chart = application.querySelector('.distribution');
  const total = chart.querySelector('.ring strong');
  const label = chart.querySelector('.ring span');
  const count = total.textContent;
  bindChart(chart, 'slice', (key) => {
    total.textContent = key?.querySelector('b').textContent ?? count;
    label.textContent = key?.querySelector('span').textContent ?? 'Assets';
  });
  const bars = application.querySelector('.bar-chart');
  const summary = bars.nextElementSibling;
  const legend = Array.from(summary.children);
  bindChart(bars, 'day', (key) => {
    if (key) summary.textContent = key.getAttribute('aria-label');
    else summary.replaceChildren(...legend);
  });
}
function departureAsset(form) {
  return state.trolleys.find((t) => t.id === form.elements.trolley.value.trim());
}
function saveDraft(form) {
  const fields = Object.fromEntries(new FormData(form));
  const trolley = fields.trolley.trim();
  const original =
    departureDraft?.trolley === trolley ? departureDraft.original : departureAsset(form);
  departureDraft = {
    fields,
    trolley,
    original,
    revision,
    returning,
    requestKey: form.dataset.requestKey,
    signature: form.dataset.signature,
  };
  document.getElementById('discard-draft').hidden = false;
}
function restoreDraft() {
  const form = document.getElementById('move');
  const draft = departureDraft;
  for (const [name, value] of Object.entries(draft.fields)) {
    const field = form.elements[name];
    if (field.type === 'checkbox') field.checked = true;
    else field.value = value;
  }
  if (draft.requestKey) {
    form.dataset.requestKey = draft.requestKey;
    form.dataset.signature = draft.signature;
  }
  revision = draft.revision;
  returning = draft.returning;
  document.getElementById('discard-draft').hidden = false;
  updateLoad(false);
}
function reviewRequired(form, t) {
  const panel = document.getElementById('draft-conflict');
  const before = departureDraft?.original;
  const changed =
    before &&
    departureDraft.trolley === form.elements.trolley.value.trim() &&
    (before.version !== t?.version ||
      before.stage !== t?.stage ||
      before.location !== t?.location ||
      before.qty !== t?.qty ||
      before.product !== t?.product ||
      before.batch !== t?.batch);
  panel.hidden = !changed;
  if (changed) {
    const describe = (asset) =>
      `${asset.area} · ${asset.stage} · ${asset.product || 'Empty'} ${asset.batch || ''} · ${asset.qty} / ${asset.capacity} ${asset.unit}`;
    panel.querySelector('p').textContent = t
      ? `${t.id} changed since you started. Your entries are still here. Review the current record before submitting. Previously ${describe(before)}. Now ${describe(t)}.`
      : 'This asset is no longer available. Check the asset ID.';
    panel.querySelector('button').hidden = !t;
  }
  return !!changed;
}
function discardDraft() {
  if (departureDraft && !window.confirm('Discard the current departure draft?')) return false;
  departureDraft = null;
  revision = null;
  returning = false;
  return true;
}
function render() {
  const previousPage = application.querySelector('.content')?.dataset.view;
  const previousTitle = application.querySelector('.content h1')?.textContent;
  const refreshFocused = document.activeElement?.id === 'refresh';
  stopCamera();
  if (currentPage === 'movement' && departureDraft?.fields.station) {
    filters.station = departureDraft.fields.station;
    selected = departureDraft.trolley;
  }
  state.selected = selected;
  state.readerSecret = readerSecret;
  const scroll = document.getElementById('navigation')?.scrollTop || 0;
  Object.assign(state, { pageIndex, filters, reportKind });
  application.innerHTML = workspaceView(state, currentPage);
  if (currentPage === 'dashboard') bindOverview();
  document.getElementById('navigation').scrollTop = scroll;
  const theme = document.getElementById('theme');
  if (theme) theme.value = themeChoice;
  for (const select of application.querySelectorAll('#history-filter select'))
    select.value = filters[select.name] || '';
  if (currentPage === 'movement' && departureDraft) restoreDraft();
  else if (currentPage === 'movement' && selected) {
    document.getElementById('move').elements.trolley.value = selected;
    updateLoad(true);
    const fields = document.getElementById('move').elements;
    if (revision) {
      for (const key of ['destination', 'product', 'batch', 'qty', 'movement_type', 'remarks'])
        fields[key].value = revision[key] ?? (key === 'movement_type' ? 'Transfer' : '');
      updateLoad(false);
    }
    if (returning) {
      fields.destination.value = state.trolleys.find((t) => t.id === selected).home;
      fields.movement_type.value = 'Return';
      updateLoad(false);
    }
  }
  if (document.getElementById('search')) {
    if (filters.location) document.getElementById('area').value = filters.location;
    if (filters.product) document.getElementById('search').value = filters.product;
    filterFleet();
  }
  if (
    previousPage !== currentPage ||
    (currentPage === 'locations' &&
      previousTitle !== application.querySelector('.content h1')?.textContent)
  ) {
    const title = application.querySelector('.content h1');
    if (title) {
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  } else if (refreshFocused) document.getElementById('refresh')?.focus({ preventScroll: true });
  if (currentPage === 'station')
    document.querySelector('#lookup [name=code]').focus({ preventScroll: true });
  const nav = application.querySelector('nav [aria-current]');
  if (nav && innerWidth <= 850) nav.parentElement.scrollLeft = nav.offsetLeft - 12;
}
async function refresh(background = false) {
  const request = ++generation;
  try {
    const updatedState = await api('state');
    updatedState.trolleys = prepareAssets(updatedState);
    if (currentPage === 'scan' && selected)
      updatedState.timeline = (
        await api('history?limit=5&trolley=' + encodeURIComponent(selected))
      ).items;
    if (currentPage === 'scan' && selected)
      updatedState.assetPhoto = await api('asset-photo?id=' + encodeURIComponent(selected));
    if (currentPage === 'dashboard') updatedState.timings = await api('reports/summary');
    if (currentPage === 'overdue' || currentPage === 'dashboard')
      updatedState.deadlines = await api('deadlines');
    if (['users', 'policies'].includes(currentPage) && updatedState.user.role === 'Admin')
      updatedState.accounts = await api('users');
    if (
      currentPage === 'policies' &&
      ['Admin', 'Plant Manager', 'Supervisor'].includes(updatedState.user.role)
    )
      updatedState.policy = await api('policies');
    if (currentPage === 'readers' && updatedState.user.role === 'Admin')
      updatedState.readerData = await api('readers');
    if (['history', 'audit'].includes(currentPage)) {
      const params = new URLSearchParams({ ...filters, limit: 10 });
      if (cursors[pageIndex]) params.set('before', cursors[pageIndex]);
      updatedState[currentPage + 'Page'] = await api(currentPage + '?' + params);
    }
    if (['analytics', 'reports'].includes(currentPage)) {
      if (currentPage === 'analytics') reportKind = 'analytics';
      updatedState.pm = await api('reports/pm?month=' + (filters.month || ''));
      updatedState.report = await api('reports/summary?' + new URLSearchParams(filters));
      const { from, to } = updatedState.report;
      updatedState.reportData = await api(
        'reports/data?' +
          new URLSearchParams({
            kind: reportKind,
            from,
            to,
            movementType: filters.movementType || '',
            month: updatedState.pm.month,
          }),
      );
    }
    if (request !== generation || (background && application.contains(document.activeElement)))
      return;
    if (state && state.user.id !== updatedState.user.id) {
      departureDraft = null;
      readerSecret = null;
      selected = '';
      resetPages();
      currentPage = 'dashboard';
    }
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
  if (reviewRequired(form, trolley)) throw new Error('Review the updated asset before submitting.');
  const payload = {
    ...input,
    ...movementExtras(input),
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
  saveDraft(form);
  const saved = await api('movements', { ...payload, key: form.dataset.requestKey });
  departureDraft = null;
  if (input.station) {
    continueStation(input.station, {
      id: trolley.id,
      movement: saved.id,
      status: saved.state === 'Pending' ? 'Awaiting approval' : 'Departed',
      route: saved.source + ' → ' + saved.destination,
    });
    return;
  }
  resetPages();
  selected = trolley.id;
  currentPage =
    saved.state === 'Pending' ? 'approvals' : saved.state === 'Received' ? 'scan' : 'inbound';
}

function continueStation(station, last) {
  resetPages();
  selected = '';
  currentPage = 'station';
  filters = { station, last };
}

async function stationScan(code) {
  const station = filters.station;
  const query = new URLSearchParams({ code });
  if (station) query.set('station', station);
  const match = await api('scan?' + query);
  if (match.kind === 'location') {
    if (station && station !== match.id)
      throw new Error('Choose Change station before scanning a different location.');
    continueStation(match.id);
  } else {
    if (!station) throw new Error('Scan the location QR before the trolley.');
    if (match.action === 'depart' && !discardDraft()) return;
    selected = match.id;
    filters = { station, receiptId: match.movement };
    currentPage = match.action === 'receive' ? 'inbound' : 'movement';
  }
  await refresh();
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
    if (formId === 'users' && input.role === 'Admin') {
      if (
        !window.confirm(
          `Grant administrator access to ${input.name} (${input.username})? They will be able to manage users, rules and reader credentials.`,
        )
      )
        return;
      input.confirmAdmin = true;
    }
    if (formId === 'login') {
      await api('login', input);
      await refresh();
      return;
    }
    if (formId.startsWith('import-')) {
      await submitMasterImport(formId, input);
      if (formId === 'import-apply') await refresh();
      else render();
      document
        .getElementById(formId === 'import-file' ? 'import-map' : 'import-review')
        ?.scrollIntoView({ block: 'center' });
      return;
    }
    if (['report-filter', 'history-filter', 'pm'].includes(formId)) {
      const params = Object.fromEntries(Object.entries(input).filter(([, v]) => v));
      for (const key of ['from', 'to'])
        if (params[key]) params[key] = new Date(params[key]).getTime();
      if (formId === 'report-filter') params.movementType = input.movementType;
      const previous = filters;
      filters = formId === 'history-filter' ? params : { ...filters, ...params };
      pageIndex = 0;
      cursors = [];
      try {
        await refresh();
      } catch (error) {
        filters = previous;
        throw error;
      }
      return;
    }
    if (['inspections', 'service-status'].includes(formId)) {
      await api(formId === 'inspections' ? 'inspections' : 'trolleys/status', {
        ...input,
        version: Number(input.version),
      });
      await refresh();
      notify('Saved');
      return;
    }
    if (formId === 'edit-asset') {
      await api('masters/edit', {
        ...input,
        version: Number(input.version),
        capacity: Number(input.capacity),
        photo: await photoData(input.photo),
        deactivate: !!input.deactivate,
      });
      await refresh();
      notify('Asset saved');
      return;
    }
    if (['raise', 'verify'].includes(formId)) {
      const result = await api('follow-up', { action: formId, ...input });
      await refresh();
      notify(
        formId === 'raise'
          ? 'Alert raised'
          : result.matched
            ? 'Product and batch match'
            : 'Mismatch sent for review',
      );
      return;
    }
    if (formId === 'lookup' && currentPage === 'station') {
      await stationScan(input.code.trim());
      return;
    }
    if (formId === 'lookup') {
      const match = await api('scan?code=' + encodeURIComponent(input.code.trim()));
      if (match.kind === 'location') {
        resetPages();
        selected = '';
        filters.location = match.id;
        currentPage = 'locations';
      } else selected = match.id;
      await refresh();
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
      if (input.station) {
        const move = state.activeMovements.find((m) => String(m.id) === formId.slice(8));
        continueStation(input.station, {
          id: move.trolley,
          movement: move.id,
          status: 'Receipt · ' + input.judgement,
          route: move.source + ' → ' + move.destination,
        });
      }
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
      for (const field of ['bays', 'holding_minutes', 'packaging_qty'])
        if (input[field]) input[field] = Number(input[field]);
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
    else {
      errorLabel.textContent = error.message;
      if (formId === 'lookup') form.elements.code.select();
    }
  } finally {
    setPending(false);
    submit.disabled = false;
  }
});

function movementExtras(input) {
  return {
    returnDue: input.returnDue ? new Date(input.returnDue).getTime() : null,
    completed: !!input.completed,
    revision: revision?.id,
  };
}
let previewTimer;
let previewVersion = 0;
function previewRules(form, t) {
  clearTimeout(previewTimer);
  const version = ++previewVersion;
  const message = document.getElementById('rule-preview');
  message.hidden = true;
  if (!t || !form.checkValidity() || form.dataset.readonly) return;
  previewTimer = setTimeout(async () => {
    const input = Object.fromEntries(new FormData(form));
    try {
      const result = await api('movements/check', {
        ...input,
        ...movementExtras(input),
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
  const outside =
    state.locations.find((l) => l.id === fields.destination.value)?.external &&
    !state.locations.find((l) => l.id === t?.location)?.external;
  const invalidReturn = !outside && !!fields.returnDue.value;
  document.getElementById('return-time').hidden = !outside && !invalidReturn;
  fields.returnDue.setCustomValidity(
    invalidReturn ? 'Clear the return time or choose an outside delivery.' : '',
  );
  const info = document.getElementById('load-info');
  info.hidden = !t;
  fields.qty.removeAttribute('max');
  const conflict = reviewRequired(form, t);
  form.querySelector('[type=submit]').disabled = conflict || !!form.dataset.readonly;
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
  previewRules(form, conflict ? null : t);
  info.innerHTML = `<b>${escape(t.area)} · ${escape(t.stage)}</b><small>${qty} / ${t.capacity} ${escape(t.unit)} · ${Math.round((qty / t.capacity) * 100)}%</small><progress value="${Math.min(t.capacity, Math.max(0, qty))}" max="${t.capacity}"></progress><small>${warning}</small>`;
  form.querySelector('[type=submit]').disabled =
    !!form.dataset.readonly || conflict || !ready || qty > t.capacity;
}
function filterFleet() {
  const search = document.getElementById('search');
  if (!search) return;
  const area = document.getElementById('area').value;
  const type = document.getElementById('type').value;
  const stage = document.getElementById('stage').value,
    group = document.getElementById('group').value;
  const list = state.trolleys.filter(
    (t) =>
      (!stage || t.stage === stage) &&
      (!group || state.locations.find((l) => l.id === t.location)?.area === group) &&
      (!area || (t.location === area && t.move?.state !== 'In Transit')) &&
      (!type || type === t.type) &&
      matches(state, t, search.value),
  );
  const target = document.getElementById('board') || document.getElementById('fleet');
  const { items, controls } = paginate({ pageIndex }, list);
  target.innerHTML = list.length
    ? target.id === 'board'
      ? board(state, list)
      : fleetTable(state, items) + controls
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
  if (['area', 'type', 'search', 'group', 'stage'].includes(target.id)) {
    pageIndex = 0;
    filterFleet();
  }
  if (target.closest('#import-map,#import-file')) invalidateMasterImport();
  if (target.form?.getAttribute('id') === 'move') {
    updateLoad(target.name === 'trolley');
    saveDraft(target.form);
  }
});
application.addEventListener('change', ({ target }) => {
  if (target.name === 'role' && target.closest('#users'))
    document.getElementById('admin-warning').hidden = target.value !== 'Admin';
  if (target.id === 'theme') {
    themeChoice = target.value;
    applyTheme();
    try {
      localStorage.setItem('plant.theme', themeChoice);
    } catch {}
  }
  if (target.id === 'report-kind') {
    reportKind = target.value;
    pageIndex = 0;
    refresh().catch((error) => notify(error.message));
  }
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
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
function showLabel(kind, id) {
  const item = state[kind].find((row) => row.id === id);
  const place = kind === 'locations';
  const dialog = document.createElement('dialog');
  dialog.id = 'label-dialog';
  dialog.setAttribute('aria-labelledby', 'label-title');
  dialog.innerHTML = `<div class="row"><h3 id="label-title">QR label</h3><button class="btn" id="close-label">Close</button></div>
    <div class="qr-sheet">
      <b>${place ? 'Location' : escape(item.kind || 'Trolley')}</b>
      <img width="240" height="240" alt="QR code for ${escape(id)}">
      <strong>${escape(id)}</strong>
      <span>${escape(place ? item.name : item.type)}</span>
    </div>
    <p role="status">Generating label…</p>
    <div class="actions" hidden><a class="btn">Download SVG</a><button id="print-label" class="btn primary">Print label</button></div>`;
  const image = dialog.querySelector('img');
  const link = dialog.querySelector('a');
  const status = dialog.querySelector('[role=status]');
  const url = labelUrl(kind, id);
  image.onload = () => {
    status.hidden = true;
    link.href = url;
    link.download = (place ? 'Location-' : 'Asset-') + id + '.svg';
    dialog.querySelector('.actions').hidden = false;
  };
  image.onerror = () => {
    status.textContent = 'Could not generate this label. Refresh and check the ID for conflicts.';
    image.hidden = true;
  };
  image.src = url;
  dialog.querySelector('#close-label').onclick = () => dialog.close();
  dialog.querySelector('#print-label').onclick = () => window.print();
  dialog.onclose = () => dialog.remove();
  application.append(dialog);
  dialog.showModal();
}

function turnList(button) {
  const list = button.closest('.paged-list');
  const pages = list.querySelectorAll('[data-list-page]');
  const number = list.querySelector('[data-list-number]');
  const page = Number(number.textContent) - 1 + Number(button.dataset.listStep);
  if (!pages[page]) return;
  pages.forEach((group, i) => (group.hidden = i !== page));
  number.textContent = page + 1;
  const [previous, next] = list.querySelectorAll('[data-list-step]');
  previous.disabled = page === 0;
  next.disabled = page === pages.length - 1;
  if (button.disabled) (next.disabled ? previous : next).focus({ preventScroll: true });
  list.scrollIntoView({ block: 'nearest' });
}

async function startCamera() {
  const video = document.getElementById('scan-video');
  const status = document.getElementById('scan-status');
  stopCamera();
  scanner = new QrScanner(
    video,
    (value) => {
      if (currentPage === 'scan' || currentPage === 'station') {
        const form = document.getElementById('lookup');
        form.elements.code.value = value;
        form.requestSubmit();
        return true;
      }
      const code = value.trim();
      const trolley = state.trolleys.find((record) => record.id === code);
      if (code.startsWith('LOC:') && state.locations.some((l) => l.id === code.slice(4))) {
        if (trolley) {
          status.textContent = 'Ambiguous label. Select the destination manually.';
          return false;
        }
        const form = document.getElementById('move');
        form.elements.destination.value = code.slice(4);
        updateLoad(false);
        saveDraft(form);
        status.textContent = 'Destination selected. Check the movement before saving.';
        document.getElementById('stop-camera').hidden = true;
        return true;
      }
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
      saveDraft(form);
      status.textContent = `Scanned ${trolley.id}. Check the load and destination before recording departure.`;
      document.getElementById('stop-camera').hidden = true;
      return true;
    },
    (message) => {
      status.textContent = message;
      document.getElementById('stop-camera').hidden = true;
    },
  );
  status.textContent =
    currentPage === 'station'
      ? filters.station
        ? 'Scan the trolley or bin label.'
        : 'Scan the location label.'
      : 'Allow camera access, then point at a trolley or location QR label.';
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
  if (!button || mutationPending || (button.form && button.type === 'submit')) return;
  if (button.dataset.listStep) return turnList(button);
  try {
    if (button.dataset.label) showLabel(button.dataset.label, button.dataset.id);
    else if (button.matches('.lane-more')) {
      const expand = button.getAttribute('aria-expanded') === 'false';
      button.setAttribute('aria-expanded', String(expand));
      button.textContent = expand ? 'Show less' : 'Show more';
    } else if (
      button.id === 'change-station' ||
      button.id === 'cancel-station-asset' ||
      (button.id === 'discard-draft' && filters.station)
    ) {
      if (currentPage === 'movement' && !discardDraft()) return;
      continueStation(button.id === 'change-station' ? '' : filters.station);
      render();
    } else if (button.id === 'discard-draft') {
      if (!discardDraft()) return;
      selected = '';
      render();
      document.getElementById('move').elements.trolley.focus();
    } else if (button.id === 'review-draft') {
      const form = document.getElementById('move');
      departureDraft.original = departureAsset(form);
      updateLoad(false);
      form.elements.destination.focus();
    } else if (button.dataset.directory) {
      resetPages();
      filters =
        button.dataset.directory === 'locations'
          ? { location: button.dataset.id }
          : { product: button.dataset.id };
      currentPage = button.dataset.directory === 'locations' ? 'locations' : 'fleet';
      selected = '';
      await refresh();
      window.scrollTo(0, 0);
    } else if (button.id === 'template') {
      const kind = document.getElementById('import-file').elements.kind.value;
      download(new Blob([csvTemplate(kind)], { type: 'text/csv' }), kind + '.csv');
    } else if (button.dataset.download) {
      setPending(true);
      button.disabled = true;
      const response = await fetch('/api/reports/data?' + button.dataset.download);
      if (!response.ok) throw new Error((await response.json()).error);
      download(await response.blob(), response.headers.get('Content-Disposition').split('"')[1]);
    } else if (button.dataset.turn) {
      const next = Number(button.dataset.turn);
      if (['history', 'audit'].includes(currentPage)) {
        setPending(true);
        if (next > pageIndex) cursors[next] = state[currentPage + 'Page'].nextCursor;
        const previous = pageIndex;
        pageIndex = next;
        try {
          await refresh();
        } catch (error) {
          pageIndex = previous;
          throw error;
        }
      } else {
        pageIndex = next;
        if (currentPage === 'fleet') filterFleet();
        else render();
      }
      window.scrollTo(0, 0);
    } else if (button.dataset.trail || button.dataset.revise || button.dataset.return) {
      if (!button.dataset.trail && !discardDraft()) return;
      const prior = state.historyPage?.items.find((m) => m.id === Number(button.dataset.revise));
      resetPages();
      selected = button.dataset.return || prior?.trolley || '';
      revision = prior;
      returning = !!button.dataset.return;
      currentPage = button.dataset.trail ? 'history' : 'movement';
      if (button.dataset.trail) filters = { trolley: button.dataset.trail };
      await refresh();
      window.scrollTo(0, 0);
    } else if (button.dataset.follow) {
      const { follow: action, id, version, asset, reason } = button.dataset;
      let note = '';
      if (['resolve', 'reopen'].includes(action)) {
        note = window.prompt('Record your decision');
        if (!note) return;
      }
      setPending(true);
      await api('follow-up', {
        action,
        id: Number(id),
        version: Number(version),
        note,
        trolley: asset,
        reason,
      });
      await refresh();
      notify(action === 'remind' ? 'Reminder sent' : 'Updated');
    } else if (button.id === 'menu') {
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
      if (
        button.dataset.page === 'movement' &&
        button.dataset.asset &&
        departureDraft &&
        departureDraft.trolley !== button.dataset.asset &&
        !discardDraft()
      )
        return;
      resetPages();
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
        if (button.dataset.action === 'correct') {
          reason = window.prompt('What needs correcting?');
          if (!reason) return;
        }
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
    }
  } catch (error) {
    if (error.status === 401) showLogin();
    notify(error.message);
  } finally {
    setPending(false);
    button.disabled = false;
  }
});

let themeChoice = 'auto';
try {
  themeChoice = localStorage.getItem('plant.theme') || 'auto';
} catch {}
const dark = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  document.documentElement.classList.toggle(
    'dark',
    themeChoice === 'dark' || (themeChoice === 'auto' && dark.matches),
  );
}
dark.addEventListener('change', applyTheme);
applyTheme();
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
    application.querySelector('form,dialog[open]') ||
    application.querySelector('nav.expanded') ||
    application.querySelector('#quick')?.value ||
    application.querySelector('#search') ||
    application.contains(document.activeElement) ||
    currentPage === 'history' ||
    currentPage === 'audit'
  )
    return;
  try {
    await refresh(true);
  } catch (error) {
    if (error.status !== 401) notify('Refresh failed. Displayed data may be out of date.');
  }
}, 15000);

window.addEventListener('pagehide', stopCamera);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
});

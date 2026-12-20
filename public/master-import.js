import { api } from './api.js';
import { canManagePlant, dataTable, escapeHtml as escape, form, pageTitle } from './ui.js';

const columns = {
  locations: [
    ['id', 'Location ID', 'location code', 'location_id'],
    ['name', 'Location name', 'name'],
    ['area', 'Plant area', 'area'],
    ['minimum', 'Minimum available'],
    ['bays', 'Bay capacity'],
    ['holding_minutes', 'Holding minutes'],
    ['external', 'Outside plant', 'external'],
  ],
  products: [
    ['id', 'Product code', 'sku', 'product id'],
    ['name', 'Part name', 'product name'],
    ['part_number', 'Part number', 'part no', 'part #'],
    ['customer', 'Customer'],
    ['packaging_qty', 'Packaging quantity', 'pack qty', 'pkg qty'],
    ['part_group', 'Part group', 'part-number group'],
    ['category', 'Category', 'product category'],
    ['unit', 'Quantity unit', 'unit', 'uom'],
  ],
  trolleys: [
    ['id', 'Trolley / bin ID', 'trolley id', 'bin id', 'asset id'],
    ['kind', 'Asset kind'],
    ['type', 'Trolley / bin type', 'trolley type', 'bin type', 'asset type'],
    ['capacity', 'Capacity'],
    ['unit', 'Capacity unit', 'unit', 'uom'],
    ['location', 'Location ID or name', 'location', 'location id', 'current location'],
  ],
};

const actions = {
  create: 'Create',
  update: 'Update matching ID',
  unchanged: 'Already matches',
  error: 'Error',
};
const normalized = (value) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
let draft = null;

export function clearMasterImport() {
  draft = null;
}

export function parseMasterCsv(csv) {
  const source = csv.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const records = [];
  let fields = [];
  let cell = '';
  let quoted = false;
  let closed = false;
  let line = 1;
  let rowNumber = 1;

  function addCell() {
    fields.push(cell.trim());
    cell = '';
    closed = false;
  }
  function addRecord() {
    addCell();
    if (fields.some(Boolean)) records.push({ number: rowNumber, fields });
    fields = [];
    if (records.length > 501) throw new Error('A CSV import can contain up to 500 data rows.');
  }

  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') {
        cell += '"';
        index++;
      } else if (character === '"') {
        quoted = false;
        closed = true;
      } else {
        cell += character;
        if (character === '\n') line++;
      }
    } else if (character === ',') addCell();
    else if (character === '\n') {
      addRecord();
      rowNumber = ++line;
    } else if (closed) {
      if (!/\s/.test(character))
        throw new Error(`Unexpected text after a quoted value on line ${line}.`);
    } else if (character === '"') {
      if (cell.trim()) throw new Error(`Unexpected quote on line ${line}.`);
      cell = '';
      quoted = true;
    } else cell += character;
  }
  if (quoted) throw new Error(`Unclosed quoted value starting on line ${rowNumber}.`);
  addRecord();
  const [header, ...rows] = records;
  if (!header || !rows.length) throw new Error('Include a header row and at least one data row.');
  if (header.fields.length > 100 || header.fields.some((value) => !value))
    throw new Error('The CSV needs 1 to 100 named columns.');
  const wrongWidth = rows.find((row) => row.fields.length !== header.fields.length);
  if (wrongWidth)
    throw new Error(`Line ${wrongWidth.number} has a different number of columns from the header.`);
  return { headers: header.fields, rows };
}

function importReview(result) {
  const { counts, rows, applied } = result;
  const labels = Object.fromEntries(columns[draft.kind]);
  const displayValue = (key, value) =>
    key === 'external' ? (value ? 'Yes' : 'No') : (value ?? '—');
  const previewRows = rows.map(({ number, id, action, message, changes }) => {
    const details = changes.length
      ? `<ul class="import-changes">${changes
          .map(
            ([key, before, after]) =>
              `<li><b>${escape(labels[key])}</b> ${
                action === 'update' ? `${escape(displayValue(key, before))} → ` : ''
              }${escape(displayValue(key, after))}</li>`,
          )
          .join('')}</ul>`
      : escape(message || '—');
    return `<tr><td>${number}</td><td>${escape(id || '—')}</td><td>${escape(actions[action])}</td><td>${details}</td></tr>`;
  });
  return `<section class="card mt" id="import-review" aria-labelledby="import-review-title">
    <h3 id="import-review-title">${applied ? 'Import applied' : 'Import preview'}</h3>
    <p role="status">${counts.create} new · ${counts.update} updated · ${counts.unchanged} unchanged · ${counts.error} errors</p>
    ${dataTable(['CSV line', 'ID', 'Action', 'Details'], previewRows)}
    ${
      applied
        ? ''
        : counts.error
          ? '<p class="hint">Correct the flagged rows and preview again. The database has no changes from this import.</p>'
          : form('import-apply', '', 'Apply import')
    }
  </section>`;
}

export function masterImportView(state) {
  const title = pageTitle(
    'Bulk upload',
    'Map a spreadsheet to plant records and review changes before applying them.',
  );
  if (!canManagePlant(state.user))
    return title + '<p>Supervisor or administrator access required.</p>';
  const kinds = [
    ['locations', 'Locations'],
    ['products', 'Products / parts'],
    ['trolleys', 'Trolleys / bins'],
  ];
  return `${title}<section class="card"><div class="row"><h3>Upload CSV</h3><button class="btn" id="template">Download CSV template</button></div>
    <p class="hint">Use a comma-delimited CSV with headers and up to 500 data rows. Import or register locations before importing assets.</p>
    ${form(
      'import-file',
      `<label>Record type<select name="kind">${kinds
        .map(
          ([kind, label]) =>
            `<option value="${kind}" ${draft?.kind === kind ? 'selected' : ''}>${label}</option>`,
        )
        .join('')}</select></label>
       <label>CSV file<input name="csv" type="file" accept=".csv,text/csv,text/plain" required></label>`,
      'Load columns',
    )}
    </section>
    ${
      draft
        ? `<section class="card mt"><h3>Map columns</h3>
      <p class="hint">${escape(draft.filename)} · ${draft.rows.length} rows. Match existing records by their exact IDs. Blank cells leave existing values in place.</p>
      ${form(
        'import-map',
        `<label>When an ID already exists<select name="mode">
          <option value="create">Report a conflict (create only)</option>
          <option value="upsert" ${draft.mode === 'upsert' ? 'selected' : ''}>Update matching IDs</option>
        </select></label>
        <div class="import-columns">${columns[draft.kind]
          .map(
            ([key, label]) =>
              `<label>${label}${key === 'id' ? ' (required)' : ''}<select name="${key}" aria-label="${label}${key === 'id' ? ' (required)' : ''}" ${key === 'id' ? 'required' : ''}>
            <option value="">${key === 'id' ? 'Select ID column' : 'Skip field'}</option>
            ${draft.headers
              .map(
                (header, column) =>
                  `<option value="${column}" ${String(column) === draft.mapping[key] ? 'selected' : ''}>${escape(header)} (column ${column + 1})</option>`,
              )
              .join('')}
          </select></label>`,
          )
          .join('')}</div>`,
        'Preview import',
      )}
    </section>
    ${draft.review ? importReview(draft.review) : ''}`
        : ''
    }`;
}

export function invalidateMasterImport() {
  if (draft) draft.review = null;
  const review = document.getElementById('import-review');
  if (review) review.hidden = true;
}

export async function submitMasterImport(formId, input) {
  if (formId === 'import-file') {
    if (input.csv.size > 512 * 1024) throw new Error('Choose a CSV smaller than 512 KiB.');
    const { headers, rows } = parseMasterCsv(await input.csv.text());
    const mapping = {};
    for (const [key, label, ...aliases] of columns[input.kind]) {
      const accepted = [key, label, ...aliases].map(normalized);
      const column = headers.findIndex((header) => accepted.includes(normalized(header)));
      mapping[key] = column < 0 ? '' : String(column);
    }
    draft = { kind: input.kind, filename: input.csv.name, headers, rows, mapping, mode: 'create' };
    return;
  }
  if (formId === 'import-map') {
    const { mode, ...mapping } = input;
    const rows = draft.rows.map(({ number, fields }) => ({
      _row: number,
      ...Object.fromEntries(
        Object.entries(mapping)
          .filter(([, column]) => column !== '')
          .map(([key, column]) => [key, fields[Number(column)]]),
      ),
    }));
    draft.mode = mode;
    draft.mapping = mapping;
    draft.payload = { kind: draft.kind, mode, rows };
    draft.review = await api('masters/import', { ...draft.payload, commit: false });
    return;
  }
  if (!draft.review?.reviewToken || draft.review.applied)
    throw new Error('Preview the import first.');
  draft.review = await api('masters/import', {
    ...draft.payload,
    commit: true,
    reviewToken: draft.review.reviewToken,
  });
}

export function csvTemplate(kind) {
  return columns[kind].map(([key]) => key).join(',') + '\r\n';
}

import { createHash } from 'node:crypto';
import { fail } from '../errors.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';
import { requiredText, finiteNumber } from '../validation.mjs';

const fieldsByKind = {
  locations: ['id', 'name', 'area', 'external'],
  products: [
    'id',
    'name',
    'category',
    'unit',
    'part_number',
    'customer',
    'packaging_qty',
    'part_group',
  ],
  trolleys: ['id', 'type', 'capacity', 'unit', 'location'],
};

class ImportRollback extends Error {
  constructor(result) {
    super('Master import rolled back');
    this.result = result;
  }
}

function resolveLocation(repository, value) {
  if (repository.get('SELECT id FROM locations WHERE id = ?', value)) return value;
  const byName = repository.all(
    'SELECT id FROM locations WHERE name = ? COLLATE NOCASE LIMIT 2',
    value,
  );
  if (byName.length === 1) return byName[0].id;
  fail(
    400,
    byName.length
      ? 'Location name matches more than one location. Use the location ID.'
      : 'Unknown location. Import or register it first.',
  );
}

function normalizeRow(repository, kind, source) {
  if (!source || Array.isArray(source) || typeof source !== 'object') fail(400, 'Invalid row');
  const row = {};
  for (const key of fieldsByKind[kind]) {
    if (source[key] === undefined || source[key] === '') continue;
    row[key] = requiredText(source[key], key, 120);
  }
  if (row.capacity !== undefined) row.capacity = Number(row.capacity);
  if (row.packaging_qty !== undefined) row.packaging_qty = Number(row.packaging_qty);
  if (row.external !== undefined) {
    const answer = row.external.toLowerCase();
    if (!['true', 'false', 'yes', 'no', '1', '0'].includes(answer))
      fail(400, 'Outside plant must be Yes/No, True/False or 1/0');
    row.external = ['true', 'yes', '1'].includes(answer);
  }
  if (row.location !== undefined) row.location = resolveLocation(repository, row.location);
  return row;
}

function updateExisting(repository, kind, existing, input, areaFor, partFields) {
  const current = { ...existing, ...input };
  if (kind === 'locations') {
    if (input.external !== undefined && Number(input.external) !== existing.external)
      fail(
        409,
        'An imported row cannot change an existing location between internal and outside plant',
      );
    const values = {
      name: requiredText(current.name, 'name'),
      area: existing.external ? 'Other' : areaFor(current.area),
    };
    if (Object.entries(values).every(([key, value]) => existing[key] === value)) return false;
    repository.run(
      'UPDATE locations SET name = ?, area = ? WHERE id = ?',
      values.name,
      values.area,
      existing.id,
    );
  } else if (kind === 'products') {
    if (current.unit !== existing.unit)
      fail(409, 'An imported row cannot change the unit of an existing product');
    const [part_number, customer, packaging_qty, part_group] = partFields(current, existing.id);
    const values = {
      name: requiredText(current.name, 'name'),
      category: requiredText(current.category, 'category'),
      part_number,
      customer,
      packaging_qty,
      part_group,
    };
    if (Object.entries(values).every(([key, value]) => existing[key] === value)) return false;
    repository.run(
      'UPDATE products SET name = ?, category = ?, part_number = ?, customer = ?, packaging_qty = ?, part_group = ? WHERE id = ?',
      ...Object.values(values),
      existing.id,
    );
  } else {
    if (current.location !== existing.location)
      fail(409, 'Use Movement to change the current location of an existing trolley or bin');
    if (current.unit !== existing.unit)
      fail(409, 'An imported row cannot change the unit of an existing trolley or bin');
    const type = requiredText(current.type, 'type');
    const capacity = finiteNumber(current.capacity, 'capacity', Math.max(existing.qty, 1));
    if (type === existing.type && capacity === existing.capacity) return false;
    if (
      repository.get(
        "SELECT id FROM movements WHERE trolley = ? AND state IN ('Pending', 'In Transit')",
        existing.id,
      )
    )
      fail(409, 'Resolve the open movement before updating this trolley or bin');
    repository.run(
      'UPDATE trolleys SET type = ?, capacity = ?, version = version + 1 WHERE id = ?',
      type,
      capacity,
      existing.id,
    );
    repository.run(
      'UPDATE load_inspections SET version = ? WHERE trolley = ? AND version = ?',
      existing.version + 1,
      existing.id,
      existing.version,
    );
  }
  return true;
}

export function importMasters(
  repository,
  user,
  { kind, mode, rows, commit, reviewToken },
  createRecord,
  areaFor,
  partFields,
) {
  requireRole(user, MANAGER_ROLES);
  if (
    !Object.hasOwn(fieldsByKind, kind) ||
    !['create', 'upsert'].includes(mode) ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length > 500 ||
    typeof commit !== 'boolean'
  )
    fail(400, 'Choose a record type, an import mode and 1 to 500 rows');
  if (commit && (typeof reviewToken !== 'string' || !/^[a-f0-9]{64}$/.test(reviewToken)))
    fail(400, 'Preview the import before applying it');
  const review = createHash('sha256').update(JSON.stringify([kind, mode]));
  const seen = new Set();
  const result = {
    applied: false,
    rows: [],
    counts: { create: 0, update: 0, unchanged: 0, error: 0 },
  };
  try {
    return repository.transaction(() => {
      rows.forEach((source, index) => {
        let id = '';
        let action;
        let message = '';
        let changes = [];
        try {
          id = requiredText(source?.id, 'ID', 40);
          if (seen.has(id)) fail(400, 'Duplicate ID in this file');
          seen.add(id);
          const row = normalizeRow(repository, kind, source);
          const existing = repository.get(`SELECT * FROM ${kind} WHERE id = ?`, id);
          review.update(JSON.stringify([row, existing]));
          if (!existing) {
            createRecord(user, kind, id, row);
            action = 'create';
          } else if (mode === 'create') {
            fail(409, 'ID already exists. Choose Update matching IDs to include existing records.');
          } else {
            action = updateExisting(repository, kind, existing, row, areaFor, partFields)
              ? 'update'
              : 'unchanged';
            if (action === 'update')
              repository.audit(user, 'Master updated by import', id, { kind });
          }
          if (action !== 'unchanged') {
            const saved = repository.get(`SELECT * FROM ${kind} WHERE id = ?`, id);
            changes = fieldsByKind[kind]
              .filter(
                (key) =>
                  key !== 'id' &&
                  (existing ? saved[key] !== existing[key] : row[key] !== undefined),
              )
              .map((key) => [key, existing?.[key], saved[key]]);
          }
        } catch (error) {
          if (!error.status) throw error;
          action = 'error';
          message = error.message;
        }
        result.counts[action]++;
        result.rows.push({
          number: Number.isSafeInteger(source?._row) && source._row >= 2 ? source._row : index + 2,
          id,
          action,
          message,
          changes,
        });
      });
      if (result.counts.error) throw new ImportRollback(result);
      result.reviewToken = review.digest('hex');
      if (!commit) throw new ImportRollback(result);
      if (reviewToken !== result.reviewToken)
        fail(409, 'Records changed since preview. Preview the import again before applying it.');
      result.applied = true;
      return result;
    });
  } catch (error) {
    if (error instanceof ImportRollback) return error.result;
    throw error;
  }
}

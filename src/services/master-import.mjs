import { createHash } from 'node:crypto';
import { fail } from '../errors.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';
import { requiredText, finiteNumber, integer } from '../validation.mjs';

const fieldsByKind = {
  locations: ['id', 'name', 'area', 'external', 'minimum', 'bays', 'holding_minutes'],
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
  trolleys: ['id', 'type', 'capacity', 'unit', 'location', 'kind'],
};

function normalizeRow(locations, kind, source) {
  if (!source || Array.isArray(source) || typeof source !== 'object') fail(400, 'Invalid row');
  const row = {};
  for (const key of fieldsByKind[kind]) {
    if (source[key] === undefined || source[key] === '') continue;
    row[key] = requiredText(source[key], key, 120);
  }
  for (const field of ['minimum', 'bays', 'holding_minutes', 'capacity'])
    if (row[field] !== undefined) row[field] = Number(row[field]);
  if (row.packaging_qty !== undefined) row.packaging_qty = Number(row.packaging_qty);
  if (row.external !== undefined) {
    const answer = row.external.toLowerCase();
    if (!['true', 'false', 'yes', 'no', '1', '0'].includes(answer))
      fail(400, 'Outside plant must be Yes/No, True/False or 1/0');
    row.external = ['true', 'yes', '1'].includes(answer);
  }
  if (row.location !== undefined) {
    if (!locations.some((l) => l.id === row.location)) {
      const byName = locations.filter((l) => l.name.toLowerCase() === row.location.toLowerCase());
      if (byName.length !== 1) fail(400, 'Use an existing location ID or unique name');
      row.location = byName[0].id;
    }
  }
  return row;
}

export function locationFields(input) {
  const area = input.external ? 'Other' : (input.area ?? 'Other');
  if (!['Production', 'Store', 'Assembly', 'Quality', 'FG Storage', 'Other'].includes(area))
    fail(400, 'Unknown plant area');
  const optional = (value) =>
    value == null || value === '' ? null : integer(value, 'location limit');
  const holding_minutes = optional(input.holding_minutes);
  if (holding_minutes > 5256000) fail(400, 'Holding time exceeds ten years');
  return {
    name: requiredText(input.name, 'name'),
    area,
    minimum: integer(input.minimum ?? 0, 'minimum', 0),
    bays: optional(input.bays),
    holding_minutes,
  };
}
export function productFields(input) {
  const text = (key) =>
    input[key] == null || input[key] === '' ? '' : requiredText(input[key], key);
  return {
    name: requiredText(input.name, 'name'),
    category: requiredText(input.category || 'Unspecified', 'category'),
    part_number: text('part_number') || input.id,
    customer: text('customer'),
    part_group: text('part_group'),
    packaging_qty:
      input.packaging_qty == null || input.packaging_qty === ''
        ? null
        : finiteNumber(input.packaging_qty, 'packaging quantity', Number.MIN_VALUE),
  };
}

export async function importMasters(db, user, { kind, mode, rows, commit, reviewToken }, create) {
  requireRole(user, MANAGER_ROLES);
  if (
    typeof kind !== 'string' ||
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
  return db.transaction(async () => {
    const locations = await db.locations();
    const result = {
      applied: false,
      rows: [],
      counts: { create: 0, update: 0, unchanged: 0, error: 0 },
    };
    const review = createHash('sha256').update(JSON.stringify([kind, mode, user.id]));
    const seen = new Set(),
      writes = [];
    for (const [index, source] of rows.entries()) {
      let id = '',
        action,
        message = '',
        changes = [];
      try {
        id = requiredText(source?.id, 'ID', 40);
        if (seen.has(id)) fail(400, 'Duplicate ID in this file');
        seen.add(id);
        const row = normalizeRow(locations, kind, source);
        const existing =
          kind === 'locations'
            ? locations.find((l) => l.id === id)
            : kind === 'products'
              ? await db.product(id)
              : await db.trolley(id);
        if (existing && mode === 'create')
          fail(409, 'ID already exists. Choose Update matching IDs to include existing records.');
        review.update(JSON.stringify([row, existing]));
        const current = { ...existing, ...row };
        if (row.unit !== undefined) requiredText(row.unit, 'unit', 20);
        if (existing && row.unit !== undefined && row.unit !== existing.unit)
          fail(409, 'Cannot change the unit');
        let fields, save;
        if (kind === 'locations') {
          if (existing && row.external !== undefined && Number(row.external) !== existing.external)
            fail(409, 'Cannot change the location between internal and outside plant');
          fields = locationFields(current);
          save = db.saveLocation;
        } else if (kind === 'products') {
          fields = productFields(current);
          save = db.saveProduct;
        } else {
          if (existing && current.location !== existing.location)
            fail(409, 'Use Movement to change the current location');
          if (!current.location) fail(400, 'Choose a location');
          row.kind ??= existing?.kind ?? (row.type === 'Bin' ? 'Bin' : 'Trolley');
          if (!['Trolley', 'Bin'].includes(row.kind) || (existing && existing.kind !== row.kind))
            fail(400, 'Check the asset kind');
          if (!existing && (await db.conflictingTag(id, id))) fail(409, 'ID already used as a tag');
          fields = {
            type: requiredText(current.type, 'type'),
            capacity: finiteNumber(current.capacity, 'capacity', Math.max(1, existing?.qty ?? 0)),
            active: existing?.active ?? 0,
          };
          save = db.saveAsset;
        }
        const saved = { ...row, ...fields };
        changes = fieldsByKind[kind]
          .filter(
            (key) =>
              key !== 'id' &&
              row[key] !== undefined &&
              (!existing ||
                (key === 'external' ? Number(saved[key]) : saved[key]) !== existing[key]),
          )
          .map((key) => [key, existing?.[key], saved[key]]);
        action = existing ? (changes.length ? 'update' : 'unchanged') : 'create';
        if (
          action === 'update' &&
          kind === 'trolleys' &&
          ((await db.openMovement(id)) || (await db.heldMovement(id)))
        )
          fail(409, 'Resolve the open movement or hold before updating this asset');
        if (action === 'create') writes.push(() => create(user, kind, id, row));
        if (action === 'update')
          writes.push(async () => {
            await save(id, fields);
            await db.audit(user, 'Master updated by import', id, { kind, changes });
          });
      } catch (error) {
        if (!error.status) throw error;
        action = 'error';
        message = error.message;
        changes = [];
      }
      result.counts[action]++;
      result.rows.push({
        number: Number.isSafeInteger(source?._row) && source._row >= 2 ? source._row : index + 2,
        id,
        action,
        message,
        changes,
      });
    }
    if (result.counts.error) return result;
    result.reviewToken = review.digest('hex');
    if (commit) {
      if (reviewToken !== result.reviewToken)
        fail(409, 'Records changed since preview. Preview again before applying.');
      for (const write of writes) await write();
      result.applied = true;
    }
    return result;
  });
}

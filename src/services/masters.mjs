import { fail } from '../errors.mjs';
import { requiredText, finiteNumber } from '../validation.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';
import { importMasters } from './master-import.mjs';

const areas = ['Production', 'Store', 'Assembly', 'Quality', 'FG Storage', 'Other'];
const areaFor = (value = 'Other') => {
  if (!areas.includes(value)) fail(400, 'Unknown plant area');
  return value;
};
const optionalText = (value, label) =>
  value === undefined || value === '' ? '' : requiredText(value, label);
const partFields = (input, id) => [
  input.part_number ? requiredText(input.part_number, 'part number') : id,
  optionalText(input.customer, 'customer'),
  input.packaging_qty === undefined || input.packaging_qty === null
    ? null
    : finiteNumber(input.packaging_qty, 'packaging quantity', Number.MIN_VALUE),
  optionalText(input.part_group, 'part group'),
];

export function masterService(repository, policies) {
  function createRecord(user, kind, id, input) {
    if (kind === 'locations') {
      repository.run(
        'INSERT INTO locations(id, name, external, area) VALUES (?, ?, ?, ?)',
        id,
        requiredText(input.name, 'name'),
        input.external === true ? 1 : 0,
        input.external === true ? 'Other' : areaFor(input.area),
      );
    } else if (kind === 'products') {
      repository.run(
        `INSERT INTO products(id, name, category, unit, part_number, customer, packaging_qty, part_group)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        requiredText(input.name, 'name'),
        requiredText(input.category || 'Unspecified', 'category'),
        requiredText(input.unit || 'pcs', 'unit', 20),
        ...partFields(input, id),
      );
    } else if (kind === 'trolleys') {
      const location = requiredText(input.location, 'location');
      const initial = repository.get('SELECT external FROM locations WHERE id = ?', location);
      if (!initial) fail(400, 'Unknown location');
      repository.run(
        'INSERT INTO trolleys(id, type, capacity, location, unit, status) VALUES (?, ?, ?, ?, ?, ?)',
        id,
        requiredText(input.type, 'type'),
        finiteNumber(input.capacity, 'capacity', 1),
        location,
        requiredText(input.unit || 'pcs', 'unit', 20),
        initial.external ? 'Outside Plant' : 'Available',
      );
    } else fail(404, 'Unknown master type');
    repository.audit(user, 'Master created', id, { kind });
  }
  return {
    create(user, kind, input) {
      requireRole(user, MANAGER_ROLES);
      const id = requiredText(input.id, 'ID', 40);
      repository.transaction(() => createRecord(user, kind, id, input));
    },
    import(user, input) {
      return importMasters(repository, user, input, createRecord, areaFor, partFields);
    },
    updatePart(user, input) {
      requireRole(user, MANAGER_ROLES);
      const id = requiredText(input.id, 'product ID', 40);
      repository.transaction(() => {
        const result = repository.run(
          'UPDATE products SET part_number = ?, customer = ?, packaging_qty = ?, part_group = ? WHERE id = ?',
          ...partFields(input, id),
          id,
        );
        if (!result.changes) fail(404, 'Product not found');
        repository.audit(user, 'Part details updated', id, {});
      });
    },
    updateArea(user, input) {
      requireRole(user, MANAGER_ROLES);
      const id = requiredText(input.id, 'location ID', 40);
      const area = areaFor(input.area);
      repository.transaction(() => {
        const result = repository.run(
          'UPDATE locations SET area = ? WHERE id = ? AND external = 0',
          area,
          id,
        );
        if (!result.changes) fail(404, 'Internal location not found');
        repository.audit(user, 'Location area updated', id, { area });
      });
    },
    updateStatus(user, input) {
      requireRole(user, MANAGER_ROLES);
      const id = requiredText(input.id, 'trolley ID', 40);
      const disposition = input.disposition;
      if (!['Operational', 'Maintenance', 'Inactive'].includes(disposition))
        fail(400, 'Unknown trolley status');
      repository.transaction(() => {
        const trolley = repository.get(
          'SELECT t.*, l.external FROM trolleys t JOIN locations l ON l.id = t.location WHERE t.id = ?',
          id,
        );
        if (!trolley) fail(404, 'Trolley or its current location not found');
        if (
          repository.get(
            "SELECT id FROM movements WHERE trolley = ? AND state IN ('Pending', 'In Transit')",
            id,
          )
        )
          fail(409, 'Resolve the open movement before changing trolley status');
        const active = Number(disposition !== 'Inactive');
        const status =
          disposition === 'Operational'
            ? trolley.external
              ? 'Outside Plant'
              : trolley.qty > 0
                ? 'In Use'
                : 'Available'
            : disposition;
        if (trolley.active === active && trolley.status === status) return;
        repository.run(
          'UPDATE trolleys SET status = ?, active = ?, version = version + 1 WHERE id = ?',
          status,
          active,
          id,
        );
        repository.run(
          'UPDATE load_inspections SET version = ? WHERE trolley = ? AND version = ?',
          trolley.version + 1,
          id,
          trolley.version,
        );
        repository.audit(user, 'Trolley status updated', id, { status });
      });
    },
    uploadPhoto(user, input) {
      requireRole(user, MANAGER_ROLES);
      const id = requiredText(input.id, 'trolley ID', 40);
      const jpeg = requiredText(input.jpeg, 'photo', 28000);
      if (!/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(jpeg) || jpeg.length % 4 !== 0)
        fail(400, 'Use a JPEG trolley photo');
      repository.transaction(() => {
        if (!repository.get('SELECT id FROM trolleys WHERE id = ?', id))
          fail(404, 'Trolley not found');
        repository.run(
          'INSERT INTO trolley_photos(trolley, jpeg) VALUES (?, ?) ON CONFLICT(trolley) DO UPDATE SET jpeg = excluded.jpeg',
          id,
          jpeg,
        );
        repository.audit(user, 'Trolley photo updated', id, {});
      });
    },
    photo(id) {
      const photo = repository.get('SELECT jpeg FROM trolley_photos WHERE trolley = ?', id);
      if (!photo) fail(404, 'Trolley photo not found');
      return Buffer.from(photo.jpeg, 'base64');
    },
    inspect(user, input) {
      requireRole(user, [...MANAGER_ROLES, 'Quality User']);
      const id = requiredText(input.trolley, 'trolley ID', 40);
      if (!['Pending', 'Passed', 'Failed'].includes(input.result))
        fail(400, 'Unknown inspection result');
      repository.transaction(() => {
        const trolley = repository.get('SELECT * FROM trolleys WHERE id = ? AND active = 1', id);
        if (!trolley || !trolley.product || trolley.status === 'In Transit')
          fail(409, 'Only a stationary trolley carrying material can be inspected');
        policies.requireLocation(user, trolley.location, 'receive');
        if (
          trolley.version !== input.version ||
          trolley.product !== input.product ||
          trolley.batch !== input.batch
        )
          fail(
            409,
            'The trolley load changed or the part and batch do not match. Verify the current load.',
          );
        repository.run(
          `INSERT INTO load_inspections(trolley, version, product, batch, result, inspector, recorded)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(trolley, version) DO UPDATE SET result = excluded.result, inspector = excluded.inspector, recorded = excluded.recorded`,
          id,
          trolley.version,
          trolley.product,
          trolley.batch,
          input.result,
          user.id,
          Date.now(),
        );
        repository.audit(user, 'Load inspection recorded', id, {
          product: trolley.product,
          batch: trolley.batch,
          result: input.result,
        });
      });
    },
    state(user) {
      return {
        user,
        locations: repository.all('SELECT * FROM locations ORDER BY id'),
        products: repository.all('SELECT * FROM products ORDER BY id'),
        activeMovements: repository.all(
          "SELECT m.*, u.name AS requester FROM movements m JOIN users u ON m.requested_by = u.id WHERE state IN ('Pending', 'In Transit') ORDER BY m.id DESC",
        ),
        openReturns: repository.all(`SELECT cycle.*, user.name AS requester
          FROM trolley_return_cycles cycle
          JOIN trolleys t ON t.id = cycle.trolley AND t.active = 1
          JOIN users user ON user.id = cycle.requested_by
          WHERE returned_at IS NULL ORDER BY return_due`),
        trolleys: repository.all(`SELECT t.*, p.trolley IS NOT NULL AS has_photo,
          i.result AS inspection_result, i.recorded AS inspected_at, inspector.name AS inspector,
          m.source AS last_source, m.destination AS last_destination,
          m.created AS last_requested_at, m.received AS last_received_at,
          requester.name AS last_requester, receiver.name AS last_receiver
          FROM trolleys t
          LEFT JOIN trolley_photos p ON p.trolley = t.id
          LEFT JOIN load_inspections i ON i.trolley = t.id AND i.version = t.version
          LEFT JOIN users inspector ON inspector.id = i.inspector
          LEFT JOIN movements m ON m.id = (
            SELECT id FROM movements WHERE trolley = t.id AND state IN ('In Transit', 'Received') ORDER BY id DESC LIMIT 1
          )
          LEFT JOIN users requester ON requester.id = m.requested_by
          LEFT JOIN users receiver ON receiver.id = m.received_by ORDER BY t.id`),
        movements: repository.all(`SELECT m.*, u.name AS requester FROM movements m
          JOIN users u ON m.requested_by = u.id ORDER BY m.id DESC LIMIT 50`),
        audit: MANAGER_ROLES.includes(user.role)
          ? repository.all(`SELECT a.*, u.name AS actor_name FROM audit a
          JOIN users u ON a.actor = u.id ORDER BY a.id DESC LIMIT 50`)
          : [],
      };
    },
  };
}

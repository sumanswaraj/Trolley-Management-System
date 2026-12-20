import { fail } from '../errors.mjs';
import { requiredText, finiteNumber, integer } from '../validation.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';

import { schedule } from './operations.mjs';

export function masterService(repository) {
  return {
    create(user, kind, input) {
      requireRole(user, MANAGER_ROLES);
      const id = requiredText(input.id, 'ID', 40);
      repository.transaction(() => {
        if (kind === 'locations') {
          repository.run(
            'INSERT INTO locations(id, name, external, minimum) VALUES (?, ?, ?, ?)',
            id,
            requiredText(input.name, 'name'),
            input.external === true ? 1 : 0,
            integer(input.minimum ?? 0, 'minimum stock', 0),
          );
        } else if (kind === 'products') {
          repository.run(
            'INSERT INTO products(id, name, category, unit) VALUES (?, ?, ?, ?)',
            id,
            requiredText(input.name, 'name'),
            requiredText(input.category || 'Unspecified', 'category'),
            requiredText(input.unit || 'pcs', 'unit', 20),
          );
        } else if (kind === 'trolleys') {
          const location = requiredText(input.location, 'location');
          if (!repository.get('SELECT id FROM locations WHERE id = ?', location))
            fail(400, 'Unknown location');
          const assetKind = input.kind ?? 'Trolley';
          if (!['Trolley', 'Bin'].includes(assetKind)) fail(400, 'Invalid asset kind');
          if (repository.get('SELECT tag FROM trolley_tags WHERE tag=? AND trolley<>?', id, id))
            fail(409, 'ID already used as a tag');
          repository.run(
            'INSERT INTO trolleys(id, type, capacity, location, unit, home, kind, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            id,
            requiredText(input.type, 'type'),
            finiteNumber(input.capacity, 'capacity', 1),
            location,
            requiredText(input.unit || 'pcs', 'unit', 20),
            location,
            assetKind,
            0,
          );
          if (
            input.purchased != null &&
            input.purchased !== '' &&
            (typeof input.purchased !== 'string' ||
              !/^\d{4}-\d{2}-\d{2}$/.test(input.purchased) ||
              !Number.isFinite(Date.parse(input.purchased)) ||
              new Date(input.purchased).toISOString().slice(0, 10) !== input.purchased)
          )
            fail(400, 'Invalid purchase date');
          repository.run(
            'UPDATE trolleys SET purchased=?,cost_centre=?,max_kg=? WHERE id=?',
            input.purchased || null,
            input.costCentre ? requiredText(input.costCentre, 'cost centre') : null,
            input.maxKg ? finiteNumber(input.maxKg, 'maximum weight', 0.01) : null,
            id,
          );
          if (input.days !== undefined && input.days !== '')
            schedule(repository, user, id, input.days);
          if (input.tag) {
            requireRole(user, ['Admin']);
            const tag = requiredText(input.tag, 'tag', 128);
            if (repository.get('SELECT id FROM trolleys WHERE id=? AND id<>?', tag, id))
              fail(409, 'Tag conflicts with another ID');
            repository.run('INSERT INTO trolley_tags(tag,trolley) VALUES (?,?)', tag, id);
          }
        } else fail(404, 'Unknown master type');
        repository.audit(user, 'Master created', id, { kind });
      });
    },
    state(user) {
      return {
        user,
        limits: repository.get('SELECT transit_limit,tolerance FROM plant_settings WHERE id=1'),
        locations: repository.all('SELECT * FROM locations ORDER BY id'),
        products: repository.all('SELECT * FROM products ORDER BY id'),
        activeMovements: repository.all(
          "SELECT m.*, u.name AS requester FROM movements m JOIN users u ON m.requested_by = u.id WHERE state IN ('Pending', 'In Transit') ORDER BY m.id DESC",
        ),
        trolleys: repository.all(
          `SELECT t.*,i.result AS inspection,i.created AS checked FROM trolleys t LEFT JOIN inspections i ON i.id=(SELECT id FROM inspections WHERE trolley=t.id ORDER BY created DESC,id DESC LIMIT 1) ORDER BY t.id`,
        ),
        jobs: repository.all(
          `SELECT j.*,
        (SELECT MAX(id) FROM job_photos WHERE job=j.id AND phase='Before') AS before_photo,
        (SELECT MAX(id) FROM job_photos WHERE job=j.id AND phase='After') AS after_photo,u.name AS reported_by,v.name AS assigned_to FROM jobs j JOIN users u ON j.reporter=u.id LEFT JOIN users v ON j.technician=v.id WHERE stage<>'Closed' OR closed>=? ORDER BY due`,
          Date.now() - 86400000,
        ),
        performance: repository.all(
          `SELECT date(created / 1000,'unixepoch') AS day,COUNT(*) AS requested,
          SUM(state='Received') AS received,SUM(state='Rejected') AS rejected
          FROM movements WHERE created>=? GROUP BY day ORDER BY day`,
          Math.floor(Date.now() / 86400000) * 86400000 - 6 * 86400000,
        ),
        holds: repository.all("SELECT * FROM movements WHERE judgement='Hold'"),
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

import { fail } from '../errors.mjs';
import { integer, requiredText, finiteNumber } from '../validation.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';

/** Policy is configured by the plant; defaults preserve existing installations. */
export function policyService(repository) {
  const settings = () => repository.get('SELECT * FROM plant_settings WHERE id = 1');
  return {
    settings,
    describe(user) {
      requireRole(user, MANAGER_ROLES);
      return {
        settings: settings(),
        categories: repository.all(
          'SELECT * FROM trolley_categories ORDER BY trolley_type, category',
        ),
        routes: repository.all(
          'SELECT * FROM allowed_routes ORDER BY source, destination, category',
        ),
        scopes:
          user.role === 'Admin'
            ? repository.all('SELECT * FROM user_locations ORDER BY user_id, location')
            : [],
      };
    },
    configure(user, input) {
      requireRole(user, ['Admin']);
      for (const key of ['enforce_routes', 'enforce_categories', 'scope_operations']) {
        if (typeof input[key] !== 'boolean') fail(400, `Provide a boolean for ${key}`);
      }
      repository.transaction(() => {
        const previous = settings();
        const limit = integer(input.transit_limit ?? previous.transit_limit, 'transit limit', 0);
        const tolerance = finiteNumber(input.tolerance ?? previous.tolerance, 'quantity tolerance');
        if (tolerance > 100) fail(400, 'Tolerance must be between 0 and 100%');
        repository.run(
          'UPDATE plant_settings SET enforce_routes = ?, enforce_categories = ?, scope_operations = ?,transit_limit=?,tolerance=? WHERE id = 1',
          Number(input.enforce_routes),
          Number(input.enforce_categories),
          Number(input.scope_operations),
          limit,
          tolerance,
        );
        repository.audit(user, 'Plant policy updated', 'plant', { previous, current: input });
      });
    },
    addRule(user, kind, input) {
      requireRole(user, MANAGER_ROLES);
      repository.transaction(() => {
        if (kind === 'categories') {
          repository.run(
            'INSERT INTO trolley_categories VALUES (?, ?) ON CONFLICT(trolley_type, category) DO NOTHING',
            requiredText(input.trolley_type, 'trolley type'),
            requiredText(input.category, 'category'),
          );
        } else if (kind === 'routes') {
          const source = requiredText(input.source, 'source');
          const destination = requiredText(input.destination, 'destination');
          if (source === destination) fail(400, 'Route must have different locations');
          for (const id of [source, destination]) {
            if (!repository.get('SELECT id FROM locations WHERE id = ?', id))
              fail(400, 'Unknown route location');
          }
          repository.run(
            `INSERT INTO allowed_routes VALUES (?, ?, ?, ?)
            ON CONFLICT(source, destination, category) DO UPDATE SET requires_quality = excluded.requires_quality`,
            source,
            destination,
            requiredText(input.category, 'category'),
            Number(input.requires_quality === true),
          );
        } else if (kind === 'scopes') {
          requireRole(user, ['Admin']);
          const userId = integer(input.user_id, 'user ID');
          const location = requiredText(input.location, 'location');
          if (
            !repository.get('SELECT id FROM users WHERE id = ?', userId) ||
            !repository.get('SELECT id FROM locations WHERE id = ?', location)
          ) {
            fail(400, 'Unknown user or location');
          }
          repository.run(
            `INSERT INTO user_locations VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id, location) DO UPDATE SET can_depart = excluded.can_depart, can_receive = excluded.can_receive`,
            userId,
            location,
            Number(input.can_depart === true),
            Number(input.can_receive === true),
          );
        } else fail(404, 'Unknown policy rule');
        repository.audit(user, 'Plant rule configured', kind, input);
      });
    },
    checkTransitLimit() {
      const { transit_limit } = settings();
      if (
        transit_limit &&
        repository.get("SELECT COUNT(*) AS n FROM movements WHERE state='In Transit'").n >=
          transit_limit
      )
        fail(409, 'Transit limit reached. Confirm arrivals before departing.');
    },
    requireLocation(user, location, action) {
      if (user.role === 'Admin' || !settings().scope_operations) return;
      const scope = repository.get(
        'SELECT * FROM user_locations WHERE user_id = ? AND location = ?',
        user.id,
        location,
      );
      const permitted = action === 'depart' ? scope?.can_depart : scope?.can_receive;
      if (!permitted) fail(403, `Your account cannot ${action} at this location`);
    },
    evaluate(trolley, destination, product, quantity, batch) {
      const currentSettings = settings();
      const flags = [];
      if (quantity > 0 && trolley.unit !== product.unit)
        fail(400, 'Product and trolley capacity units must match');
      if (
        quantity > 0 &&
        currentSettings.enforce_categories &&
        !repository.get(
          'SELECT category FROM trolley_categories WHERE trolley_type = ? AND category = ?',
          trolley.type,
          product.category,
        )
      ) {
        flags.push('Product category is not approved for this trolley type');
      }
      const category = quantity > 0 ? product.category : 'Empty';
      const route = repository.get(
        'SELECT * FROM allowed_routes WHERE source = ? AND destination = ? AND category = ?',
        trolley.location,
        destination,
        category,
      );
      if (currentSettings.enforce_routes && !route)
        flags.push('Route is not approved for this product category');
      if (
        quantity > 0 &&
        trolley.qty > 0 &&
        (trolley.product !== product.id || trolley.batch !== batch)
      ) {
        flags.push('Declared product or batch differs from the current trolley load');
      }
      return { flags, requiresQuality: Boolean(route?.requires_quality) };
    },
  };
}

import { fail } from '../errors.mjs';
import { integer, requiredText, finiteNumber } from '../validation.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';

/** Policy is configured by the plant; defaults preserve existing installations. */
export function policyService(repository) {
  const settings = async () => await repository.settings();
  return {
    settings,
    async describe(user) {
      requireRole(user, MANAGER_ROLES);
      return {
        settings: await settings(),
        categories: await repository.categories(),
        routes: await repository.routes(),
        scopes: user.role === 'Admin' ? await repository.scopes() : [],
      };
    },
    async configure(user, input) {
      requireRole(user, ['Admin']);
      for (const key of ['enforce_routes', 'enforce_categories', 'scope_operations']) {
        if (typeof input[key] !== 'boolean') fail(400, `Provide a boolean for ${key}`);
      }
      await repository.transaction(async () => {
        const previous = await settings();
        const limit = integer(input.transit_limit ?? previous.transit_limit, 'transit limit', 0);
        const tolerance = finiteNumber(input.tolerance ?? previous.tolerance, 'quantity tolerance');
        if (tolerance > 100) fail(400, 'Tolerance must be between 0 and 100%');
        await repository.setPolicy(
          Number(input.enforce_routes),
          Number(input.enforce_categories),
          Number(input.scope_operations),
          limit,
          tolerance,
        );
        await repository.audit(user, 'Plant policy updated', 'plant', { previous, current: input });
      });
    },
    async addRule(user, kind, input) {
      requireRole(user, MANAGER_ROLES);
      await repository.transaction(async () => {
        if (kind === 'categories') {
          await repository.addCategory(
            requiredText(input.trolley_type, 'trolley type'),
            requiredText(input.category, 'category'),
          );
        } else if (kind === 'routes') {
          const source = requiredText(input.source, 'source');
          const destination = requiredText(input.destination, 'destination');
          if (source === destination) fail(400, 'Route must have different locations');
          for (const id of [source, destination]) {
            if (!(await repository.locationExists(id))) fail(400, 'Unknown route location');
          }
          await repository.setRoute(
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
            !(await repository.userExists(userId)) ||
            !(await repository.locationExists(location))
          ) {
            fail(400, 'Unknown user or location');
          }
          await repository.setScope(
            userId,
            location,
            Number(input.can_depart === true),
            Number(input.can_receive === true),
          );
        } else fail(404, 'Unknown policy rule');
        await repository.audit(user, 'Plant rule configured', kind, input);
      });
    },
    async checkTransitLimit() {
      const { transit_limit } = await settings();
      if (transit_limit && (await repository.transitCount()).n >= transit_limit)
        fail(409, 'Transit limit reached. Confirm arrivals before departing.');
    },
    async requireLocation(user, location, action) {
      if (user.role === 'Admin' || !(await settings()).scope_operations) return;
      const scope = await repository.scope(user.id, location);
      const permitted = action === 'depart' ? scope?.can_depart : scope?.can_receive;
      if (!permitted) fail(403, `Your account cannot ${action} at this location`);
    },
    async evaluate(trolley, destination, product, quantity, batch) {
      const currentSettings = await settings();
      const flags = [];
      if (quantity > 0 && trolley.unit !== product.unit)
        fail(400, 'Product and trolley capacity units must match');
      if (
        quantity > 0 &&
        currentSettings.enforce_categories &&
        !(await repository.category(trolley.type, product.category))
      ) {
        flags.push('Product category is not approved for this trolley type');
      }
      const category = quantity > 0 ? product.category : 'Empty';
      const route = await repository.route(trolley.location, destination, category);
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

import { fail } from '../errors.mjs';
import { requiredText, finiteNumber, integer } from '../validation.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';

import { schedule } from './operations.mjs';

export function masterService(repository) {
  return {
    async create(user, kind, input) {
      requireRole(user, MANAGER_ROLES);
      const id = requiredText(input.id, 'ID', 40);
      await repository.transaction(async () => {
        if (kind === 'locations') {
          await repository.insertLocation(
            id,
            requiredText(input.name, 'name'),
            input.external === true ? 1 : 0,
            integer(input.minimum ?? 0, 'minimum stock', 0),
          );
        } else if (kind === 'products') {
          await repository.insertProduct(
            id,
            requiredText(input.name, 'name'),
            requiredText(input.category || 'Unspecified', 'category'),
            requiredText(input.unit || 'pcs', 'unit', 20),
          );
        } else if (kind === 'trolleys') {
          const location = requiredText(input.location, 'location');
          if (!(await repository.locationExists(location))) fail(400, 'Unknown location');
          const assetKind = input.kind ?? 'Trolley';
          if (!['Trolley', 'Bin'].includes(assetKind)) fail(400, 'Invalid asset kind');
          if (await repository.conflictingTag(id, id)) fail(409, 'ID already used as a tag');
          await repository.insertTrolley(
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
          await repository.setTrolleyDetails(
            input.purchased || null,
            input.costCentre ? requiredText(input.costCentre, 'cost centre') : null,
            input.maxKg ? finiteNumber(input.maxKg, 'maximum weight', 0.01) : null,
            id,
          );
          if (input.days !== undefined && input.days !== '')
            await schedule(repository, user, id, input.days);
          if (input.tag) {
            requireRole(user, ['Admin']);
            const tag = requiredText(input.tag, 'tag', 128);
            if (await repository.conflictingId(tag, id)) fail(409, 'Tag conflicts with another ID');
            await repository.insertTag(tag, id);
          }
        } else fail(404, 'Unknown master type');
        await repository.audit(user, 'Master created', id, { kind });
      });
    },
    async state(user) {
      return {
        user,
        limits: await repository.limits(),
        locations: await repository.locations(),
        products: await repository.products(),
        activeMovements: await repository.activeMovements(),
        trolleys: await repository.fleet(),
        jobs: await repository.recentJobs(Date.now() - 86400000),
        performance: await repository.performance(
          Math.floor(Date.now() / 86400000) * 86400000 - 6 * 86400000,
        ),
        holds: await repository.holds(),
        movements: await repository.recentMovements(),
        audit: MANAGER_ROLES.includes(user.role) ? await repository.recentAudit() : [],
      };
    },
  };
}

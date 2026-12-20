import { fail } from '../errors.mjs';
import { requiredText, finiteNumber, integer } from '../validation.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';

import { importMasters, locationFields, productFields } from './master-import.mjs';
import { schedule, validatePhoto } from './operations.mjs';

export function masterService(repository, policies) {
  async function createRecord(user, kind, id, input) {
    if (kind === 'locations') {
      await repository.insertLocation(
        id,
        requiredText(input.name, 'name'),
        input.external === true ? 1 : 0,
        integer(input.minimum ?? 0, 'minimum stock', 0),
      );
      await repository.saveLocation(id, locationFields(input));
    } else if (kind === 'products') {
      await repository.insertProduct(
        id,
        requiredText(input.name, 'name'),
        requiredText(input.category || 'Unspecified', 'category'),
        requiredText(input.unit || 'pcs', 'unit', 20),
      );
      await repository.saveProduct(id, productFields({ ...input, id }));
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
  }
  return {
    import: (user, input) => importMasters(repository, user, input, createRecord),
    async create(user, kind, input) {
      requireRole(user, MANAGER_ROLES);
      const id = requiredText(input.id, 'ID', 40);
      return repository.transaction(() => createRecord(user, kind, id, input));
    },
    async edit(user, input) {
      requireRole(user, MANAGER_ROLES);
      const id = requiredText(input.trolley, 'asset', 40);
      return repository.transaction(async () => {
        const t = await repository.trolley(id);
        if (!t || t.version !== integer(input.version, 'version'))
          fail(409, 'Asset changed. Refresh and retry');
        if ((await repository.openMovement(id)) || (await repository.heldMovement(id)))
          fail(409, 'Resolve the open movement or hold first');
        if (input.deactivate && (t.qty || (await repository.openJob(id))))
          fail(409, 'Unload the asset and resolve repairs first');
        const fields = {
          type: requiredText(input.type, 'type'),
          capacity: finiteNumber(input.capacity, 'capacity', Math.max(1, t.qty)),
          active: input.deactivate ? 0 : t.active,
        };
        if (input.photo) {
          validatePhoto(input.photo);
          await repository.saveAssetPhoto(id, input.photo);
        }
        await repository.saveAsset(id, fields);
        await repository.audit(user, 'Asset updated', id, fields);
      });
    },
    async update(user, action, input) {
      requireRole(
        user,
        action === 'inspections' ? [...MANAGER_ROLES, 'Quality User'] : MANAGER_ROLES,
      );
      const id = requiredText(action === 'inspections' ? input.trolley : input.id, 'ID', 40);
      await repository.transaction(async () => {
        let details;
        if (action === 'locations/area') {
          const l = await repository.location(id);
          if (!l) fail(404, 'Unknown location');
          details = locationFields({ ...l, area: requiredText(input.area, 'area') });
          await repository.saveLocation(id, details);
        } else if (action === 'products/details') {
          const p = await repository.product(id);
          if (!p) fail(404, 'Unknown product');
          details = productFields({ ...p, ...input, id, name: p.name, category: p.category });
          await repository.saveProduct(id, details);
        } else {
          const t = await repository.trolley(id);
          if (
            !t?.active ||
            (await repository.openMovement(id)) ||
            (await repository.heldMovement(id))
          )
            fail(409, 'Choose a stationary active asset with no hold');
          if (input.version !== undefined && input.version !== t.version)
            fail(409, 'Asset changed. Refresh and retry');
          if (action === 'inspections') {
            await policies.requireLocation(user, t.location, 'receive');
            if (
              !t.product ||
              input.version !== t.version ||
              input.product !== t.product ||
              input.batch !== t.batch
            )
              fail(409, 'Verify the current load');
            if (!['Passed', 'Failed', 'Pending'].includes(input.result))
              fail(400, 'Choose an inspection result');
            details = {
              trolley: id,
              version: t.version,
              product: t.product,
              batch: t.batch,
              result: input.result,
              inspector: user.id,
              recorded: Date.now(),
            };
            await repository.saveInspection(details);
          } else {
            if (!['Maintenance', 'Operational', 'Inactive'].includes(input.disposition))
              fail(400, 'Unknown service status');
            if (await repository.openJob(id)) fail(409, 'Finish maintenance first');
            details = { disposition: input.disposition };
            const i = (await repository.loadInspections()).find(
              (i) => i.trolley === id && i.version === t.version,
            );
            if (input.disposition === 'Inactive') {
              if (t.qty) fail(409, 'Unload first');
              await repository.saveAsset(id, { type: t.type, capacity: t.capacity, active: 0 });
            } else {
              const status =
                input.disposition === 'Maintenance'
                  ? 'Maintenance'
                  : (await repository.location(t.location)).external
                    ? 'Outside Plant'
                    : t.qty
                      ? 'In Use'
                      : 'Available';
              await repository.setDisposition(id, input.disposition, status);
            }
            if (i) await repository.saveInspection({ ...i, version: t.version + 1 });
          }
        }
        await repository.audit(user, action, id, details);
      });
    },
    async state(user) {
      const cycles = await repository.cycles(),
        arrivals = await repository.lastArrivals();
      const last = new Map(arrivals.map((a) => [a.trolley, a]));
      const inspections = new Map((await repository.loadInspections()).map((i) => [i.trolley, i]));
      const fleet = await repository.fleet();
      for (const t of fleet) {
        const arrival = last.get(t.id),
          i = inspections.get(t.id);
        t.last_receiver = arrival?.last_receiver;
        t.last_source = arrival?.last_source;
        t.inspection_result = i?.version === t.version ? i.result : null;
      }
      return {
        user,
        openReturns: cycles.filter((c) => !c.returned_at),
        incidents: await repository.incidents(),
        notices: await repository.notices(user.id),
        limits: await repository.limits(),
        locations: await repository.locations(),
        products: await repository.products(),
        activeMovements: await repository.activeMovements(),
        trolleys: fleet,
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

import { randomUUID } from 'node:crypto';
import { requireReady, reportFault } from './operations.mjs';
import { fail } from '../errors.mjs';
import { requiredText, finiteNumber, integer } from '../validation.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';

/** All state transitions happen in a transaction, with optimistic version checks. */
export function movementService(repository, policies) {
  return {
    async atStation(user, stationId, id) {
      const station = requiredText(stationId, 'station', 40);
      const trolley = await repository.activeTrolley(id);
      if (!trolley) fail(409, 'This asset is inactive. Complete commissioning first.');
      const open = await repository.openMovement(id);
      if (open) {
        const move = await repository.movement(open.id);
        if (move.state === 'Pending') fail(409, 'Movement awaiting approval');
        if (station !== move.destination)
          fail(409, 'Expected at ' + move.destination + '. Check the station label.');
        await policies.requireLocation(user, station, 'receive');
        return { id, action: 'receive', movement: move.id };
      }
      if (station !== trolley.location)
        fail(
          409,
          'Last confirmed at ' +
            trolley.location +
            '. Check the station or record departure there first.',
        );
      await policies.requireLocation(user, station, 'depart');
      await requireReady(repository, id);
      return { id, action: 'depart' };
    },
    async request(user, input, preview = false) {
      const trolley = requiredText(input.trolley, 'trolley');
      const station =
        input.station === undefined ? null : requiredText(input.station, 'station', 40);
      if (station && input.completed) fail(400, 'Scan at the destination to confirm receipt');
      const destination = requiredText(input.destination, 'destination');
      const key = preview ? null : requiredText(input.key, 'request key', 100);
      const quantity = finiteNumber(input.qty, 'quantity');
      const version = integer(input.version, 'version');
      const expected = integer(input.expected, 'expected return time');
      const product = input.product ? requiredText(input.product, 'product') : null;
      const batch = typeof input.batch === 'string' ? input.batch.trim() : '';
      if (batch.length > 120 || (quantity > 0 && (!product || !batch)))
        fail(400, 'A load requires a product and batch');
      const exceptionReason =
        typeof input.exceptionReason === 'string' ? input.exceptionReason.trim() : '';
      if (exceptionReason.length > 500) fail(400, 'Exception reason is too long');
      if (quantity === 0 && product) fail(400, 'Select Empty trolley when quantity is zero');
      const return_due = input.returnDue ? integer(input.returnDue, 'return time') : null;
      const revision_of = input.revision ? integer(input.revision, 'original request') : null;
      const remarks = input.remarks ? requiredText(input.remarks, 'remarks', 500) : '';
      const movement_type = input.movement_type || 'Transfer';
      if (
        ![
          'Transfer',
          'Issue',
          'Return',
          'Dispatch',
          'Receipt',
          'Production',
          'Assembly',
          'Quality',
          'Maintenance',
          'Relocation',
        ].includes(movement_type)
      )
        fail(400, 'Unknown movement type');
      const payload = JSON.stringify({
        trolley,
        destination,
        quantity,
        version,
        expected,
        product,
        batch,
        exceptionReason,
        user: user.id,
        ...(station ? { station } : {}),
        ...(return_due || revision_of || remarks || input.movement_type || input.completed
          ? { return_due, revision_of, remarks, movement_type, completed: input.completed === true }
          : {}),
      });

      return await repository.transaction(async () => {
        // Matching retries still succeed after the requested arrival time has passed.
        const previous = !preview && (await repository.movementForKey(key));
        if (previous) {
          if (previous.payload !== payload)
            fail(409, 'Request key already used with different data');
          return previous;
        }
        if (expected <= Date.now()) fail(400, 'Expected time must be in the future');
        const current = await repository.activeTrolley(trolley);
        const location = await repository.location(destination);
        if (!current || !location) fail(400, 'Unknown trolley or destination');
        if (station && station !== current.location)
          fail(409, 'Scanned station does not match the trolley source');
        if (current.disposition === 'Maintenance') fail(409, 'Asset is under maintenance');
        const externalSource = (await repository.location(current.location)).external;
        if (expected > 8640000000000000 || return_due > 8640000000000000)
          fail(400, 'Invalid deadline');
        if (return_due && (externalSource || !location.external || return_due <= expected))
          fail(400, 'Return must follow an outside delivery');
        if (revision_of) {
          const prior = await repository.movement(revision_of);
          if (
            !prior?.correction ||
            prior.requested_by !== user.id ||
            prior.trolley !== trolley ||
            (await repository.revision(revision_of))
          )
            fail(409, 'Choose your own uncorrected request');
        }
        await requireReady(repository, trolley);
        await policies.requireLocation(user, current.location, 'depart');
        if (current.version !== version) fail(409, 'Trolley changed. Refresh and retry');
        if (current.location === destination) fail(400, 'Choose a different destination');
        if (quantity > current.capacity) fail(400, 'Quantity exceeds trolley capacity');
        if (product && !(await repository.productExists(product))) fail(400, 'Unknown product');
        if (await repository.openMovement(trolley)) {
          fail(409, 'Trolley already has an open movement');
        }
        const productRecord = product ? await repository.product(product) : null;
        const evaluation = await policies.evaluate(
          current,
          destination,
          productRecord,
          quantity,
          batch,
        );
        if (!location.external && !evaluation.requiresQuality && !evaluation.flags.length)
          await policies.checkTransitLimit();
        if (preview) return { ...evaluation, external: Boolean(location.external) };
        if (evaluation.flags.length && exceptionReason.length < 10) {
          fail(
            400,
            `Policy mismatch: ${evaluation.flags.join('; ')}. Provide a reason of at least 10 characters to request an exception`,
          );
        }
        const status =
          location.external || evaluation.flags.length || evaluation.requiresQuality
            ? 'Pending'
            : 'In Transit';
        const inserted = await repository.insertMovement(
          trolley,
          current.location,
          destination,
          product,
          batch,
          quantity,
          status,
          user.id,
          Date.now(),
          expected,
          key,
          payload,
          version,
          JSON.stringify(evaluation.flags),
          exceptionReason,
          Number(evaluation.requiresQuality),
        );
        await repository.movementDetails(inserted.lastInsertRowid, {
          return_due,
          movement_type,
          remarks,
          revision_of,
        });
        if (input.completed === true && status !== 'In Transit')
          fail(409, 'An independent approval is required before arrival');
        if (status === 'In Transit') {
          await repository.depart(product, batch, quantity, trolley);
        }
        await repository.audit(user, 'Movement requested', trolley, {
          movement: inserted.lastInsertRowid,
          source: current.location,
          destination,
          status,
          station,
        });
        if (input.completed === true)
          return transition(user, inserted.lastInsertRowid, 'receive', {});
        return await repository.movement(inserted.lastInsertRowid);
      });
    },
    transition: (user, id, action, input = {}) =>
      repository.transaction(() => transition(user, id, action, input)),
  };
  async function transition(user, id, action, input) {
    const movement = await repository.movement(integer(id, 'movement ID'));
    if (!movement) fail(404, 'Movement not found');
    const trolley = await repository.trolley(movement.trolley);
    if (action === 'receive' || action === 'resolve') {
      await policies.requireLocation(user, movement.destination, 'receive');
      const resolving = action === 'resolve';
      const station =
        input.station === undefined ? null : requiredText(input.station, 'station', 40);
      if (
        station &&
        (station !== movement.destination || input.scannedTrolley !== movement.trolley)
      )
        fail(409, 'Scanned station or trolley does not match this arrival');
      if (resolving) {
        requireRole(user, ['Admin', 'Quality User']);
        if (movement.judgement !== 'Hold') fail(409, 'This receipt is not on hold');
      } else {
        if (movement.state !== 'In Transit')
          fail(409, 'Only an in-transit movement can be received');
        if (trolley.version !== movement.version + 1) fail(409, 'Trolley state changed');
      }
      const verdict = input.judgement ?? 'Accept';
      if (
        !(
          resolving
            ? ['Accept', 'Reject']
            : ['Accept', 'Deviation', 'Hold', 'Reject', 'Asset fault']
        ).includes(verdict)
      )
        fail(400, 'Invalid receipt judgement');
      const note = verdict === 'Accept' ? '' : requiredText(input.note, 'receipt reason', 500);
      const counted = resolving
        ? movement.counted
        : finiteNumber(input.counted ?? movement.qty, 'received quantity');
      const issue =
        verdict === 'Accept' ? null : requiredText(input.issue || 'Other', 'receipt issue', 80);
      if (counted !== movement.qty && verdict === 'Accept' && !resolving)
        fail(400, 'Record a deviation or hold the load');
      if (
        !['Hold', 'Reject'].includes(verdict) &&
        (counted > trolley.capacity || (counted > 0 && !movement.product))
      )
        fail(400, 'Check product and capacity before accepting the load');
      if (
        verdict === 'Deviation' &&
        Math.abs(counted - movement.qty) * 100 >
          movement.qty * (await policies.settings()).tolerance + 1e-8
      )
        fail(400, 'Quantity outside tolerance. Hold for quality review or reject.');
      if (verdict === 'Asset fault' && counted !== movement.qty)
        fail(400, 'Resolve quantity differences before transferring a load');
      const destination = movement.destination;
      const external = (await repository.externalLocation(destination)).external;
      let spare = null;
      if (verdict === 'Asset fault') {
        if (counted > 0) {
          spare = requiredText(input.spare, 'replacement asset');
          await requireReady(repository, spare);
          const target = await repository.availableSpare(spare, destination, spare);
          if (
            !target ||
            target.capacity < counted ||
            target.unit !== trolley.unit ||
            target.type !== trolley.type
          )
            fail(409, 'Choose an available matching spare with enough capacity at the destination');
          await repository.loadSpare(movement.product, movement.batch, counted, spare);
          await repository.clearLoad(trolley.id);
        }
        await reportFault(repository, user, trolley.id, note);
      }
      await repository.recordReceipt(
        verdict === 'Reject' ? 'Rejected' : 'Received',
        Date.now(),
        user.id,
        verdict,
        note,
        spare,
        counted,
        issue,
        movement.id,
      );
      if (!spare && !['Hold', 'Reject'].includes(verdict)) {
        await repository.setLoad(
          counted,
          counted ? movement.product : null,
          counted ? movement.batch : '',
          trolley.id,
        );
      }
      const status = external
        ? 'Outside Plant'
        : (verdict === 'Reject' ? movement.qty : counted) > 0 && !spare
          ? 'In Use'
          : 'Available';
      await repository.arrive(destination, status, trolley.id);
      if (verdict === 'Reject') {
        await policies.requireLocation(user, destination, 'depart');
        const expected = integer(input.expected, 'expected return');
        if (expected <= Date.now()) fail(400, 'Choose a future return time');
        const load = movement.product ? await repository.product(movement.product) : null;
        const evaluation = await policies.evaluate(
          { ...trolley, location: destination },
          movement.source,
          load,
          movement.qty,
          movement.batch,
        );
        await repository.insertReturn(
          trolley.id,
          destination,
          movement.source,
          movement.product,
          movement.batch,
          movement.qty,
          user.id,
          Date.now(),
          expected,
          randomUUID(),
          '{}',
          trolley.version + 1,
          JSON.stringify(evaluation.flags),
          note,
          Number(evaluation.requiresQuality),
        );
      }
      await repository.audit(
        user,
        resolving ? 'Quality decision' : 'Receipt judgement',
        trolley.id,
        {
          movement: id,
          station,
          verdict,
          note,
          spare,
          counted,
          issue,
        },
      );
    } else if (['approve', 'reject', 'correct'].includes(action)) {
      const flags = JSON.parse(movement.policy_flags);
      const destination = await repository.externalLocation(movement.destination);
      const allowedRoles = movement.requires_quality
        ? flags.length || destination.external
          ? ['Admin']
          : ['Admin', 'Quality User']
        : MANAGER_ROLES;
      requireRole(user, allowedRoles);
      await policies.requireLocation(user, movement.destination, 'receive');
      const decisionReason = typeof input.reason === 'string' ? input.reason.trim() : '';
      if (
        action === 'approve' &&
        flags.length &&
        (decisionReason.length < 10 || decisionReason.length > 500)
      ) {
        fail(400, 'Approving a policy exception requires a reason of 10 to 500 characters');
      }
      if (decisionReason.length > 500) fail(400, 'Decision reason is too long');
      if (movement.requested_by === user.id)
        fail(403, 'Another authorized user must approve or reject your request');
      if (movement.state !== 'Pending') fail(409, 'Request already decided');
      if (trolley.version !== movement.version) fail(409, 'Trolley state changed');
      if (action === 'approve') {
        await requireReady(repository, trolley.id);
        await policies.checkTransitLimit();
      }
      if (action === 'correct') {
        if (!decisionReason) fail(400, 'Enter a correction reason');
        await repository.correction(id);
        await repository.notify(
          movement.requested_by,
          trolley.id,
          'Correction requested · ' + decisionReason,
          Date.now(),
        );
      }
      await repository.decide(
        action === 'approve' ? 'In Transit' : 'Rejected',
        user.id,
        decisionReason,
        movement.id,
      );
      if (action === 'approve') {
        await repository.depart(movement.product, movement.batch, movement.qty, movement.trolley);
      }
    } else fail(400, 'Unknown movement action');
    await repository.audit(user, `Movement ${action}`, movement.trolley, {
      movement: movement.id,
    });
    return await repository.movement(movement.id);
  }
}

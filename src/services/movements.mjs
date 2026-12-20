import { randomUUID } from 'node:crypto';
import { requireReady, reportFault } from './operations.mjs';
import { fail } from '../errors.mjs';
import { requiredText, finiteNumber, integer } from '../validation.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';

/** All state transitions happen in a transaction, with optimistic version checks. */
export function movementService(repository, policies) {
  return {
    request(user, input, preview = false) {
      const trolley = requiredText(input.trolley, 'trolley');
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
      });

      return repository.transaction(() => {
        // Matching retries still succeed after the requested arrival time has passed.
        const previous = !preview && repository.get('SELECT * FROM movements WHERE key = ?', key);
        if (previous) {
          if (previous.payload !== payload)
            fail(409, 'Request key already used with different data');
          return previous;
        }
        if (expected <= Date.now()) fail(400, 'Expected time must be in the future');
        const current = repository.get(
          'SELECT * FROM trolleys WHERE id = ? AND active = 1',
          trolley,
        );
        const location = repository.get('SELECT * FROM locations WHERE id = ?', destination);
        if (!current || !location) fail(400, 'Unknown trolley or destination');
        requireReady(repository, trolley);
        policies.requireLocation(user, current.location, 'depart');
        if (current.version !== version) fail(409, 'Trolley changed. Refresh and retry');
        if (current.location === destination) fail(400, 'Choose a different destination');
        if (quantity > current.capacity) fail(400, 'Quantity exceeds trolley capacity');
        if (product && !repository.get('SELECT id FROM products WHERE id = ?', product))
          fail(400, 'Unknown product');
        if (
          repository.get(
            "SELECT id FROM movements WHERE trolley = ? AND state IN ('Pending', 'In Transit')",
            trolley,
          )
        ) {
          fail(409, 'Trolley already has an open movement');
        }
        const productRecord = product
          ? repository.get('SELECT * FROM products WHERE id = ?', product)
          : null;
        const evaluation = policies.evaluate(current, destination, productRecord, quantity, batch);
        if (!location.external && !evaluation.requiresQuality && !evaluation.flags.length)
          policies.checkTransitLimit();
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
        const inserted = repository.run(
          `INSERT INTO movements
          (trolley, source, destination, product, batch, qty, state, requested_by, created, expected, key, payload, version, policy_flags, exception_reason, requires_quality)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        if (status === 'In Transit') {
          repository.run(
            "UPDATE trolleys SET status = 'In Transit', product = ?, batch = ?, qty = ?, version = version + 1 WHERE id = ?",
            product,
            batch,
            quantity,
            trolley,
          );
        }
        repository.audit(user, 'Movement requested', trolley, { destination, status });
        return repository.get('SELECT * FROM movements WHERE id = ?', inserted.lastInsertRowid);
      });
    },
    transition(user, id, action, input = {}) {
      return repository.transaction(() => {
        const movement = repository.get(
          'SELECT * FROM movements WHERE id = ?',
          integer(id, 'movement ID'),
        );
        if (!movement) fail(404, 'Movement not found');
        const trolley = repository.get('SELECT * FROM trolleys WHERE id = ?', movement.trolley);
        if (action === 'receive' || action === 'resolve') {
          policies.requireLocation(user, movement.destination, 'receive');
          const resolving = action === 'resolve';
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
              movement.qty * policies.settings().tolerance + 1e-8
          )
            fail(400, 'Quantity outside tolerance. Hold for quality review or reject.');
          if (verdict === 'Asset fault' && counted !== movement.qty)
            fail(400, 'Resolve quantity differences before transferring a load');
          const destination = movement.destination;
          const external = repository.get(
            'SELECT external FROM locations WHERE id=?',
            destination,
          ).external;
          let spare = null;
          if (verdict === 'Asset fault') {
            if (counted > 0) {
              spare = requiredText(input.spare, 'replacement asset');
              requireReady(repository, spare);
              const target = repository.get(
                `SELECT * FROM trolleys WHERE id=? AND active=1 AND location=? AND status='Available'
                AND NOT EXISTS(SELECT 1 FROM movements WHERE trolley=? AND state IN ('Pending','In Transit'))`,
                spare,
                destination,
                spare,
              );
              if (
                !target ||
                target.capacity < counted ||
                target.unit !== trolley.unit ||
                target.type !== trolley.type
              )
                fail(
                  409,
                  'Choose an available matching spare with enough capacity at the destination',
                );
              repository.run(
                "UPDATE trolleys SET product=?,batch=?,qty=?,status='In Use',version=version+1 WHERE id=?",
                movement.product,
                movement.batch,
                counted,
                spare,
              );
              repository.run(
                "UPDATE trolleys SET product=NULL,batch='',qty=0 WHERE id=?",
                trolley.id,
              );
            }
            reportFault(repository, user, trolley.id, note);
          }
          repository.run(
            `UPDATE movements SET state=?,received=COALESCE(received,?),received_by=COALESCE(received_by,?),judgement=?,receipt_note=?,spare=?,counted=?,receipt_issue=? WHERE id=?`,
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
            repository.run(
              'UPDATE trolleys SET qty=?,product=?,batch=? WHERE id=?',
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
          repository.run(
            'UPDATE trolleys SET location=?,status=?,version=version+1 WHERE id=?',
            destination,
            status,
            trolley.id,
          );
          if (verdict === 'Reject') {
            policies.requireLocation(user, destination, 'depart');
            const expected = integer(input.expected, 'expected return');
            if (expected <= Date.now()) fail(400, 'Choose a future return time');
            const load = movement.product
              ? repository.get('SELECT * FROM products WHERE id=?', movement.product)
              : null;
            const evaluation = policies.evaluate(
              { ...trolley, location: destination },
              movement.source,
              load,
              movement.qty,
              movement.batch,
            );
            repository.run(
              `INSERT INTO movements(trolley,source,destination,product,batch,qty,state,requested_by,created,expected,key,payload,version,policy_flags,exception_reason,requires_quality)
              VALUES(?,?,?,?,?,?,'Pending',?,?,?,?,?,?,?,?,?)`,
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
          repository.audit(user, resolving ? 'Quality decision' : 'Receipt judgement', trolley.id, {
            movement: id,
            verdict,
            note,
            spare,
            counted,
            issue,
          });
        } else if (action === 'approve' || action === 'reject') {
          const flags = JSON.parse(movement.policy_flags);
          const destination = repository.get(
            'SELECT external FROM locations WHERE id = ?',
            movement.destination,
          );
          const allowedRoles = movement.requires_quality
            ? flags.length || destination.external
              ? ['Admin']
              : ['Admin', 'Quality User']
            : MANAGER_ROLES;
          requireRole(user, allowedRoles);
          policies.requireLocation(user, movement.destination, 'receive');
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
            requireReady(repository, trolley.id);
            policies.checkTransitLimit();
          }
          repository.run(
            'UPDATE movements SET state = ?, approved_by = ?, decision_reason = ? WHERE id = ?',
            action === 'approve' ? 'In Transit' : 'Rejected',
            user.id,
            decisionReason,
            movement.id,
          );
          if (action === 'approve') {
            repository.run(
              "UPDATE trolleys SET status = 'In Transit', product = ?, batch = ?, qty = ?, version = version + 1 WHERE id = ?",
              movement.product,
              movement.batch,
              movement.qty,
              movement.trolley,
            );
          }
        } else fail(400, 'Unknown movement action');
        repository.audit(user, `Movement ${action}`, movement.trolley, { movement: movement.id });
        return repository.get('SELECT * FROM movements WHERE id = ?', movement.id);
      });
    },
  };
}

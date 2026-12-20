import { fail } from '../errors.mjs';
import { integer, requiredText } from '../validation.mjs';
import { MANAGER_ROLES, requireRole } from '../security.mjs';

export async function deadlines(db) {
  const locations = new Map((await db.locations()).map((l) => [l.id, l]));
  const arrivals = new Map((await db.lastArrivals()).map((a) => [a.trolley, a]));
  const moves = new Map((await db.activeMovements()).map((m) => [m.trolley, m]));
  const returns = new Map(
    (await db.cycles()).filter((c) => !c.returned_at).map((c) => [c.trolley, c]),
  );
  const rows = [];
  for (const t of await db.fleet()) {
    const move = moves.get(t.id),
      back = returns.get(t.id),
      arrival = arrivals.get(t.id),
      location = locations.get(t.location);
    const add = (reason, due, owner) =>
      rows.push({ trolley: t.id, location: t.location, reason, due, owner, home: t.home });
    if (move) add('Arrival', move.expected, move.requested_by);
    if (back) add('Return', back.return_due, back.requested_by);
    if (!move && arrival && location?.holding_minutes && t.active && (t.qty || location.external))
      add('Holding time', arrival.received + location.holding_minutes * 60000, arrival.received_by);
  }
  return rows.sort((a, b) => a.due - b.due);
}

export function followUp(db, user, input) {
  return db.transaction(async () => {
    const now = Date.now(),
      action = input.action;
    if (action === 'read') {
      await db.readNotice(user.id, integer(input.id, 'notification'));
      return;
    }
    if (action === 'remind') {
      requireRole(user, MANAGER_ROLES);
      const row = (await deadlines(db)).find(
        (r) => r.trolley === input.trolley && r.reason === input.reason && r.due <= now,
      );
      if (!row?.owner) fail(409, 'No overdue assignment for this asset');
      const last = await db.lastReminder(row.owner, row.trolley);
      if (last?.created > now - 900000) fail(409, 'A notification was sent in the last 15 minutes');
      await db.notify(row.owner, row.trolley, row.reason + ' overdue', now);
      await db.audit(user, 'Overdue reminder', row.trolley, { recipient: row.owner });
      return;
    }
    if (action === 'raise' || action === 'verify') {
      const trolley = requiredText(input.trolley, 'asset', 40);
      const t = await db.trolley(trolley);
      if (!t) fail(404, 'Unknown asset');
      const verification = action === 'verify';
      let issue, priority;
      if (verification) {
        const product = requiredText(input.product, 'product'),
          batch = requiredText(input.batch, 'batch');
        if (!(await db.product(product))) fail(400, 'Unknown product');
        const matched = product === t.product && batch === t.batch;
        await db.audit(user, 'Product verification', trolley, {
          matched,
          product,
          batch,
          version: t.version,
        });
        if (matched) return { matched };
        issue = 'Load mismatch · ' + product + ' / ' + batch + ' · version ' + t.version;
        priority = 'High';
      } else {
        issue = requiredText(input.issue, 'issue', 500);
        priority = input.priority;
        if (!['Normal', 'High', 'Critical'].includes(priority)) fail(400, 'Choose a priority');
      }
      if (
        (await db.incidents()).some(
          (i) => i.trolley === trolley && i.issue === issue && i.stage !== 'Resolved',
        )
      )
        fail(409, 'This alert is already open');
      const result = await db.addIncident({
        trolley,
        issue,
        priority,
        reporter: user.id,
        created: now,
        stage: 'Open',
        updated: now,
        actor: user.id,
        note: '',
      });
      for (const u of await db.users())
        if (u.active && u.id !== user.id && MANAGER_ROLES.includes(u.role))
          await db.notify(u.id, trolley, issue, now);
      await db.audit(user, 'Alert raised', trolley, {
        issue,
        priority,
        id: result.lastInsertRowid,
      });
      return { matched: false };
    }
    requireRole(user, [...MANAGER_ROLES, 'Quality User']);
    const i = await db.incident(integer(input.id, 'alert'));
    if (!i || i.version !== integer(input.version, 'version'))
      fail(409, 'Alert changed. Refresh and retry');
    const stage = new Map([
      ['acknowledge', 'Acknowledged'],
      ['resolve', 'Resolved'],
      ['reopen', 'Open'],
    ]).get(action);
    if (!stage || (action === 'reopen') !== (i.stage === 'Resolved') || stage === i.stage)
      fail(409, 'Invalid alert transition');
    if (stage === 'Resolved' && i.issue.startsWith('Load mismatch ·') && user.id === i.reporter)
      fail(403, 'Another person must review the mismatch');
    const note = stage === 'Acknowledged' ? '' : requiredText(input.note, 'decision', 500);
    await db.editIncident(i.id, { actor: user.id, stage, updated: now, note });
    await db.notify(i.reporter, i.trolley, stage + ' · ' + (note || i.issue), now);
    await db.audit(user, 'Alert ' + stage, i.trolley, { id: i.id, note });
  });
}

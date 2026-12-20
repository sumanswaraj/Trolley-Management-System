import { deadlines } from './follow-up.mjs';
import { fail } from '../errors.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';

function positiveParameter(value, label, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  if (value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1 || number > maximum)
    fail(400, `Invalid ${label}`);
  return number;
}

async function reportFilters(db, query) {
  const filters = Object.fromEntries(query);
  const type = filters.movementType;
  if (type) {
    if (
      ![
        'Outbound',
        'Inbound',
        'Store',
        'Production',
        'Assembly',
        'Quality',
        'FG Storage',
        'Other',
      ].includes(type)
    )
      fail(400, 'Unknown area');
    filters.destinations = (await db.locations())
      .filter((l) =>
        l.external ? type === 'Outbound' : type === 'Inbound' || (l.area || 'Other') === type,
      )
      .map((l) => l.id);
  }
  return filters;
}
function timing(rows, actual, due) {
  return group(rows, (r) => day(r[actual])).map(([day, records]) => ({
    day,
    completed: records.length,
    on_time: records.filter((r) => r[actual] <= r[due]).length,
  }));
}
export function reportService(repository) {
  return {
    async history(user, kind, query) {
      const limit = positiveParameter(query.get('limit'), 'limit', 50, 100);
      const cursor = positiveParameter(query.get('before'), 'cursor', null);
      const from = positiveParameter(query.get('from'), 'start time', null);
      const to = positiveParameter(query.get('to'), 'end time', null);
      if (from && to && from > to) fail(400, 'Start time must not exceed end time');
      if (kind === 'audit') requireRole(user, MANAGER_ROLES);
      const rows = await repository.history(kind, {
        cursor,
        from,
        to,
        trolley: query.get('trolley'),
        filters: await reportFilters(repository, query),
        limit,
      });
      const more = rows.length > limit;
      const items = rows.slice(0, limit);
      return { items, nextCursor: more ? items.at(-1).id : null };
    },
    async summary(user, query) {
      const from = positiveParameter(query.get('from'), 'start time', Date.now() - 30 * 86400000);
      const to = positiveParameter(query.get('to'), 'end time', Date.now());
      if (from > to) fail(400, 'Start time must not exceed end time');
      const filters = await reportFilters(repository, query);
      const matches = (id) => !filters.destinations || filters.destinations.includes(id);
      const receipts = (await repository.receiptTimes(from, to)).filter((r) =>
        matches(r.destination),
      );
      const cycles = (await repository.cycles()).filter(
        (c) =>
          c.returned_at >= from &&
          c.returned_at <= to &&
          matches(filters.movementType === 'Outbound' ? c.customer_location : c.return_location),
      );
      let totals, daily;
      if (filters.destinations) {
        const rows = await repository.history('movements', { from, to, filters, limit: 20000 });
        if (rows.length > 20000) fail(400, 'Choose a narrower date range');
        const completed = rows.filter((r) => r.received);
        totals = {
          requested: rows.length,
          received: rows.filter((r) => r.state === 'Received').length,
          rejected: rows.filter((r) => r.state === 'Rejected').length,
          mean_receipt_ms: completed.length
            ? completed.reduce((sum, r) => sum + r.received - r.created, 0) / completed.length
            : null,
        };
        daily = group(rows, (r) => day(r.created))
          .map(([day, list]) => ({ day, count: list.length }))
          .reverse();
      } else {
        totals = await repository.totals(from, to);
        daily = await repository.daily(from, to);
      }
      return {
        from,
        to,
        totals,
        daily,
        performance: timing(receipts, 'received', 'expected'),
        returns: timing(cycles, 'returned_at', 'return_due'),
        timezone: 'UTC',
        metric: 'request-to-receipt duration, including approval wait',
      };
    },
  };
}

const iso = (n) => (n ? new Date(n).toISOString().replace('T', ' ').slice(0, 19) : '');
const day = (n) => iso(n).slice(0, 10);
function group(list, key) {
  const groups = new Map();
  for (const row of list) {
    const label = key(row);
    if (!groups.has(label)) groups.set(label, []);
    groups.get(label).push(row);
  }
  return Array.from(groups);
}
export async function reportData(db, plant, query) {
  const kind = query.get('kind') || 'daily';
  const generatedAt = Date.now();
  const report = (title, columns, rows) => ({ title, columns, rows, generatedAt });
  if (kind === 'pm') {
    const { month, rows } = await plant.report(query);
    return report(
      'Preventive maintenance ' + month,
      ['Kind', 'Type', 'Planned', 'Done', 'Overdue', 'On time'],
      rows.map((r) => [r.kind, r.type, r.planned, r.done, r.overdue, r.on_time]),
    );
  }
  if (kind === 'overdue')
    return report(
      'Overdue assets',
      ['Trolley', 'Location', 'Reason', 'Due UTC', 'Minutes late'],
      (await deadlines(db))
        .filter((d) => d.due < generatedAt)
        .map((d) => [
          d.trolley,
          d.location,
          d.reason,
          iso(d.due),
          Math.floor((generatedAt - d.due) / 60000),
        ]),
    );
  if (kind === 'returns')
    return report(
      'External returns',
      ['Trolley', 'Customer location', 'Due UTC', 'Returned UTC', 'Return location', 'Status'],
      (await db.cycles()).map((c) => [
        c.trolley,
        c.customer_location,
        iso(c.return_due),
        iso(c.returned_at),
        c.return_location,
        c.returned_at
          ? c.returned_at <= c.return_due
            ? 'On time'
            : 'Late'
          : c.return_due < generatedAt
            ? 'Overdue'
            : 'Open',
      ]),
    );
  if (['locations', 'products', 'outside', 'utilization'].includes(kind)) {
    const fleet = await db.fleet(),
      locations = await db.locations();
    if (kind === 'locations')
      return report(
        'Location occupancy',
        ['ID', 'Name', 'Area', 'Bays', 'Assets', 'Available', 'Minimum'],
        locations.map((l) => {
          const assets = fleet.filter((t) => t.location === l.id && t.status !== 'In Transit');
          return [
            l.id,
            l.name,
            l.area,
            l.bays,
            assets.length,
            assets.filter((t) => t.active && t.status === 'Available').length,
            l.minimum,
          ];
        }),
      );
    if (kind === 'products') {
      const products = new Map((await db.products()).map((p) => [p.id, p]));
      return report(
        'Products and batches',
        [
          'Product',
          'Name',
          'Part number',
          'Customer',
          'Batch',
          'Location',
          'Unit',
          'Assets',
          'Quantity',
        ],
        group(
          fleet.filter((t) => t.product),
          (t) => JSON.stringify([t.product, t.batch, t.location, t.unit]),
        ).map(([, rows]) => {
          const t = rows[0],
            p = products.get(t.product);
          return [
            t.product,
            p?.name,
            p?.part_number,
            p?.customer,
            t.batch,
            t.location,
            t.unit,
            rows.length,
            rows.reduce((n, r) => n + r.qty, 0),
          ];
        }),
      );
    }
    const outside = new Set(locations.filter((l) => l.external).map((l) => l.id));
    const moves = new Map((await db.activeMovements()).map((m) => [m.trolley, m]));
    return report(
      kind === 'outside' ? 'Outside plant' : 'Fleet utilization',
      [
        'ID',
        'Kind',
        'Type',
        'Location',
        'Status',
        'Product',
        'Batch',
        'Quantity',
        'Capacity',
        'Unit',
        'Load %',
      ],
      fleet
        .filter((t) => kind !== 'outside' || outside.has(t.location))
        .map((t) => [
          t.id,
          t.kind,
          t.type,
          t.location,
          t.active ? moves.get(t.id)?.state || t.status : 'Inactive',
          t.product,
          t.batch,
          t.qty,
          t.capacity,
          t.unit,
          Math.round((t.qty / t.capacity) * 100),
        ]),
    );
  }
  if (!['history', 'exceptions', 'daily', 'analytics'].includes(kind)) fail(400, 'Unknown report');
  const from = positiveParameter(query.get('from'), 'start', null),
    to = positiveParameter(query.get('to'), 'end', null);
  if (from && to && from > to) fail(400, 'Start must precede end');
  const rows = await db.history('movements', {
    from,
    to,
    trolley: query.get('trolley'),
    filters: await reportFilters(db, query),
    limit: 20000,
  });
  if (rows.length > 20000) fail(400, 'Select a narrower date range for up to 20,000 requests');
  const daily = group(rows, (r) => day(r.created));
  if (kind === 'daily')
    return report(
      'Daily movements',
      ['Day UTC', 'Requested', 'Received', 'Rejected', 'On time', 'Late', 'Pending', 'In transit'],
      daily.map(([date, list]) => [
        date,
        list.length,
        ...['Received', 'Rejected'].map((s) => list.filter((r) => r.state === s).length),
        list.filter((r) => r.received && r.received <= r.expected).length,
        list.filter((r) => r.received > r.expected).length,
        ...['Pending', 'In Transit'].map((s) => list.filter((r) => r.state === s).length),
      ]),
    );
  if (kind === 'analytics') {
    const fleet = await db.fleet();
    const tally = (label, list, key) =>
      group(list, key).map(([name, items]) => [label, name, items.length]);
    return report(
      'Plant analytics',
      ['Metric', 'Group', 'Value'],
      [
        ...tally('Fleet status', fleet, (t) => (t.active ? t.status : 'Inactive')),
        ...tally('Location', fleet, (t) => t.location),
        ...tally('Requests', rows, (r) => day(r.created)),
        ...tally(
          'Arrivals',
          rows.filter((r) => r.received),
          (r) => day(r.received),
        ),
        ...tally('Movements per asset', rows, (r) => r.trolley).sort((a, b) => b[2] - a[2]),
        ...tally(
          'Late movements',
          rows.filter(
            (r) => (r.received || (r.state !== 'Rejected' ? generatedAt : 0)) > r.expected,
          ),
          (r) => day(r.expected),
        ),
        ...(await db.cycles())
          .filter((c) => c.returned_at)
          .flatMap((c) => {
            const m = rows.find((r) => r.id === c.movement_id);
            return m
              ? [
                  [
                    'Return hours',
                    c.trolley,
                    Number(((c.returned_at - m.created) / 3600000).toFixed(2)),
                  ],
                ]
              : [];
          }),
      ],
    );
  }
  const exceptions = kind === 'exceptions';
  const list = exceptions
    ? rows.filter(
        (m) =>
          m.exception_reason || m.state === 'Rejected' || (m.judgement && m.judgement !== 'Accept'),
      )
    : rows;
  return report(
    exceptions ? 'Movement exceptions' : 'Movement history',
    [
      'ID',
      'Asset',
      'Type',
      'From',
      'To',
      'State',
      'Requester',
      'Product',
      'Batch',
      'Qty',
      'Requested UTC',
      'Due UTC',
      'Received UTC',
      'Return due UTC',
      'Exception',
      'Decision',
      'Judgement',
      'Note',
      'Issue',
      'Counted',
      'Spare',
      'Remarks',
      'Revision of',
      'Receiver',
    ],
    list.map((m) => [
      m.id,
      m.trolley,
      m.movement_type,
      m.source,
      m.destination,
      m.correction ? 'Correction' : m.state,
      m.requester,
      m.product,
      m.batch,
      m.qty,
      iso(m.created),
      iso(m.expected),
      iso(m.received),
      iso(m.return_due),
      m.exception_reason,
      m.decision_reason,
      m.judgement,
      m.receipt_note,
      m.receipt_issue,
      m.counted,
      m.spare,
      m.remarks,
      m.revision_of,
      m.receiver,
    ]),
  );
}

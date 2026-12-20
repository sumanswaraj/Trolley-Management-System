import { fail } from '../errors.mjs';
import { requireRole, MANAGER_ROLES } from '../security.mjs';

function positiveParameter(value, label, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  if (value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1 || number > maximum)
    fail(400, `Invalid ${label}`);
  return number;
}

/** Keyset pagination gives complete histories without unbounded response bodies. */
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
      const totals = await repository.totals(from, to);
      const daily = await repository.daily(from, to);
      return {
        from,
        to,
        totals,
        daily,
        timezone: 'UTC',
        metric: 'request-to-receipt duration, including approval wait',
      };
    },
  };
}

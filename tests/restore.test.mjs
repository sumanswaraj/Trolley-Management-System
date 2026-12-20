import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, prepare, movement } from './helpers.mjs';

async function plant(t) {
  const f = await fixture();
  t.after(() => f.close());
  return { ...f, ...(await prepare(f)) };
}
test('manager uploads are reviewed, atomic, version checked and cannot relocate assets', async (t) => {
  const f = await plant(t);
  const upload = (input, cookie = f.supervisor) =>
    f.request('masters/import', { mode: 'upsert', commit: false, ...input }, cookie);
  const draft = {
    kind: 'trolleys',
    rows: [
      { id: 'NEW', type: 'Bin', capacity: '20', location: 'Store' },
      { id: 'TR-001', capacity: '110' },
    ],
  };
  assert.equal((await upload(draft, f.operator)).status, 403);
  const preview = (await upload(draft)).body;
  assert.equal(preview.counts.create, 1);
  assert.equal(preview.counts.update, 1);
  assert.ok(!(await f.repository.trolley('NEW')));
  const invalid = await upload({
    ...draft,
    rows: [...draft.rows, { id: 'B', location: 'Unknown' }],
    commit: true,
    reviewToken: preview.reviewToken,
  });
  assert.equal(invalid.body.counts.error, 1);
  assert.ok(!(await f.repository.trolley('NEW')));
  const apply = { ...draft, commit: true, reviewToken: preview.reviewToken };
  assert.equal((await upload(apply)).body.applied, true);
  assert.equal((await f.repository.trolley('NEW')).active, 0);
  assert.equal((await f.repository.trolley('TR-001')).capacity, 110);
  assert.equal((await upload(apply)).status, 409);
  assert.equal(
    (await upload({ kind: 'trolleys', rows: [{ id: 'NEW', location: 'LINE' }] })).body.counts.error,
    1,
  );
  for (const data of [
    { kind: 'locations', rows: [{ id: 'WEST', name: 'West', area: 'Quality', bays: '12' }] },
    {
      kind: 'products',
      rows: [{ id: 'BOLT', name: 'Bolt', part_number: 'B7', packaging_qty: '24' }],
    },
  ]) {
    const { reviewToken } = (await upload(data)).body;
    assert.equal((await upload({ ...data, reviewToken, commit: true })).body.applied, true);
  }
  assert.equal((await f.repository.product('BOLT')).packaging_qty, 24);
});
test('history filters and complete CSV, XLSX and PDF downloads use recorded data', async (t) => {
  const f = await plant(t);
  assert.equal(
    (await f.request('movements', movement({ batch: '=example', completed: true }), f.operator))
      .status,
    201,
  );
  const data = 'reports/data?kind=history&location=STORE&operator=operator&q=ExamPle';
  const get = (path) => f.request(path, undefined, f.admin);
  assert.equal((await get(data)).body.rows.length, 1);
  assert.equal((await get('history?q=ExamPle&state=Received')).body.items.length, 1);
  assert.equal((await get('history?q=nonexistent')).body.items.length, 0);
  for (const [format, signature] of [
    ['csv', '"ID"'],
    ['xlsx', 'PK'],
    ['pdf', '%PDF'],
  ]) {
    const response = await fetch(f.base + '/api/' + data + '&format=' + format, {
      headers: { Cookie: f.admin },
    });
    assert.equal(response.status, 200);
    const file = Buffer.from(await response.arrayBuffer());
    assert.equal(file.subarray(0, signature.length).toString(), signature);
    if (format === 'csv') assert.match(file.toString(), /'=example/);
  }
  for (const kind of [
    'overdue',
    'locations',
    'products',
    'daily',
    'outside',
    'exceptions',
    'utilization',
    'pm',
    'returns',
    'analytics',
  ]) {
    const result = await get('reports/data?kind=' + kind);
    assert.equal(result.status, 200, kind);
    assert.ok(Array.isArray(result.body.rows));
  }
});
test('independent corrections and returns retain the original request', async (t) => {
  const f = await plant(t);
  const input = movement({ destination: 'OUT', returnDue: Date.now() + 7200000 });
  const first = (await f.request('movements', input, f.operator)).body;
  assert.equal(
    (
      await f.request(
        'movements/' + first.id + '/correct',
        { reason: 'Check expected dates' },
        f.supervisor,
      )
    ).status,
    200,
  );
  const next = (
    await f.request('movements', { ...input, key: 'revised', revision: first.id }, f.operator)
  ).body;
  assert.equal(next.revision_of, first.id);
  assert.equal(
    (await f.request('movements/' + next.id + '/approve', {}, f.supervisor)).status,
    200,
  );
  assert.equal((await f.request('movements/' + next.id + '/receive', {}, f.operator)).status, 200);
  assert.equal((await f.repository.cycles())[0].returned_at, null);
  const { version } = await f.repository.trolley('TR-001');
  assert.equal(
    (
      await f.request(
        'movements',
        movement({ version, key: 'return', completed: true }),
        f.operator,
      )
    ).status,
    201,
  );
  assert.ok((await f.repository.cycles())[0].returned_at);
});
test('load mismatches require independent review and notify the reporter', async (t) => {
  const f = await plant(t);
  const send = (data, cookie) => f.request('follow-up', data, cookie);
  assert.equal(
    (await send({ action: 'verify', trolley: 'TR-001', product: 'P1', batch: 'wrong' }, f.admin))
      .body.matched,
    false,
  );
  const incident = (await f.repository.incidents())[0];
  const decision = { action: 'resolve', id: incident.id, version: 1, note: 'Load checked' };
  assert.equal((await send(decision, f.admin)).status, 403);
  assert.equal((await send(decision, f.supervisor)).status, 200);
  assert.equal((await send(decision, f.supervisor)).status, 409);
  assert.equal((await f.repository.notices(incident.reporter))[0].seen, 0);
});

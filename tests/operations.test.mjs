import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, prepare, movement, commission } from './helpers.mjs';

async function setup(t) {
  const app = await fixture();
  t.after(() => app.close());
  const users = await prepare(app);
  return { ...app, ...users };
}
const trolley = 'TR-001';
const bin = {
  id: 'BN-1',
  kind: 'Bin',
  type: 'Parts',
  location: 'STORE',
  capacity: 40,
  tag: 'RFID-1',
};
test('commissioning, scan lookup and failed inspections are atomic', async (t) => {
  const { request, admin, operator } = await setup(t);
  assert.equal((await request('trolleys', bin, admin)).status, 201);
  assert.equal((await request('trolleys', { ...bin, id: 'BN-2' }, admin)).status, 409);
  assert.equal((await request('scan?code=RFID-1', undefined, operator)).body.id, bin.id);
  assert.equal((await request('scan?code=BN-2', undefined, operator)).status, 404);
  assert.equal(
    (await request('movements', movement({ trolley: bin.id, qty: 10 }), operator)).status,
    400,
  );
  const inspection = { action: 'inspect', trolley: bin.id, label: 'OK', body: 'OK', clean: 'OK' };
  assert.equal((await request('operations', inspection, operator)).status, 403);
  assert.equal((await request('operations', { ...inspection, body: null }, admin)).status, 400);
  assert.equal((await request('operations', inspection, admin)).status, 200);
  assert.equal(
    (await request('operations', { ...inspection, body: 'NG', note: 'cracked' }, operator)).status,
    200,
  );
  assert.equal(
    (await request('movements', movement({ trolley: bin.id, version: 2, qty: 10 }), operator))
      .status,
    409,
  );
  assert.equal((await request('operations', inspection, operator)).status, 409);
});
test('only an independent verifier can close work, rework keeps movement locked', async (t) => {
  const { request, admin, operator, supervisor } = await setup(t);
  const step = async (action, user, status = 200, note = 'verified') =>
    assert.equal(
      (await request('operations', { action, trolley, job: 1, note }, user)).status,
      status,
    );
  await step('fault', operator);
  await step('start', operator, 403);
  await step('start', supervisor);
  await step('finish', admin, 403);
  await step('finish', supervisor);
  await step('accept', supervisor, 403);
  await step('accept', admin, 403);
  await step('reopen', operator);
  await step('accept', operator, 409);
  await step('start', admin);
  await step('finish', admin);
  await step('accept', operator);
  const asset = (await request('state', undefined, admin)).body.trolleys[0];
  assert.equal(
    (await request('movements', movement({ version: asset.version }), operator)).status,
    201,
  );
  await step('fault', operator, 409);
});
test('PM reports count the due month and sign-off schedules a new cycle', async (t) => {
  const { request, admin, supervisor } = await setup(t);
  for (const action of ['schedule', 'start', 'finish', 'accept']) {
    assert.equal(
      (
        await request(
          'operations',
          { action, days: 30, trolley, job: 1, note: 'checked' },
          action === 'accept' ? supervisor : admin,
        )
      ).status,
      200,
    );
  }
  const jobs = (await request('state', undefined, admin)).body.jobs;
  assert.equal(jobs[1].stage, 'Scheduled');
  const month = new Date(jobs[0].due).toISOString().slice(0, 7);
  const { rows } = (await request('reports/pm?month=' + month, undefined, admin)).body;
  assert.equal(rows[0].done, 1);
  assert.equal(rows[0].on_time, 1);
});
test('held stock is blocked and a rejected receipt creates an independent return request', async (t) => {
  const { request, admin, operator } = await setup(t);
  const m = await request('movements', movement(), operator);
  const path = 'movements/' + m.body.id;
  assert.equal(
    (await request(path + '/receive', { judgement: 'Hold', note: 'QC' }, operator)).status,
    200,
  );
  assert.equal(
    (
      await request(
        'movements',
        movement({ key: 'new', destination: 'STORE', version: 3 }),
        operator,
      )
    ).status,
    409,
  );
  const decision = { judgement: 'Reject', expected: Date.now() + 3600000, note: 'Wrong part' };
  assert.equal((await request(path + '/resolve', decision, operator)).status, 403);
  assert.equal((await request(path + '/resolve', decision, admin)).status, 200);
  assert.equal((await request(path + '/resolve', decision, admin)).status, 409);
  const [returnMove] = (await request('state', undefined, operator)).body.activeMovements;
  assert.equal(returnMove.state, 'Pending');
  assert.equal(returnMove.destination, 'STORE');
  assert.equal((await request('movements/' + returnMove.id + '/approve', {}, admin)).status, 403);
});
test('asset rejection transfers stock to a compatible spare once', async (t) => {
  const { request, admin, operator } = await setup(t);
  await request('movements', movement(), operator);
  const fault = { judgement: 'Asset fault', note: 'Broken wheel', spare: 'TR-002' };
  assert.equal((await request('movements/1/receive', fault, operator)).status, 409);
  await request(
    'trolleys',
    { id: fault.spare, type: 'Component', capacity: 100, location: 'LINE' },
    admin,
  );
  await commission({ request, admin }, fault.spare);
  assert.equal((await request('movements/1/receive', fault, operator)).status, 200);
  const { trolleys, jobs } = (await request('state', undefined, admin)).body;
  assert.deepEqual(
    trolleys.map((t) => t.qty),
    [0, 50],
  );
  assert.equal(jobs[0].trolley, trolley);
});
test('record values stay data, malformed filters and untrusted requests are rejected', async (t) => {
  const { request, admin, operator, base } = await setup(t);
  const text = "Plant's ? ; --";
  assert.equal((await request('locations', { id: 'OTHER', name: text }, admin)).status, 201);
  const locations = (await request('state', undefined, operator)).body.locations;
  assert.equal(locations.find((l) => l.id === 'OTHER').name, text);
  assert.equal((await request('history?limit=1x', undefined, operator)).status, 400);
  assert.equal((await request('reports/pm?month=bad', undefined, admin)).status, 400);
  assert.equal(
    (
      await request('operations', { action: 'fault', trolley, note: text }, admin, {
        'Content-Type': 'application/jsonx',
      })
    ).status,
    415,
  );
  assert.equal(
    (
      await request('operations', { action: 'fault', trolley, note: text }, admin, {
        'Sec-Fetch-Site': 'cross-site',
      })
    ).status,
    403,
  );
  assert.equal((await request('operations', { action: 'fault', trolley, note: text })).status, 401);
  assert.match((await fetch(base)).headers.get('content-security-policy'), /object-src 'none'/);
});
test('rule preview has no side effects and deviations preserve sent and counted quantities', async (t) => {
  const { request, operator } = await setup(t);
  const check = await request('movements/check', movement({ destination: 'OUT' }), operator);
  assert.equal(check.body.external, true);
  assert.deepEqual((await request('state', undefined, operator)).body.movements, []);
  const sent = await request('movements', movement(), operator);
  const path = 'movements/' + sent.body.id + '/receive';
  assert.equal((await request(path, { counted: 49 }, operator)).status, 400);
  assert.equal(
    (await request(path, { judgement: 'Deviation', counted: 101, note: 'extra' }, operator)).status,
    400,
  );
  const accepted = await request(
    path,
    { judgement: 'Deviation', counted: 49, note: 'one short' },
    operator,
  );
  assert.equal(accepted.body.qty, 50);
  assert.equal(accepted.body.counted, 49);
  assert.equal((await request('state', undefined, operator)).body.trolleys[0].qty, 49);
  assert.equal(
    (await request('operations', { action: 'unload', trolley, version: 1 }, operator)).status,
    409,
  );
  assert.equal(
    (await request('operations', { action: 'unload', trolley, version: 3 }, operator)).status,
    200,
  );
  assert.equal((await request('state', undefined, operator)).body.trolleys[0].status, 'Available');
});
test('plant limits apply to approvals and receipt deviations', async (t) => {
  const { admin, operator, request } = await setup(t);
  await request(
    'trolleys',
    { id: 'TR-002', type: 'Component', location: 'STORE', capacity: 100 },
    admin,
  );
  const inactive = await request('movements', movement({ trolley: 'TR-002' }), operator);
  assert.equal(inactive.status, 400);
  await commission({ request, admin }, 'TR-002');
  const policy = {
    enforce_routes: false,
    enforce_categories: false,
    scope_operations: false,
    transit_limit: 1,
    tolerance: 1,
  };
  assert.equal((await request('policies/settings', policy, admin)).status, 200);
  await request('movements', movement(), operator);
  const second = await request(
    'movements',
    movement({ key: 'out', trolley: 'TR-002', destination: 'OUT' }),
    operator,
  );
  const approve = 'movements/' + second.body.id + '/approve';
  assert.equal((await request(approve, {}, admin)).status, 409);
  const receipt = { counted: 49, note: 'Short count', judgement: 'Deviation' };
  assert.equal((await request('movements/1/receive', receipt, operator)).status, 400);
  assert.equal(
    (await request('movements/1/receive', { ...receipt, judgement: 'Hold' }, operator)).status,
    200,
  );
  assert.equal((await request(approve, {}, admin)).status, 200);
});

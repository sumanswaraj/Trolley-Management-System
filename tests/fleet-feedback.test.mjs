import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, prepare, movement } from './helpers.mjs';
import { parseMasterCsv } from '../public/master-import.js';

test('part metadata, service status and inspections follow the current versioned load', async () => {
  const f = await fixture();
  try {
    const { operator } = await prepare(f);
    const { request, admin } = f;
    const part = {
      id: 'P1',
      part_number: '0012',
      customer: 'Customer A',
      packaging_qty: 24,
      part_group: 'A',
    };
    assert.equal((await request('products/details', part, admin)).status, 200);
    const status = (disposition, cookie = admin) =>
      request('trolleys/status', { id: 'TR-001', disposition }, cookie);
    assert.equal((await status('Maintenance', operator)).status, 403);
    assert.equal((await status('Maintenance')).status, 200);
    assert.equal((await request('movements', movement({ version: 2 }), operator)).status, 409);
    assert.equal((await status('Operational')).status, 200);
    const departure = await request('movements', movement({ version: 3 }), operator);
    assert.equal(departure.status, 201);
    assert.equal((await status('Inactive')).status, 409);
    assert.equal(
      (await request(`movements/${departure.body.id}/receive`, {}, operator)).status,
      200,
    );
    const inspection = {
      trolley: 'TR-001',
      product: 'P1',
      batch: 'B1',
      version: 5,
      result: 'Failed',
    };
    assert.equal((await request('inspections', inspection, operator)).status, 403);
    assert.equal(
      (await request('inspections', { ...inspection, batch: 'WRONG' }, admin)).status,
      409,
    );
    assert.equal((await request('inspections', inspection, admin)).status, 200);
    const current = (await request('state', undefined, operator)).body;
    assert.equal(current.products[0].part_number, '0012');
    assert.equal(current.products[0].packaging_qty, 24);
    assert.equal(current.trolleys[0].inspection_result, 'Failed');
    assert.equal(current.trolleys[0].last_source, 'STORE');
    assert.equal(current.trolleys[0].last_receiver, 'operator');
    assert.equal((await status('Maintenance')).status, 200);
    assert.equal(
      (await request('state', undefined, operator)).body.trolleys[0].inspection_result,
      'Failed',
    );
    assert.equal((await status('Operational')).status, 200);
    const next = await request(
      'movements',
      movement({
        version: 7,
        key: 'next',
        destination: 'STORE',
        product: null,
        qty: 0,
        batch: 'EMPTY',
      }),
      operator,
    );
    assert.equal(next.status, 201);
    assert.equal(
      (await request('state', undefined, operator)).body.trolleys[0].inspection_result,
      null,
    );
  } finally {
    await f.close();
  }
});

test('outbound delivery leaves the return deadline open until physical receipt back in the plant', async (t) => {
  const f = await fixture();
  try {
    const { operator, supervisor } = await prepare(f);
    const { request, admin } = f;
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const arriveBy = now + 60000;
    const returnBy = now + 120000;
    const outboundInput = movement({ destination: 'OUT', expected: arriveBy, returnDue: returnBy });
    assert.equal(
      (await request('movements', { ...outboundInput, destination: 'LINE', key: 'bad' }, operator))
        .status,
      400,
    );
    const outbound = await request('movements', outboundInput, operator);
    assert.equal(outbound.status, 201);
    assert.equal((await request('state', undefined, operator)).body.openReturns.length, 0);
    assert.equal(
      (await request(`movements/${outbound.body.id}/approve`, {}, supervisor)).status,
      200,
    );
    assert.equal(
      (await request(`movements/${outbound.body.id}/receive`, {}, operator)).status,
      200,
    );
    now = returnBy + 60000;
    const outside = (await request('state', undefined, operator)).body;
    assert.equal(outside.trolleys[0].status, 'Outside Plant');
    assert.equal(outside.openReturns[0].return_due, returnBy);
    assert.equal((await request('movements', outboundInput, operator)).body.id, outbound.body.id);
    const inbound = await request(
      'movements',
      movement({
        destination: 'STORE',
        key: 'return',
        version: 3,
        expected: now + 60000,
      }),
      operator,
    );
    assert.equal(inbound.status, 201);
    assert.equal((await request('state', undefined, operator)).body.openReturns.length, 1);
    assert.equal((await request(`movements/${inbound.body.id}/receive`, {}, operator)).status, 200);
    assert.equal((await request('state', undefined, operator)).body.openReturns.length, 0);
    assert.equal(
      (await request('locations/area', { id: 'STORE', area: 'Store' }, admin)).status,
      200,
    );
    for (const type of ['Outbound', 'Inbound', 'Store']) {
      const { body } = await request(`reports/summary?movementType=${type}`, undefined, operator);
      assert.equal(body.performance[0].completed, 1);
      assert.equal(body.performance[0].on_time, 1);
      assert.equal(body.returns[0].completed, 1);
      assert.equal(body.returns[0].on_time, 0);
    }
    assert.deepEqual(
      (await request('reports/summary?movementType=Quality', undefined, operator)).body.returns,
      [],
    );
  } finally {
    await f.close();
  }
});

test('import previews are read-only and stale or invalid batches are never partially applied', async () => {
  const f = await fixture();
  try {
    const { operator } = await prepare(f);
    const { request, admin } = f;
    const run = (payload, cookie = admin) => request('masters/import', payload, cookie);
    for (const [kind, row] of [
      ['locations', { id: 'ASSEMBLY', name: 'Assembly hall', area: 'Assembly', external: 'No' }],
      [
        'products',
        { id: 'P2', name: 'Bracket', part_number: '00045', packaging_qty: '24', customer: 'Acme' },
      ],
    ]) {
      const payload = { kind, mode: 'create', rows: [row] };
      const { body: preview } = await run({ ...payload, commit: false });
      assert.equal(preview.counts.create, 1);
      assert.equal(
        (await run({ ...payload, commit: true, reviewToken: preview.reviewToken })).body.applied,
        true,
      );
    }
    assert.equal(
      f.repository.get("SELECT part_number FROM products WHERE id = 'P2'").part_number,
      '00045',
    );
    assert.equal(
      f.repository.get("SELECT area FROM locations WHERE id = 'ASSEMBLY'").area,
      'Assembly',
    );
    const proposed = {
      kind: 'trolleys',
      mode: 'upsert',
      commit: false,
      rows: [
        { id: 'TR-001', type: 'Heavy component', capacity: '125', location: 'Store' },
        { id: 'BIN-2', type: 'Bin', capacity: '30', location: 'Line', _row: 5 },
      ],
    };
    assert.equal((await run(proposed, operator)).status, 403);
    const preview = (await run(proposed)).body;
    assert.deepEqual(preview.counts, { create: 1, update: 1, unchanged: 0, error: 0 });
    assert.equal(preview.rows[1].number, 5);
    assert.equal(
      f.repository.get("SELECT type FROM trolleys WHERE id = 'TR-001'").type,
      'Component',
    );
    assert.equal(f.repository.get("SELECT id FROM trolleys WHERE id = 'BIN-2'"), undefined);
    assert.equal(
      f.repository.get("SELECT COUNT(*) AS n FROM audit WHERE action = 'Master updated by import'")
        .n,
      0,
    );
    const changed = await run({
      ...proposed,
      commit: true,
      reviewToken: preview.reviewToken,
      rows: [proposed.rows[0], { ...proposed.rows[1], location: 'Not registered' }],
    });
    assert.equal(changed.body.counts.error, 1);
    assert.equal(
      f.repository.get("SELECT capacity FROM trolleys WHERE id = 'TR-001'").capacity,
      100,
    );
    assert.equal(
      (await request('trolleys/status', { id: 'TR-001', disposition: 'Maintenance' }, admin))
        .status,
      200,
    );
    assert.equal(
      (await run({ ...proposed, commit: true, reviewToken: preview.reviewToken })).status,
      409,
    );
    const current = (await run(proposed)).body;
    const applied = await run({ ...proposed, commit: true, reviewToken: current.reviewToken });
    assert.equal(applied.body.applied, true);
    assert.deepEqual(
      f.repository
        .all('SELECT id, location, status, capacity FROM trolleys ORDER BY id')
        .map((row) => ({ ...row })),
      [
        { id: 'BIN-2', location: 'LINE', status: 'Available', capacity: 30 },
        { id: 'TR-001', location: 'STORE', status: 'Maintenance', capacity: 125 },
      ],
    );
    const relocation = (await run({ ...proposed, rows: [{ id: 'TR-001', location: 'LINE' }] }))
      .body;
    assert.equal(relocation.counts.error, 1);
    assert.match(relocation.rows[0].message, /Use Movement/);
    assert.equal((await run(proposed)).body.counts.unchanged, 2);
  } finally {
    await f.close();
  }
});

test('CSV parsing preserves quoted commas, multiline records and spreadsheet row numbers', () => {
  assert.deepEqual(
    parseMasterCsv(
      '\uFEFFCode,Name\r\n001,"Panel, A"\r\n\r\n002,"Bracket\n\"\"long\"\""\r\n003,Tray',
    ),
    {
      headers: ['Code', 'Name'],
      rows: [
        { number: 2, fields: ['001', 'Panel, A'] },
        { number: 4, fields: ['002', 'Bracket\n"long"'] },
        { number: 6, fields: ['003', 'Tray'] },
      ],
    },
  );
  assert.throws(() => parseMasterCsv('ID,Name\n1,"Unclosed'), /Unclosed/);
  assert.throws(() => parseMasterCsv('ID,Name\n1'), /different number of columns/);
});

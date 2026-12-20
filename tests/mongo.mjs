import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { MongoClient } from 'mongodb';
import { fixture, prepare, movement } from './helpers.mjs';
const mongoUri = process.env.TEST_MONGODB_URI;
if (!mongoUri) throw new Error('Set TEST_MONGODB_URI to a disposable MongoDB replica set.');
test('MongoDB persists across restarts, serializes two app instances and rolls back failed writes', async (t) => {
  const mongoDatabase = 'trolley_test_' + randomUUID().replaceAll('-', '');
  const client = new MongoClient(mongoUri);
  const database = client.db(mongoDatabase);
  const active = new Set();
  t.after(async () => {
    for (const app of active) await app.close();
    try {
      await database.dropDatabase();
    } finally {
      await client.close();
    }
  });
  async function start() {
    const app = await fixture(':memory:', { mongoUri, mongoDatabase });
    active.add(app);
    return app;
  }
  const a = await start();
  const { operator } = await prepare(a);
  const b = await start();
  const departures = await Promise.all(
    [a, b].map((app, i) => app.request('movements', movement({ key: 'unique-' + i }), operator)),
  );
  assert.deepEqual(departures.map((d) => d.status).sort(), [201, 409]);
  const sent = departures.find((d) => d.status === 201).body;
  const receipts = await Promise.all(
    [a, b].map((app) => app.request('movements/' + sent.id + '/receive', {}, operator)),
  );
  assert.deepEqual(receipts.map((d) => d.status).sort(), [200, 409]);
  const failed = await a.request(
    'trolleys',
    { id: 'BAD', type: 'Test', location: 'LINE', capacity: 1, days: -1 },
    a.admin,
  );
  assert.equal(failed.status, 400);
  assert.equal(await database.collection('st_trolleys').countDocuments(), 1);
  assert.equal(await database.collection('st_movements').countDocuments({ state: 'Received' }), 1);
  assert.equal(
    await database.collection('st_audit').countDocuments({ action: 'Movement receive' }),
    1,
  );
  const login = await a.request('login', {
    username: { name: 'operator' },
    password: 'not-a-password',
  });
  assert.equal(login.status, 400);
  await a.close();
  active.delete(a);
  await b.close();
  active.delete(b);
  const restarted = await start();
  const { body } = await restarted.request('state', undefined, operator);
  assert.equal(body.trolleys[0].location, 'LINE');
  assert.equal(body.trolleys[0].version, 3);
  assert.equal(body.movements[0].state, 'Received');
  assert.ok(!JSON.stringify(body).includes('password'));
});

test('new production databases enforce location grants from first startup', async (t) => {
  const app = await fixture(':memory:', { production: true, secureCookie: true });
  t.after(() => app.close());
  const { operator } = await prepare(app);
  assert.equal((await app.repository.settings()).scope_operations, 1);
  assert.equal((await app.request('movements', movement(), operator)).status, 403);
  assert.equal((await app.request('users', undefined, operator)).status, 403);
  assert.equal((await app.request('scan?code=LOC%3ALINE', undefined, operator)).body.id, 'LINE');
});

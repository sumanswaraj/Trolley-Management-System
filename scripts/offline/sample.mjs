import { randomBytes, randomUUID } from 'node:crypto';
import { createApp } from './server.mjs';
import { accountService } from './src/services/accounts.mjs';
import { masterService } from './src/services/masters.mjs';
import { operations } from './src/services/operations.mjs';
import { movementService } from './src/services/movements.mjs';
import { policyService } from './src/services/policies.mjs';
import { readerService } from './src/services/readers.mjs';
import { reportService } from './src/services/reports.mjs';

export async function sample() {
  const password = randomBytes(9).toString('hex');
  const encryption = randomBytes(32).toString('hex');
  const { server, repository: db } = await createApp({
    dbPath: ':memory:',
    adminPassword: password,
    secureCookie: false,
    deviceEncryptionKey: encryption,
    logger: () => {},
  });
  const accounts = await accountService(db),
    masters = masterService(db),
    policies = policyService(db),
    ops = operations(db, policies),
    moves = movementService(db, policies),
    readers = readerService(db, encryption);
  const user = (name) => db.get('SELECT id,username,name,role FROM users WHERE username=?', name);
  const admin = user('admin');
  for (const [username, name, role] of [
    ['operator', 'Ravi Kumar', 'Operator'],
    ['supervisor', 'Neha Shah', 'Supervisor'],
    ['quality', 'Asha Patel', 'Quality User'],
  ])
    await accounts.create(admin, { username, name, role, password });
  const operator = user('operator'),
    supervisor = user('supervisor');
  for (const [id, name, minimum] of [
    ['STORE', 'Main stores', 3],
    ['LINE', 'Assembly L2', 2],
    ['PROD', 'Production', 2],
    ['QC', 'Quality', 1],
    ['OUT', 'Supplier', 0],
  ])
    await masters.create(admin, 'locations', {
      id,
      name,
      minimum,
      external: id === 'OUT',
    });
  for (const [id, name] of [
    ['P1', 'Bracket assembly'],
    ['P2', 'Gear housing'],
    ['P3', 'Wheel hub'],
  ])
    await masters.create(admin, 'products', { id, name, unit: 'pcs' });
  for (let i = 1; i <= 24; i++) {
    const bin = i > 18;
    const trolley = (bin ? 'BN-' : 'TR-') + String(i).padStart(3, '0');
    const location = i <= 14 ? 'STORE' : ['LINE', 'PROD', 'QC', 'STORE'][i % 4];
    await masters.create(admin, 'trolleys', {
      id: trolley,
      type: bin ? 'Parts bin' : i % 2 ? 'Kitting' : 'WIP rack',
      kind: bin ? 'Bin' : 'Trolley',
      capacity: bin ? 40 : 100,
      location,
      tag: 'TAG-' + i,
    });
    await ops.save(admin, {
      action: 'inspect',
      trolley,
      label: 'OK',
      brake: 'OK',
      wheels: 'OK',
      frame: 'OK',
      slots: 'OK',
      body: 'OK',
      clean: 'OK',
    });
    if (i > 12) db.run('UPDATE inspections SET created=created-86400000 WHERE trolley=?', trolley);
    if (i >= 2 && i <= 12) {
      const clock = Date.now;
      const when = clock() - (i <= 7 ? (8 - i) * 86400000 : 3600000);
      try {
        Date.now = () => when;
        const m = await moves.request(operator, {
          trolley,
          destination: i === 12 ? 'OUT' : i % 2 ? 'LINE' : 'PROD',
          qty: 10 + i * 3,
          product: 'P' + ((i % 3) + 1),
          batch: 'B-' + (240 + i),
          version: 1,
          key: randomUUID(),
          expected: when + (i === 8 ? 2400000 : 7200000),
        });
        if (i <= 7) {
          Date.now = () => when + 3600000;
          await moves.transition(operator, m.id, 'receive', {});
        }
      } finally {
        Date.now = clock;
      }
    }
    if (i === 13 || i === 14) {
      await ops.save(i === 14 ? admin : operator, {
        action: 'fault',
        trolley,
        note: i === 13 ? 'Brake lever loose' : 'Left castor jammed',
      });
      if (i === 14) {
        const job = db.get('SELECT id FROM jobs WHERE trolley=?', trolley).id;
        for (const action of ['start', 'finish'])
          await ops.save(supervisor, {
            action,
            job,
            trolley,
            note: 'Castor replaced. Roll and brake tests passed.',
          });
      }
    }
    if ([15, 16, 20, 21].includes(i)) {
      await ops.save(admin, { action: 'schedule', trolley, days: 30 });
      db.run('UPDATE jobs SET due=? WHERE trolley=?', Date.now() + (i - 16) * 86400000, trolley);
    }
  }
  return {
    server,
    db,
    password,
    admin,
    accounts,
    masters,
    policies,
    ops,
    readers,
    reports: reportService(db),
  };
}

import { test, expect } from '@playwright/test';
import QRCode from 'qrcode';
import { fixture, prepare, movement } from '../tests/helpers.mjs';

let application;
test.beforeEach(async () => {
  application = await fixture(':memory:', { deviceEncryptionKey: '11'.repeat(32) });
  await prepare(application);
});
test.afterEach(async () => {
  await application?.close();
  application = undefined;
});

async function signIn(page, username = 'admin') {
  await page.goto(application.base);
  await expect(page).toHaveTitle('Trolley Management Software');
  await expect(page.locator('.login-form .brand')).toContainText('Trolley Management Software');
  await page.getByLabel('Username', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill('test-password-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Plant overview' })).toBeVisible();
  await expect(page.locator('aside .brand')).toContainText('Trolley Management Software');
}
async function navigate(page, name, heading) {
  await page.getByRole('button', { name, exact: true }).click();
  await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`sign-in, form validation, movement and receipt at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await signIn(page, 'operator');
    await navigate(page, 'Move / scan', 'Move or scan a trolley');
    await page.getByLabel('Scan / trolley ID', { exact: true }).fill('TR-001');
    await page.getByLabel('Destination', { exact: true }).selectOption('LINE');
    await page.getByLabel('Product', { exact: true }).selectOption('P1');
    await page.getByLabel('Batch', { exact: true }).fill('B1');
    await page.getByLabel('Quantity (capacity units)', { exact: true }).fill('50');
    await page.getByLabel('Expected arrival / return', { exact: true }).fill('2030-01-01T12:00');
    await page.getByRole('button', { name: 'Record movement', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Confirm arrival', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Confirm arrival', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Confirm arrival', exact: true })).toHaveCount(0);
    await navigate(page, 'Trolley fleet', 'Trolley fleet');
    if (viewport.width < 850)
      await expect(page.locator('.trolley-cards').getByText('Line', { exact: true })).toBeVisible();
    else await expect(page.getByRole('cell', { name: 'Line', exact: true })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);
    expect(errors).toEqual([]);
    await page.screenshot({ path: `test-results/fleet-${viewport.width}.png`, fullPage: true });
  });
}

test('camera fallback decodes a real QR image, fills the form and stops the stream', async ({
  page,
}) => {
  const dataUrl = await QRCode.toDataURL('TR-001', { width: 640, margin: 4 });
  await page.addInitScript(
    ({ dataUrl }) => {
      window.BarcodeDetector = undefined;
      window.stoppedCameraTracks = 0;
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 640;
      const image = new Image();
      const ready = new Promise((resolve) => {
        image.onload = () => {
          canvas.getContext('2d').drawImage(image, 0, 0, 640, 640);
          resolve();
        };
      });
      image.src = dataUrl;
      navigator.mediaDevices.getUserMedia = async () => {
        await ready;
        const stream = canvas.captureStream(10);
        const timer = setInterval(
          () => canvas.getContext('2d').drawImage(image, 0, 0, 640, 640),
          100,
        );
        for (const track of stream.getTracks()) {
          const stop = track.stop.bind(track);
          track.stop = () => {
            window.stoppedCameraTracks += 1;
            clearInterval(timer);
            stop();
          };
        }
        return stream;
      };
    },
    { dataUrl },
  );
  await signIn(page, 'operator');
  await navigate(page, 'Move / scan', 'Move or scan a trolley');
  await page.getByRole('button', { name: 'Scan with camera' }).click();
  await expect(page.getByLabel('Scan / trolley ID', { exact: true })).toHaveValue('TR-001');
  await expect(page.locator('#scan-status')).toContainText('Scanned TR-001');
  await expect.poll(() => page.evaluate(() => window.stoppedCameraTracks)).toBeGreaterThan(0);
  expect((await application.repository.recentMovements()).length).toBe(0);
});

test('camera permission rejection preserves USB and manual workflows', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new Error('Camera permission denied');
    };
  });
  await signIn(page);
  await navigate(page, 'Move / scan', 'Move or scan a trolley');
  await page.getByRole('button', { name: 'Scan with camera' }).click();
  await expect(page.locator('#scan-status')).toContainText('Camera permission denied');
  await page.getByLabel('Scan / trolley ID', { exact: true }).fill('TR-001');
  await expect(page.getByLabel('Scan / trolley ID', { exact: true })).toHaveValue('TR-001');
});

test('administrator can configure plant policy and provision a one-time reader credential', async ({
  page,
}) => {
  await signIn(page);
  await navigate(page, 'Plant rules', 'Plant rules');
  await page.getByLabel('Enforce allowed product routes', { exact: true }).check();
  await page.getByRole('button', { name: 'Save enforcement', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save enforcement', exact: true })).toBeEnabled();
  await expect(page.getByLabel('Enforce allowed product routes', { exact: true })).toBeChecked();
  await navigate(page, 'Readers & tags', 'Readers & tags');
  await page.getByLabel('Reader ID', { exact: true }).fill('LINE-GATE');
  await page.getByLabel('Reader name', { exact: true }).fill('Line entrance');
  await page.getByLabel('Installed location', { exact: true }).selectOption('LINE');
  await page.getByRole('button', { name: 'Create reader', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Save this credential now' })).toBeVisible();
  await page.getByRole('button', { name: 'I have saved it' }).click();
  await expect(page.getByRole('heading', { name: 'Save this credential now' })).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'Line entrance' })).toBeVisible();
});

test('register, inspect and find a bin by its RFID tag', async ({ page }) => {
  await signIn(page);
  await navigate(page, 'Add trolley / bin', 'Add trolley / bin');
  await page.getByLabel('Asset kind').selectOption('Bin');
  await page.getByLabel('Asset ID / QR value').fill('BN-100');
  await page.getByLabel('Asset type').fill('Storage');
  await page.locator('[name=capacity]').fill('40');
  await page.getByLabel('RFID tag (optional)').fill('TAG-BN');
  await page.getByRole('button', { name: 'Save and inspect' }).click();
  await expect(page.getByText('Bin body')).toBeVisible();
  for (const radio of await page.locator('fieldset label:first-of-type').all()) await radio.click();
  await page.getByRole('button', { name: 'Save inspection' }).click();
  await expect(page.locator('#criteria')).toBeEmpty();
  await navigate(page, 'Scan QR / tag', 'Scan QR / tag');
  await page.getByLabel('Asset ID, tag or location QR').fill('TAG-BN');
  await page.getByRole('button', { name: 'Look up' }).click();
  await expect(page.getByRole('heading', { name: 'BN-100' })).toBeVisible();
  await expect(page.getByText('Available', { exact: true })).toBeVisible();
});
test('board filters, blocked departures and repair queue use the same records', async ({
  page,
}) => {
  await signIn(page, 'operator');
  await navigate(page, 'Kanban board', 'Kanban board');
  await page.getByLabel('Search fleet').fill('not present');
  await expect(page.getByText('No matching assets')).toBeVisible();
  await page.getByLabel('Search fleet').fill('TR-001');
  await page.locator('.ticket').click();
  await page.getByRole('button', { name: 'Report defect' }).click();
  await page.getByLabel('What went wrong?').fill('Wheel stuck');
  await page.getByRole('button', { name: 'Report defect' }).click();
  await expect(page.getByText('Wheel stuck')).toBeVisible();
  await navigate(page, 'Move / scan', 'Move or scan a trolley');
  await page.getByLabel('Scan / trolley ID').fill('TR-001');
  await expect(page.getByRole('button', { name: 'Record movement' })).toBeDisabled();
});

test('technician submits photo evidence and reporter verifies work', async ({ page }) => {
  const png = await QRCode.toBuffer('test image');
  const photo = { name: 'test.png', mimeType: 'image/png', buffer: png };
  await signIn(page, 'operator');
  await navigate(page, 'NG feedback', 'NG feedback');
  await page.locator('#job select').selectOption('TR-001');
  await page.getByLabel('What went wrong?').fill('Damaged handle');
  await page.locator('#job input[type=file]').setInputFiles(photo);
  await page.getByRole('button', { name: 'Report defect' }).click();
  await expect(page.getByText('before photo')).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('#login')).toBeVisible();
  await signIn(page, 'supervisor');
  await navigate(page, 'Maintenance', 'Maintenance');
  await page.getByRole('button', { name: 'Start work' }).click();
  await page.getByRole('button', { name: 'Submit repair' }).click();
  await page.getByLabel('Details').fill('Handle replaced and tested');
  await page.locator('#work input[type=file]').setInputFiles(photo);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const link = page.getByText('after photo');
  await expect(link).toBeVisible();
  const response = await page.request.get(application.base + (await link.getAttribute('href')));
  expect(response.headers()['content-type']).toBe('image/jpeg');
  expect((await response.body()).length).toBeGreaterThan(100);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.locator('#login')).toBeVisible();
  await signIn(page, 'operator');
  await navigate(page, 'NG feedback', 'NG feedback');
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(page.getByText('Closed', { exact: true })).toBeVisible();
});

test('sidebar stays pinned, history changes ten rows at a time and reports download', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1200, height: 620 });
  for (let i = 0; i < 12; i++) {
    const response = await application.request(
      'movements',
      movement({
        destination: i % 2 ? 'STORE' : 'LINE',
        key: 'page-' + i,
        version: 1 + i * 2,
        completed: true,
      }),
      application.admin,
    );
    expect(response.status).toBe(201);
  }
  await signIn(page);
  const top = await page.locator('aside .brand').boundingBox();
  await page.locator('#navigation').evaluate((n) => {
    n.scrollTop = n.scrollHeight;
  });
  expect((await page.locator('aside .brand').boundingBox()).y).toBe(top.y);
  await navigate(page, 'Movement history', 'Movement history');
  await expect(page.locator('tbody tr')).toHaveCount(10);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(2);
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(page.locator('tbody tr')).toHaveCount(10);
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const stream = await (await download).createReadStream();
  let csv = '';
  for await (const chunk of stream) csv += chunk;
  expect(csv.split('\r\n')).toHaveLength(13);
  await navigate(page, 'Reports', 'Operational reports');
  await expect(
    page.locator('.metric').filter({ hasText: 'Requested' }).locator('strong'),
  ).toHaveText('12');
  await expect(
    page.locator('.metric').filter({ hasText: 'Received' }).locator('strong'),
  ).toHaveText('12');
  await page.selectOption('#report-kind', 'history');
  await expect(
    page.locator('.card').filter({ hasText: 'Movement history · 12' }).locator('tbody tr'),
  ).toHaveCount(10);
  const excel = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Excel', exact: true }).first().click();
  expect((await excel).suggestedFilename()).toBe('movement-history.xlsx');
});
test('upload CSV through review and apply, without writing on preview', async ({ page }) => {
  await signIn(page);
  await navigate(page, 'Bulk upload', 'Bulk upload');
  await page.locator('#import-file [name=kind]').selectOption('trolleys');
  await page.setInputFiles('[name=csv]', {
    name: 'assets.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('id,type,capacity,location,kind\r\nBIN-7,Bin,30,Store,Bin'),
  });
  await page.getByText('Load columns', { exact: true }).click();
  await page.getByText('Preview import', { exact: true }).click();
  await expect(page.locator('#import-review')).toContainText('1 new');
  expect(await application.repository.trolley('BIN-7')).toBeFalsy();
  await page.getByText('Apply import', { exact: true }).click();
  await expect(page.locator('#import-review')).toContainText('Import applied');
  expect((await application.repository.trolley('BIN-7')).kind).toBe('Bin');
});

test('Kanban folds after four cards and still searches the whole column', async ({ page }) => {
  for (let i = 1; i <= 5; i++) {
    const result = await application.request(
      'trolleys',
      { id: 'NEW-' + i, type: 'Rack', location: 'STORE', capacity: 10 },
      application.admin,
    );
    expect(result.status).toBe(201);
  }
  await signIn(page);
  await navigate(page, 'Kanban board', 'Kanban board');
  const lane = page.locator('.lane[aria-label="Inactive"]');
  const visible = lane.locator('.ticket:visible');
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 840 });
    await expect(visible).toHaveCount(4);
    await expect(lane.locator('.row')).toContainText('5');
    await expect(page.locator('.lane[aria-label="Available"] .lane-more')).toHaveText('Show more');
    await lane.getByText('Show more').click();
    await expect(visible).toHaveCount(5);
    await lane.getByText('Show less').click();
    await expect(visible).toHaveCount(4);
  }
  await page.locator('#search').fill('NEW-5');
  await expect(visible).toHaveCount(1);
  await lane.getByText('Show more').click();
  await expect(visible).toHaveCount(1);
  await expect(visible.getByText('Capacity · 10')).toBeVisible();
  await lane.getByText('Show less').click();
  await expect(visible.getByText('Capacity · 10')).toBeHidden();
  await visible.click();
  await expect(page.getByRole('heading', { name: 'NEW-5' })).toBeVisible();
});

test.describe('Overview fleet chart', () => {
  test.use({ hasTouch: true });
  test('shows counts on hover, selection, keyboard and touch', async ({ page }) => {
    await signIn(page);
    const ring = page.locator('.ring');
    const label = ring.locator('span');
    const value = ring.locator('strong');
    const available = page.locator('.legend button').filter({ hasText: 'Available' });
    const position = async () =>
      ring.locator('svg [data-slice="0"]').evaluate((el) => {
        const pt = el.getPointAtLength(el.getTotalLength() / 2).matrixTransform(el.getScreenCTM());
        return [pt.x, pt.y];
      });
    const [x, y] = await position();
    await page.mouse.move(x, y);
    await expect(label).toHaveText('Available');
    await page.mouse.move(1, 1);
    await expect(label).toHaveText('Assets');
    await page.mouse.click(x, y);
    await page.mouse.move(1, 1);
    await expect(label).toHaveText('Available');
    await expect(available).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.click(x, y);
    await expect(label).toHaveText('Assets');
    await page.mouse.move(1, 1);
    await available.focus();
    await page.keyboard.press('Tab');
    await expect(label).toHaveText('In use');
    await expect(value).toHaveText('0');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(label).toHaveText('Assets');
    await page.setViewportSize({ width: 390, height: 840 });
    await ring.scrollIntoViewIfNeeded();
    const [tx, ty] = await position();
    await page.touchscreen.tap(tx, ty);
    await expect(label).toHaveText('Available');
    await expect(value).toHaveText('1');
    await page.touchscreen.tap(tx, ty);
    await expect(label).toHaveText('Assets');
  });
});

test('a role is required and Admin needs separate confirmation', async ({ page }) => {
  await signIn(page);
  await navigate(page, 'User management', 'User management');
  const role = page.locator('#users [name=role]');
  const button = page.locator('#users [type=submit]');
  const fill = async (username) => {
    await page.fill('#users [name=username]', username);
    await page.fill('#users [name=name]', username);
    await page.fill('#users [name=password]', 'example-secret-123');
  };
  await fill('line-worker');
  await expect(role).toHaveValue('');
  await button.click();
  await expect(role).toBeFocused();
  await role.selectOption('Operator');
  await button.click();
  await expect(page.locator('.accounts tr').filter({ hasText: 'line-worker' })).toContainText(
    'Operator',
  );
  await expect(role).toHaveValue('');
  await fill('second-admin');
  await role.selectOption('Admin');
  await expect(page.locator('#admin-warning')).toBeVisible();
  page.once('dialog', (d) => d.dismiss());
  await button.click();
  await expect(page.locator('.accounts')).not.toContainText('second-admin');
  const payload = {
    username: 'second-admin',
    name: 'Admin',
    role: 'Admin',
    password: 'example-secret-123',
  };
  expect((await application.request('users', payload, application.admin)).status).toBe(400);
  page.once('dialog', (d) => d.accept());
  await button.click();
  await expect(page.locator('.accounts')).toContainText('second-admin');
  await expect(role).toHaveValue('');
});

async function fillDeparture(page) {
  const form = page.locator('#move');
  await form.locator('[name=trolley]').fill('TR-001');
  await form.locator('[name=destination]').selectOption('LINE');
  await form.locator('[name=product]').selectOption('P1');
  await form.locator('[name=batch]').fill('TEST123');
  await form.locator('[name=qty]').fill('24');
  await form.locator('[name=expected]').fill('2035-01-02T12:00');
  await form.locator('[name=movement_type]').selectOption('Issue');
  await form.locator('[name=remarks]').fill('Line 2');
}
test('refresh keeps every departure field and requires review of a changed asset', async ({
  page,
}) => {
  await signIn(page, 'operator');
  const link = page.locator('nav [data-page=movement]');
  await link.press('Enter');
  await expect(page.locator('h1')).toBeFocused();
  await expect(page.locator('h1')).toHaveText('Move or scan a trolley');
  await page.keyboard.press('Tab');
  await expect(page.locator('.content :focus')).toHaveCount(1);
  await fillDeparture(page);
  await page.selectOption('#move [name=destination]', 'OUT');
  await page.fill('[name=returnDue]', '2035-01-03T14:00');
  await page.check('[name=completed]');
  await page.fill('[name=exceptionReason]', 'Review test');
  const fields = () => page.locator('#move').evaluate((f) => Object.fromEntries(new FormData(f)));
  const before = await fields();
  const refresh = async () => {
    const old = await page.locator('#move').elementHandle();
    await page.click('#refresh');
    await old.waitForElementState('hidden');
    expect(await fields()).toEqual(before);
  };
  await refresh();
  await page.click('.tabs [data-page=inbound]');
  await expect(page.locator('#move')).toHaveCount(0);
  await page.click('.tabs [data-page=movement]');
  expect(await fields()).toEqual(before);
  const edit = await application.request(
    'masters/edit',
    { trolley: 'TR-001', version: 1, type: 'Component', capacity: 90 },
    application.admin,
  );
  expect(edit.status).toBe(200);
  await refresh();
  await expect(page.locator('#draft-conflict')).toBeVisible();
  await expect(page.locator('#move [type=submit]')).toBeDisabled();
  await page.click('#review-draft');
  await expect(page.locator('#move [type=submit]')).toBeEnabled();
  expect(await fields()).toEqual(before);
  page.once('dialog', (d) => d.accept());
  await page.click('#discard-draft');
  await expect(page.locator('#move [name=batch]')).toHaveValue('EMPTY');
});
test('lost movement response retries with the same key', async ({ page }) => {
  await signIn(page, 'operator');
  await navigate(page, 'Move / scan', 'Move or scan a trolley');
  await fillDeparture(page);
  const keys = [];
  await page.route('**/api/movements', async (route) => {
    keys.push(route.request().postDataJSON().key);
    if (keys.length === 1) {
      await route.fetch();
      await route.abort('connectionreset');
    } else await route.continue();
  });
  await page.click('#move [type=submit]');
  await expect(page.locator('#move .error')).not.toBeEmpty();
  await page.click('#move [type=submit]');
  await expect(page.getByText('Confirm arrival', { exact: true })).toBeVisible();
  expect(keys).toHaveLength(2);
  expect(keys[0]).toBe(keys[1]);
  expect(await application.repository.recentMovements()).toHaveLength(1);
});
test('supervisor audit cards keep the actor, action and time together on phones', async ({
  page,
}) => {
  await signIn(page, 'supervisor');
  await navigate(page, 'Audit trail', 'Audit trail');
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 840 });
    const card = page.locator('.audit-cards article').first();
    await expect(card.locator('time')).toBeVisible();
    await expect(card.locator('h3')).toBeVisible();
    await expect(card).toContainText('supervisor');
    await card.locator('summary').click();
    await expect(card.locator('p')).toBeVisible();
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await card.locator('summary').click();
  }
});
test('report date inputs retain both local endpoints across recalculation', async ({ page }) => {
  await signIn(page);
  await navigate(page, 'Reports', 'Operational reports');
  const from = page.locator('#report-filter [name=from]'),
    to = page.locator('#report-filter [name=to]');
  await from.fill('2026-01-01T12:00');
  for (const end of ['2026-01-02T12:00', '2026-01-03T12:00']) {
    await to.fill(end);
    const old = await page.locator('#report-filter').elementHandle();
    await page.click('#report-filter [type=submit]');
    await old.waitForElementState('hidden');
    await expect(from).toHaveValue('2026-01-01T12:00');
    await expect(to).toHaveValue(end);
    const params = new URLSearchParams(
      await page.locator('[data-download]').first().getAttribute('data-download'),
    );
    const times = await page.evaluate(
      ([a, b]) => [Date.parse(a), Date.parse(b)],
      ['2026-01-01T12:00', end],
    );
    expect([Number(params.get('from')), Number(params.get('to'))]).toEqual(times);
  }
});

test('all nine Kanban columns collapse independently and fold cards above four', async ({
  page,
}) => {
  const statuses = [
    'Available',
    'Pending',
    'In Transit',
    'In Use',
    'Outside Plant',
    'Hold',
    'Maintenance',
    'Verify',
    'Inactive',
  ];
  await page.route('**/api/state', async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const json = await response.json();
    json.trolleys = statuses.flatMap((status, i) =>
      Array.from({ length: 6 }, (_, n) => ({
        ...json.trolleys[0],
        id: 'asset-' + i + '-' + n,
        status,
      })),
    );
    json.activeMovements = json.trolleys
      .filter((t) => ['Pending', 'In Transit'].includes(t.status))
      .map((t, i) => ({
        id: i + 1,
        trolley: t.id,
        source: t.location,
        destination: 'LINE',
        state: t.status,
        expected: Date.now() + 3600000,
      }));
    await route.fulfill({ response, json });
  });
  await signIn(page);
  await expect(page.locator('.legend button')).toHaveCount(9);
  for (const key of await page.locator('.legend button').all()) {
    await key.hover();
    await expect(page.locator('.ring strong')).toHaveText('6');
    await expect(page.locator('.ring span')).toHaveText(await key.locator('span').textContent());
  }
  await navigate(page, 'Kanban board', 'Kanban board');
  const lanes = page.locator('.lane');
  await expect(lanes).toHaveCount(9);
  for (const lane of await lanes.all()) {
    const cards = lane.locator('.ticket:visible');
    await expect(cards).toHaveCount(4);
    await lane.locator('.lane-title').click();
    await expect(cards).toHaveCount(0);
    await expect(page.locator('.ticket:visible')).toHaveCount(32);
    await lane.locator('.lane-title').click();
    await lane.getByText('Show more').click();
    await expect(cards).toHaveCount(6);
    await lane.getByText('Show less').click();
    await expect(cards).toHaveCount(4);
  }
});
test('each movement day reveals all three counts and can be pinned', async ({ page }) => {
  await signIn(page);
  const days = page.locator('.bar-chart button');
  const output = page.locator('.bar-chart + [role=status]');
  await expect(days).toHaveCount(7);
  for (const day of await days.all()) {
    await day.hover();
    await expect(output).toHaveText(await day.getAttribute('aria-label'));
  }
  await days.last().click();
  await page.mouse.move(1, 1);
  await expect(output).toHaveText(await days.last().getAttribute('aria-label'));
  await days.last().press('Escape');
  await expect(output.locator('b')).toHaveCount(3);
});

test('generated labels decode, download and locate assets through receipt', async ({ page }) => {
  await signIn(page);
  await page.addScriptTag({ url: '/vendor/jsqr.js' });
  await navigate(page, 'Locations', 'Locations');
  async function label(id, code) {
    await page.getByRole('button', { name: 'Generate QR for ' + id, exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.locator('a')).toBeVisible();
    const value = await dialog.locator('img').evaluate((image) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 320;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0, 320, 320);
      return window.jsQR(context.getImageData(0, 0, 320, 320).data, 320, 320)?.data;
    });
    expect(value).toBe(code);
    const download = page.waitForEvent('download');
    await dialog.locator('a').click();
    expect((await download).suggestedFilename()).toContain(id + '.svg');
    await dialog.getByText('Close').click();
    return value;
  }
  const value = await label('STORE', 'LOC:STORE');
  await page.getByText('Scan location', { exact: true }).click();
  await page.locator('#lookup [name=code]').fill(value);
  await page.locator('#lookup button').click();
  await expect(page.locator('h1')).toHaveText('Store');
  await expect(page.getByText('At this location · 1')).toBeVisible();
  await label('TR-001', 'TR-001');
  const sent = await application.request('movements', movement(), application.admin);
  expect(sent.status).toBe(201);
  await page.locator('#refresh').click();
  await expect(page.getByText('At this location · 0')).toBeVisible();
  await expect(page.getByText('Departed · 1')).toBeVisible();
  await page.locator('.location-asset [data-directory]').click();
  await expect(page.locator('h1')).toHaveText('Line');
  await expect(page.getByText('Arriving · 1')).toBeVisible();
  const received = await application.request(
    'movements/' + sent.body.id + '/receive',
    {},
    application.admin,
  );
  expect(received.status).toBe(200);
  await page.locator('#refresh').click();
  await expect(page.getByText('At this location · 1')).toBeVisible();
  await expect(page.getByText('Arriving · 0')).toBeVisible();
  await page.locator('.location-asset [data-asset]').click();
  await expect(page.locator('#lookup [name=code]')).toHaveValue('TR-001');
  await expect(page.getByText('Current location', { exact: false })).toContainText('Line');
});

test('each setup list pages separately without clearing form fields', async ({ page }) => {
  await page.route('**/api/state', async (route) => {
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const json = await response.json();
    for (const kind of ['products', 'locations'])
      json[kind] = Array.from({ length: 23 }, (_, i) => ({
        ...json[kind][0],
        id: kind + i,
        name: 'Example ' + i,
      }));
    await route.fulfill({ response, json });
  });
  await signIn(page);
  await navigate(page, 'Plant setup', 'Plant setup');
  await page.getByLabel('Location ID', { exact: true }).fill('ASM-01');
  const lists = page.locator('.registered .paged-list');
  await expect(lists).toHaveCount(2);
  const first = lists.first();
  const next = first.getByText('Next', { exact: true });
  await expect(first.locator('tbody tr:visible')).toHaveCount(10);
  await next.click();
  await next.click();
  await expect(first.locator('tbody tr:visible')).toHaveCount(3);
  await expect(next).toBeDisabled();
  await expect(lists.last().locator('tbody tr:visible')).toHaveCount(10);
  await first.getByText('Previous', { exact: true }).click();
  await expect(first.locator('tbody tr:visible')).toHaveCount(10);
  await expect(page.getByLabel('Location ID', { exact: true })).toHaveValue('ASM-01');
});

test('scan a configured station first, record departure and receive at the matching station', async ({
  page,
}) => {
  const destination = 'Dock-42';
  expect(
    (
      await application.request(
        'locations',
        { id: destination, name: 'North dock' },
        application.admin,
      )
    ).status,
  ).toBe(201);
  await signIn(page, 'operator');
  await navigate(page, 'Station scan', 'Station scan');
  async function scan(value) {
    await page.locator('#lookup [name=code]').fill(value);
    await page.locator('#lookup [name=code]').press('Enter');
  }
  await scan('TR-001');
  await expect(page.locator('#lookup .error')).toContainText('location QR before');
  await scan('LOC:STORE');
  await expect(page.locator('.station-header')).toContainText('Store');
  await scan('TR-001');
  await expect(page.locator('h1')).toHaveText('Confirm departure');
  await expect(page.locator('#move [name=trolley]')).toHaveAttribute('readonly', '');
  await expect(page.locator('#move [name=completed]')).toHaveCount(0);
  await page.locator('#move [name=destination]').selectOption(destination);
  await page.locator('#move [name=expected]').fill('2039-01-01T11:00');
  await page.locator('#refresh').click();
  await expect(page.locator('#move [name=destination]')).toHaveValue(destination);
  await page.locator('#move button[type=submit]').click();
  await expect(page.locator('.content')).toContainText('TR-001 · Departed');
  await expect(page.locator('.station-header')).toContainText('Store');
  await scan('TR-001');
  await expect(page.locator('#lookup .error')).toContainText('Expected at Dock-42');
  await page.locator('#change-station').click();
  await scan('LOC:' + destination);
  await expect(page.locator('.station-header')).toContainText('North dock');
  await scan('TR-001');
  await expect(page.locator('h1')).toHaveText('Confirm receipt');
  await expect(page.locator('form[id^="receipt-"]')).toHaveCount(1);
  await page.getByText('Confirm arrival', { exact: true }).click();
  await expect(page.locator('.content')).toContainText('TR-001 · Receipt');
  await expect(page.locator('.station-header')).toContainText('North dock');
  expect((await application.repository.trolley('TR-001')).location).toBe(destination);
  expect((await application.repository.recentMovements()).length).toBe(1);
  const [record] = await application.repository.recentMovements();
  await expect(page.locator('.content')).toContainText('Movement #' + record.id);
  await navigate(page, 'Movement history', 'Movement history');
  await expect(page.locator('.content')).toContainText('Movement #' + record.id);
  expect(record.receiver).toBe('operator');
  await expect(page.locator('.content')).toContainText('Received by operator');
});

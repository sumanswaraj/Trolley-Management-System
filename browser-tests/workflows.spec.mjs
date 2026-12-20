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
  await page.getByLabel('Username', { exact: true }).fill(username);
  await page.getByLabel('Password', { exact: true }).fill('test-password-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Plant overview' })).toBeVisible();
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
  await navigate(page, 'Scan trolley / bin', 'Scan trolley / bin');
  await page.getByLabel('Asset ID or tag').fill('TAG-BN');
  await page.getByRole('button', { name: 'Find asset' }).click();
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
    await expect(page.locator('.lane[aria-label="Available"] summary')).toHaveCount(0);
    await lane.getByText('Show 1 more').click();
    await expect(visible).toHaveCount(5);
    await lane.getByText('Show less').click();
    await expect(visible).toHaveCount(4);
  }
  await page.locator('#search').fill('NEW-5');
  await expect(visible).toHaveCount(1);
  await expect(lane.locator('summary')).toHaveCount(0);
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

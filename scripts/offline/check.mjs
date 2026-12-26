import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE_PATH });
const errors = [];
const demo = spawn(process.execPath, ['offline.mjs'], {
  cwd: 'verify/Trolley-Management-Software',
});
try {
  const [bytes] = await once(demo.stdout, 'data');
  const url = bytes.toString().match(/http:\/\/127.0.0.1:\d+/)[0];
  const password = bytes.toString().match(/Password\s+(\w+)/)[1];
  for (const preview of [true, false]) {
    const p = await browser.newPage({ offline: preview });
    p.setDefaultTimeout(4000);
    p.on('pageerror', (e) => errors.push(e.message.slice(0, 130)));
    await p.route('**/*', (r) => {
      const u = r.request().url();
      if (/https?:/.test(u.slice(0, 8)) && !u.startsWith(url + '/')) {
        errors.push('external request');
        return r.abort();
      }
      return r.continue();
    });
    if (preview)
      await p.setContent(readFileSync('Trolley-Management-Software-Preview.html', 'utf8'));
    else await p.goto(url);
    if (!preview) {
      await p.fill('[name=username]', 'admin');
      await p.fill('#password', password);
      await p.click('#login button[type=submit]');
    }
    await p.waitForSelector('h1:text("Plant overview")');
    const chart = p.locator('.distribution');
    for (const arc of await chart.locator('svg [data-slice]').all()) {
      const { index, x, y } = await arc.evaluate((el) => {
        const midpoint = el
          .getPointAtLength(el.getTotalLength() / 2)
          .matrixTransform(el.getScreenCTM());
        return { index: el.dataset.slice, x: midpoint.x, y: midpoint.y };
      });
      const key = chart.locator('.legend button').nth(Number(index));
      await p.mouse.move(x, y);
      assert.equal(
        await chart.locator('.ring strong').textContent(),
        await key.locator('b').textContent(),
      );
      assert.equal(
        await chart.locator('.ring span').textContent(),
        await key.locator('span').textContent(),
      );
    }
    await p.mouse.move(1, 1);
    assert.equal(await chart.locator('.ring strong').textContent(), '24');
    await p.click('nav [data-page=kanban]');
    await p.waitForSelector('.ticket');
    assert.equal(await p.locator('.ticket').count(), 24);
    const lanes = p.locator('.lane[open]');
    const counts = await lanes.locator('.lane-title span').allTextContents();
    assert.deepEqual(counts.slice(0, 3), ['11', '6', '4']);
    const controls = await lanes
      .locator('.lane-more')
      .evaluateAll((items) => items.slice(0, 3).map((item) => item.getBoundingClientRect().top));
    assert.equal(new Set(controls).size, 1);
    const heights = await p
      .locator('.ticket:visible')
      .evaluateAll((cards) => cards.map((c) => c.offsetHeight));
    assert.equal(new Set(heights).size, 1);
    for (const lane of await lanes.all()) {
      const cards = lane.locator('.ticket:visible');
      const count = await lane.locator('.ticket').count();
      const more = lane.locator('.lane-more');
      assert.equal(await cards.count(), Math.min(count, 4));
      assert.equal(await more.innerText(), 'Show more');
      const top = await more.evaluate((button) => button.offsetTop);
      await more.click();
      assert.equal(await cards.count(), count);
      if (count >= 4) assert.equal(await more.evaluate((button) => button.offsetTop), top);
      assert.equal(await more.innerText(), 'Show less');
      assert.ok(await lane.locator('.ticket .ticket-detail').first().isVisible());
      await more.click();
      assert.equal(await cards.count(), Math.min(count, 4));
    }
    await p.click('nav [data-page=scan]');
    await p.fill('#lookup [name=code]', 'LOC:STORE');
    await p.click('#lookup button[type=submit]');
    await p.waitForSelector('h1:text("Main stores")');
    for (const kind of ['locations', 'trolleys']) {
      await p
        .locator('[data-label="' + kind + '"]')
        .first()
        .click();
      await p.waitForSelector('#label-dialog a');
      assert.ok(await p.locator('#label-dialog img').evaluate((img) => img.naturalWidth > 0));
      await p.click('#close-label');
    }
    await p.click('nav [data-page=station]');
    for (const code of ['LOC:STORE', 'TR-001']) {
      await p.fill('#lookup [name=code]', code);
      await p.click('#lookup button[type=submit]');
      if (code === 'LOC:STORE') await p.waitForSelector('.station-header');
    }
    await p.waitForSelector('h1:text("Confirm departure")');
    assert.equal(await p.inputValue('#move [name=trolley]'), 'TR-001');
    assert.equal(await p.inputValue('#move [name=station]'), 'STORE');
    await p.click('#cancel-station-asset');
    await p.click('nav [data-page=scan]');
    await p.fill('[data-view=scan] #lookup [name=code]', 'TAG-1');
    await p.click('#lookup button[type=submit]');
    await p.waitForSelector('h3:text("TR-001")');
    if (!preview) {
      await p.click('.content [data-page=movement]');
      await p.selectOption('[name=destination]', 'LINE');
      await p.fill('[name=expected]', '2039-01-01T10:00');
      await p.click('#move button[type=submit]');
      await p
        .locator('section.card')
        .filter({ hasText: 'TR-001' })
        .getByText('Confirm arrival', { exact: true })
        .first()
        .click();
      await p.waitForSelector('h3:text("TR-001")', { state: 'detached' });
    }
    for (const name of [
      'checks',
      'maintenance',
      'jobs',
      'reports',
      'history',
      'analytics',
      'locations',
      'products',
      'alerts',
      'overdue',
      'import',
      'users',
      'policies',
      'readers',
      'register',
      'masters',
      'audit',
      'approvals',
      'fleet',
    ]) {
      await p.click('nav [data-page=' + name + ']');
      await p.waitForSelector('nav [data-page=' + name + '][aria-current]');
    }
    console.log(
      preview ? 'HTML offline check passed' : 'Packaged app sign-in, departure and receipt passed',
    );
  }
} finally {
  demo.kill('SIGINT');
  await browser.close();
  console.log(errors);
}
assert.equal(errors.length, 0);

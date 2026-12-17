const { enterWorkspace } = require('./test-workspace.cjs');
// Run against the local static site with Playwright installed.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: 1300, height: 920 } });
    const errors = [];
    const url = process.env.BENCH_URL || 'http://127.0.0.1:6092/';
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('request', (r) => {
      if (r.method() !== 'GET' || new URL(r.url()).origin !== new URL(url).origin)
        errors.push('Unexpected request ' + r.url());
    });
    const q = (s) => page.locator(s);
    const wait = async (s) => q(s).waitFor({ state: 'visible', timeout: 12000 });
    const click = (s) => q(s).click();
    const log = async () => (await q('#logs div').allTextContents()).join('\n');
    const screenshot = async (name) => {
      if (process.env.CAPTURE)
        await page.screenshot({ path: process.env.CAPTURE + '/' + name + '.png', fullPage: true });
    };
    try {
      await page.goto(url);
      await wait('#run.on');
      await enterWorkspace(page);
      await wait('#editor .view-lines');
      await wait('#build:enabled');
      const checkJumper = async (mode, six, seven) => {
        await wait('#help:has-text("' + mode + '")');
        await wait('#leftLevel:has-text("' + six + '")');
        await wait('#rightLevel:has-text("' + seven + '")');
        assert.match(await log(), new RegExp('MODE +' + mode));
      };
      await wait('#device[data-view="3d"]');
      await wait('#pcb');
      await checkJumper('Pulse', 'HIGH', 'LOW');
      await screenshot('editor');
      const initial = await q('#switch').boundingBox();
      await click('#zoom');
      await wait('#zoom[aria-pressed=true]');
      await page.waitForFunction(
        (w) => document.querySelector('#switch').getBoundingClientRect().width > w,
        initial.width,
      );
      await screenshot('controls');
      await click('#jpRight');
      await checkJumper('Toggle', 'HIGH', 'HIGH');
      await click('#switch');
      await wait('#lamp.on');
      await wait('#input.high');
      await click('#switch');
      await wait('#lamp:not(.on)');
      await click('#home');
      await wait('#zoom[aria-pressed=false]');
      const canvas = await q('#pcb').boundingBox();
      await page.mouse.move(canvas.x + canvas.width * 0.37, canvas.y + canvas.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(canvas.x + canvas.width * 0.5, canvas.y + canvas.height * 0.72, {
        steps: 6,
      });
      await page.mouse.up();
      await click('#jpLeft');
      await checkJumper('Hold', 'LOW', 'HIGH');
      await screenshot('hold');
      const b = await q('#switch').boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await wait('#lamp.on');
      await page.mouse.up();
      await wait('#lamp:not(.on)');
      assert.equal((await log()).match(/BENCH: entering app_main/g).length, 1);
      await click('#home');
      await click('#reset');
      await wait('#run.on');
      await checkJumper('Hold', 'LOW', 'HIGH');
      await click('#jpRight');
      await checkJumper('Pulse', 'HIGH', 'LOW');
      console.log('JP1 toggle, hold, pulse and reset passed.');
      // Exercise actual keyboard events in Monaco, including typing space.
      await q('#editor .view-line').nth(1).click();
      await page.keyboard.press('End');
      await page.keyboard.press('Shift+Home');
      await page.keyboard.type('#define PULSE_MS 2000');
      assert.doesNotMatch(await log(), /PRESS/);
      await click('#build');
      await wait('#notice:not(.busy):not([hidden])');
      console.log(await q('#result').textContent(), (await log()).slice(-190));
      await wait('#help:has-text("2000 ms")');
      await wait('#run.on');
      await click('#switch');
      await wait('#lamp.on');
      await screenshot('built');
      await wait('#lamp:not(.on)');
      const times = [...(await log()).matchAll(/([0-9.]+) sLED +(?:ON|OFF)/g)].map((m) => +m[1]);
      console.log('Pulse seconds', times);
      assert(Math.abs(times.at(-1) - times.at(-2) - 2) < 0.05);
      await q('#editor .view-line').nth(1).click();
      await page.keyboard.press('End');
      await page.keyboard.type('INVALID');
      await click('#build');
      await wait('#notice.bad');
      console.log((await q('#result').textContent()).slice(0, 300));
      await screenshot('failed');
      await click('#switch');
      await wait('#lamp.on');
      assert.match(await log(), /PRESS  2/);
      await click('#restore');
      await click('#build');
      await wait('#notice:not(.busy):not([hidden])');
      await wait('#help:has-text("500 ms")');
      console.log(await q('#result').textContent());
      // Change arbitrary C logic independently of the pulse constant.
      await q('#editor .view-line').first().click();
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.insertText(
        '#include <stdio.h>\nvoid app_main(void) { static int x=37; printf("Answer %d\\n",x+5); }',
      );
      await page.keyboard.press('ControlOrMeta+Enter');
      await wait('#notice:not(.busy):not([hidden])');
      await page.waitForFunction(
        () => document.querySelector('#logs').textContent.includes('Answer 42'),
        null,
        { timeout: 3000 },
      );
      console.log('Custom app_main passed.');
      await click('#restore');
      await click('#build');
      await wait('#notice:not(.busy):not([hidden])');
      await click('#reset');
      await wait('#run.on');
      await wait('#help:has-text("500 ms")');
      await click('#serialTab');
      await click('#switch');
      await wait('#lamp.on');
      await click('#sourceTab');
      await page.setViewportSize({ width: 390, height: 844 });
      await screenshot('mobile-build');
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(errors, []);
      console.log('PASS');
    } catch (e) {
      console.log('Failure', errors, await q('#result').textContent(), (await log()).slice(-350));
      await screenshot('failure');
      throw e;
    }
  } finally {
    await browser.close();
  }
})();

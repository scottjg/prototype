// Exercise the built artifact on a blank origin with no Python adapter,
// isolation headers, cached service worker or files outside the project URL.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { enterWorkspace } from './test-workspace.cjs';
import { preview } from './preview-pages.mjs';
import { spawn } from 'node:child_process';

const { server, url } = await preview();
const pages = new URL(url);
async function smoke(name, ...args) {
  await new Promise((done, fail) => {
    const child = spawn(process.execPath, ['tools/' + name, ...args], {
      stdio: 'inherit',
      env: { ...process.env, BENCH_URL: url },
    });
    child.once('error', fail);
    child.once('exit', (code) =>
      code === 0 ? done() : fail(Error(name + ' failed with ' + code)),
    );
  });
}
async function checkPages() {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1376, height: 900 } });
    const errors = [],
      requests = new Set();
    page.setDefaultTimeout(20000);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (res) => {
      if (res.status() >= 400) errors.push(res.status() + ' ' + res.url());
    });
    page.on('request', (req) => {
      if (!req.url().startsWith('http')) return;
      const target = new URL(req.url());
      if (!req.url().startsWith(url) || req.method() !== 'GET' || target.pathname.includes('/api/'))
        errors.push(req.url());
      requests.add(target.pathname.slice(pages.pathname.length));
    });
    const wait = (selector) => page.locator(selector).waitFor({ state: 'visible' });
    await page.goto(url);
    await wait('#run.on');
    await wait('#build:enabled');
    assert(await page.evaluate(() => crossOriginIsolated && !!navigator.serviceWorker.controller));
    await wait('#apiDialog[open]');
    assert.equal(await page.innerText('#keyCancel'), 'Explore without a key');
    await page.keyboard.press('Escape');
    await page.locator('#apiDialog').waitFor({ state: 'hidden' });
    await page.click('[data-target=switch]');
    await wait('#lamp.on');
    await page.click('#keySettings');
    await wait('#apiDialog[open]');
    await page.click('#keyCancel');
    assert(await page.isHidden('#apiDialog'));
    await page.click('#mechTab');
    await wait('#barePanel');
    await page.click('#simTab');
    await page.click('#keySettings');
    assert.equal(await page.locator('#replayPanel,#exampleCase,#openSample,#keySkip').count(), 0);
    for (const path of ['rev-b.js', 'opus-case.json', 'fixtures/enclosure.json'])
      assert(!existsSync('dist/' + path));
    await enterWorkspace(page);
    await wait('#walkthrough');
    await wait('#aiComposer');
    assert.equal(await page.locator('#aiLog').innerText(), '');
    await page.click('#mechTab');
    await wait('#barePanel');
    await page.evaluate(() => document.fonts.ready);
    if (existsSync('dist/fonts/desktop/faces.css')) {
      for (const name of ['mono', 'sans', 'serif'])
        assert(requests.has('fonts/desktop/' + name + '-normal.woff2'), name);
    }
    if (process.env.CAPTURE)
      await page.screenshot({ path: process.env.CAPTURE + '/pages-design.png' });
    await page.click('#aiClose');
    await wait('#generateCase');
    assert(!(await page.isVisible('#caseExport')));
    await page.click('#pcbTab');
    await wait('#pcbFit:enabled');
    const frame = page.frames().find((f) => f.url() === url + 'kicad/index.html');
    assert(
      await frame.evaluate(() => crossOriginIsolated && typeof SharedArrayBuffer === 'function'),
    );
    await page.reload();
    await wait('#run.on');
    assert(await page.evaluate(() => crossOriginIsolated));
    assert(!(await page.isVisible('#apiDialog')));
    assert.deepEqual(errors, []);
    console.log(
      'PASS · Pages subpath, isolation, optional key, simulator and Mechanical without a key, no backend or external requests',
    );
  } finally {
    await browser.close();
  }
}
try {
  await checkPages();
  await smoke('test-frontend.mjs');
  await smoke('test-firmware.mjs');
  await smoke('test-placement.mjs');
  await smoke('test-resize.mjs');
  await smoke('test-resize.mjs', '--oled');
  await smoke('test-routing.mjs');
  await smoke('test-add.mjs');
  await smoke('test-footprint.mjs');
  await smoke('test-schematic.mjs');
  await smoke('test-schematic.mjs', '--cold');
  await smoke('test-redesign.mjs');
  await smoke('test-controls.mjs');
  await smoke('test-display.mjs');
  await smoke('test-encoder.mjs');
  await smoke('test-shift.mjs');
  for (const file of ['test-pcb.cjs', 'smoke.cjs', 'test-mechanical.cjs']) await smoke(file);
} finally {
  server.close();
}

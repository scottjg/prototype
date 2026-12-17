// Reopen a real exported Claude-generated part. Use the browser compiler,
// emulator and visible control, without invoking a model or reading UART.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { enterWorkspace } from './test-workspace.cjs';
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1460, height: 960 } });
const shot = async (name) => {
  if (process.env.CAPTURE)
    await page.screenshot({ path: process.env.CAPTURE + '/' + name + '.png' });
};
try {
  const errors = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.log(e.message);
  });
  page.setDefaultTimeout(18000);
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 200));
  });
  const url = process.env.BENCH_URL || 'http://127.0.0.1:6094/claude-prototype/';
  await page.goto(url + '?demo=shift');
  await page.waitForFunction(() => crossOriginIsolated);
  await enterWorkspace(page);
  await page.waitForSelector('#run.on');
  await page.waitForSelector('#build:enabled', { timeout: 60000 });
  await page.click('#programs');
  for (const ref of ['D1', 'DS1', 'U3']) {
    await page.click('[data-ref=' + ref + ']');
    assert.ok((await page.textContent('#programText')).includes('read('));
  }
  await page.waitForFunction(
    () => JSON.parse(document.querySelector('#programState').textContent).state.latch === 192,
  );
  await shot('programs');
  await page.click('#programPress');
  await page.waitForFunction(
    () => JSON.parse(document.querySelector('#programState').textContent).state.latch === 249,
  );
  await page.click('#regenerate');
  assert.match(await page.inputValue('#aiInput'), /U3/);
  await page.click('#aiClose');
  await page.click('#reset');
  await page.waitForSelector('#run.on');
  const { readFile } = await import('node:fs/promises');
  const { inferBoard } = await import('../site/kicad.mjs');
  const fixture = JSON.parse(await readFile('tools/fixtures/595.json', 'utf8'));
  const generated = await page.evaluate(async (f) => {
    const { runComponent, runFootprint } = await import('./cad-runner.mjs');
    const { spec } = await runFootprint(f.footprint);
    const { model } = await runComponent({ spec, script: f.model });
    const { script, ...program } = f.program;
    return (await runComponent({ spec: { ...spec, model }, script, program })).model;
  }, fixture);
  const board = inferBoard(await readFile('site/model/Bench-01-shift.kicad_pcb', 'utf8'));
  assert.deepEqual(generated, board.placements.U3.body.model);
  for (const [i, expected] of [
    'ABCDEF',
    'BC',
    'ABDEG',
    'ABCDG',
    'BCFG',
    'ACDFG',
    'ACDEFG',
    'ABC',
    'ABCDEFG',
    'ABCDFG',
    'ABCDEF',
  ].entries()) {
    if (i === 1) {
      await page.hover('#switch');
      await page.mouse.down();
      await page.waitForFunction(
        () => document.querySelector('#position-U3').textContent === 'shift 249 · latch 192',
      );
      assert.equal(await page.textContent('#deviceOutputs'), 'DS1 · A B C D E F');
      await shot('held');
      await page.mouse.up();
    } else if (i) await page.click('#switch');
    await page.waitForFunction(
      (target) => {
        const value = document.getElementById('deviceOutputs').textContent;
        return value.split(' · ')[1]?.split(' ').sort().join('') === target;
      },
      expected,
      { timeout: 6000 },
    );
    console.log(i, await page.textContent('#position-U3'));
    if (i === 2 || i === 8) await shot('shift-' + i);
  }
  await page.click('#mechTab');
  await page.waitForSelector('#editCode:enabled');
  await shot('mechanical');
  await page.click('#schTab');
  await page.waitForSelector('#schExport:enabled');
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#schExport')]);
  assert((await readFile(await file.path(), 'utf8')).includes('"U3"'));
  await page.click('#pcbTab');
  await page.waitForSelector('#pcbFit:enabled');
  const pcb = page.frames().find((f) => f.url().endsWith('/kicad/index.html'));
  const saved = await pcb.evaluate(() => benchPCB.snapshot(false));
  assert.equal(saved.unrouted, 0);
  assert.deepEqual(inferBoard(saved.source).devices.U3.program, fixture.program);
  await page.click('#simTab');
  await page.waitForSelector('#run.on');
  await page.waitForFunction(
    () => document.querySelector('#position-U3').textContent === 'shift 192 · latch 192',
  );
  await page.click('#switch');
  await page.waitForFunction(
    () => document.querySelector('#deviceOutputs').textContent === 'DS1 · B C',
  );
  assert.deepEqual(errors, []);
  console.log(
    'PASS · 74HC595 holds until latch, counts 0–9, wraps, opens in Mechanical, schematic and KiCad, zero unrouted',
  );
} catch (e) {
  await page
    .locator('#serialTab')
    .click({ timeout: 1000 })
    .catch(() => {});
  console.log((await page.innerText('body')).slice(-1400));
  await shot('failure');
  throw e;
} finally {
  await browser.close();
}

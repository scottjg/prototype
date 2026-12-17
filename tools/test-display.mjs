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
  page.on('pageerror', (e) => errors.push(e.message));
  const url = process.env.BENCH_URL || 'http://127.0.0.1:6094/claude-prototype/';
  await page.goto(url + '?demo=display');
  await page.waitForFunction(() => crossOriginIsolated);
  await enterWorkspace(page);
  await page.waitForSelector('#run.on');
  await page.waitForSelector('#build:enabled', { timeout: 60000 });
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
    if (i) await page.click('#switch');
    await page.waitForFunction(
      (target) => {
        const value = document.getElementById('deviceOutputs').textContent;
        return value.split(' · ')[1]?.split(' ').sort().join('') === target;
      },
      expected,
      { timeout: 6000 },
    );
    if (i === 2 || i === 8) await shot('display-' + i);
  }
  await page.click('#mechTab');
  await page.waitForSelector('#editCode:enabled');
  await shot('mechanical');
  await page.click('#schTab');
  await page.waitForSelector('#schExport:enabled');
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#schExport')]);
  const { readFile } = await import('node:fs/promises');
  assert((await readFile(await file.path(), 'utf8')).includes('"DS1"'));
  await page.click('#pcbTab');
  await page.waitForSelector('#pcbFit:enabled');
  const pcb = page.frames().find((f) => f.url().endsWith('/kicad/index.html'));
  assert.equal(await pcb.evaluate(() => benchPCB.snapshot(false).unrouted), 0);
  // Drag performance depends on the native field staying short, even after
  // replacing a model. Snapshots and downloads must resolve each undo version.
  const field = (s) => s.match(/\(property "Bench model" "([^"]+)"/)?.[1];
  const snapshot = () => pcb.evaluate(() => benchPCB.snapshot(false).source);
  const native = async () =>
    field(
      await pcb.evaluate(
        () =>
          JSON.parse(Module.kicadCollabSnapshotItems()).added.find((item) =>
            item.sexpr.includes('(property "Reference" "DS1"'),
          ).sexpr,
      ),
    );
  const original = field(await snapshot()),
    key = await native();
  assert(original.length > 1000 && key.length < 64);
  const model = JSON.parse(atob(original));
  model.shapes[0].base = '#383838';
  const changed = btoa(JSON.stringify(model));
  await pcb.evaluate(async (encoded) => {
    const { uuid: id } = JSON.parse(Module.kicadBoardStatus()).footprints.find(
      (f) => f.ref === 'DS1',
    );
    await benchPCB.translate({
      source: benchPCB.snapshot(false).source,
      modelEdit: { id, encoded },
    });
  }, changed);
  assert.equal(field(await snapshot()), changed);
  const updated = await native();
  assert(updated !== key && updated.length < 64);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#pcbExport')]);
  const exported = await readFile(await download.path(), 'utf8');
  assert.equal(field(exported), changed);
  assert(!exported.includes('cc-model:'));
  await page.mouse.click(269, 94); // Native KiCad Undo
  await pcb.waitForFunction(
    (value) => !Module.kicadCollabBusy() && benchPCB.snapshot(false).source.includes(value),
    original,
    { timeout: 4000, polling: 100 },
  );
  assert.equal(await native(), key);
  assert.equal(field(await snapshot()), original);
  console.log('PASS · compact live model fields, replacement, portable export and native undo');
  await page.click('#simTab');
  await page.waitForSelector('#deviceOutputs:visible');
  assert.deepEqual(errors, []);
  console.log(
    'PASS · generated display counts 0–9, wraps, opens in Mechanical, schematic and KiCad, zero unrouted',
  );
} catch (e) {
  console.log(await page.innerText('#deviceOutputs'));
  await shot('failure');
  throw e;
} finally {
  await browser.close();
}

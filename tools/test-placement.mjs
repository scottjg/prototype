// Exercise the shipped KiCad engine and toolbar on a fresh in-memory board.
// --live sends the request via the local Claude Code adapter.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { sse } from './mock-stream.mjs';
import { inferBoard } from '../site/kicad.mjs';
import { proposeMove } from '../site/pcb-placement.mjs';
import { readFile } from 'node:fs/promises';
const part = { id: 'a', ref: 'D1', pos: [5, 5], bbox: [4, 4, 6, 6], side: 'front' };
const testBoard = {
  report: { footprints: [part, { ...part, id: 'b', ref: 'D2', bbox: [8, 4, 10, 6] }] },
  ring: [
    [0, 0],
    [20, 0],
    [20, 10],
    [0, 10],
  ],
  holes: [],
};
const shift = (dx_mm) => proposeMove(testBoard, { ref: 'D1', dx_mm, dy_mm: 0 });
assert.throws(() => shift(0), /unchanged/);
assert.throws(() => shift(-5), /outside/);
assert.throws(() => shift(4), /overlap D2/);
assert.deepEqual(shift(-1.5).to, [3.5, 5]);
part.locked = true;
assert.throws(() => shift(-1), /locked/);

const live = process.argv.includes('--live');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1240, height: 875 } });
  page.setDefaultTimeout(20000);
  const errors = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.log(e.message);
  });
  const url =
    process.env.BENCH_URL ||
    (live ? 'http://127.0.0.1:6095/' : 'http://127.0.0.1:6094/claude-prototype/');
  const click = (id) => page.click('#' + id),
    wait = (id) => page.waitForSelector('#' + id);
  const shot = async (name) => {
    if (process.env.CAPTURE)
      await page.screenshot({ path: process.env.CAPTURE + '/placement-' + name + '.png' });
  };
  const reads = [],
    inspections = [];
  if (!live)
    await page.route('https://api.anthropic.com/**', async (route) => {
      const last = route.request().postDataJSON().messages.at(-1).content;
      let block =
        typeof last === 'string' && last.includes('Continue the original request')
          ? { name: 'read_simulator', input: {} }
          : { name: 'get_pcb_placement', input: {} };
      if (Array.isArray(last)) {
        const result = last[0];
        if (result.is_error) block = { text: result.content[0].text };
        else {
          const data = JSON.parse(result.content[0].text);
          if (data.footprints) reads.push(data.footprints.find((fp) => fp.ref === 'D1').pos);
          if (data.controls?.D1) inspections.push(data);
          block = data.footprints
            ? {
                name: 'move_component',
                input: { ref: 'D1', dx_mm: 3, dy_mm: 0, next_step: 'Check D1 in the simulator' },
              }
            : { text: 'Review the proposed move.' };
        }
      }
      await route.fulfill({ contentType: 'text/event-stream', body: sse([block]) });
    });
  await page.goto(url);
  await wait('run.on');
  await wait('build:enabled');
  if (!live) {
    await page.fill('#apiKey', 'sk-ant-test-credential-only');
    await click('keySubmit');
  } else assert.equal(await page.locator('html[data-hosted]').count(), 0);
  await click('pcbTab');
  await wait('pcbFit:enabled');
  const frame = page.frames().find((f) => f.url().includes('/kicad/index.html'));
  const status = () => frame.evaluate(() => JSON.parse(Module.kicadBoardStatus()));
  const led = async () => (await status()).footprints.find((f) => f.ref === 'D1');
  const original = await led();
  const bootLog = await page
    .locator('#logs')
    .first()
    .evaluateHandle((el) => el.firstElementChild);
  const ask = async () => {
    if (!(await page.isVisible('#assistant'))) await click('askClaude');
    if (!live)
      await page.fill('#aiInput', 'Move D1 3 mm right and check its position in the simulator.');
    else if (await page.isVisible('#moveLed')) await click('moveLed');
    else await page.fill('#aiInput', 'Move D1 3 mm to the right.');
    await click('aiSend:enabled');
    await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: live ? 180000 : 25000 });
    const log = await page.innerText('#aiLog');
    if (live) console.log(log.slice(-420));
    assert(await page.isVisible('#moveApply'), log);
    assert(await page.isVisible('#pcbWorkspace'));
  };
  await ask();
  assert.deepEqual(await led(), original);
  await shot('review');
  if (!live) {
    await wait('moveNext');
    await click('moveDiscard');
    assert.deepEqual(await led(), original);
    assert.equal(inspections.length, 0);
    await click('aiClose');
    await ask();
  }
  await click('moveApply');
  await page.locator('#moveReview').waitFor({ state: 'hidden' });
  console.log((await page.innerText('#aiLog')).slice(-230));
  await shot('applied');
  const moved = await led();
  assert.deepEqual(moved, { ...original, x: original.x + 3000000 });
  assert.equal((await status()).unrouted, 1);
  const [download] = await Promise.all([page.waitForEvent('download'), click('pcbExport')]);
  const source = await readFile(await download.path(), 'utf8');
  assert.equal(inferBoard(source).placements.D1.x, 65.27);
  if (!live) {
    await page.locator('#aiStop').waitFor({ state: 'hidden' });
    assert.equal(inspections.length, 1);
    assert.equal(inspections[0].unrouted, 1);
    assert.deepEqual(inspections[0].controls.D1.center, inferBoard(source).controls.D1.center);
    assert(await page.isVisible('#pcbWorkspace'), 'Inspecting simulation should not switch tabs');
    await click('aiClose');
    await click('simTab');
    await wait('result:has-text("1 unrouted")');
    await wait('run.on');
    assert(await bootLog.evaluate((el) => el.isConnected), 'Moving D1 rebooted the ESP32');
    await click('pcbTab');
    await wait('pcbFit:enabled');
    await ask();
    assert.deepEqual(reads.at(-1), [165.27, 100.25]);
  }
  await click('aiClose');
  await page.waitForTimeout(200);
  await page.mouse.click(269, 94);
  await page.waitForTimeout(300);
  assert.deepEqual(await led(), original);
  assert.equal((await status()).unrouted, 0);
  await shot('undo');
  if (!live) {
    await click('askClaude');
    await click('moveApply');
    await wait('aiLog .issue:has-text("PCB changed")');
    assert.deepEqual(await led(), original);
    assert.equal(inspections.length, 1, 'A rejected approval must not resume chat');
    // Force an open outline for one sync. Undo above left a newer KiCad
    // revision. Rejecting it must not overwrite the running board or cache it.
    await frame.evaluate(() => {
      const read = benchPCB.snapshot;
      benchPCB.snapshot = (render) => {
        const board = read(render);
        if (render) {
          benchPCB.snapshot = read;
          board.outlineClosed = false;
        }
        return board;
      };
    });
    await click('simTab');
    await wait('pcbMessage:has-text("Close the board outline")');
    assert(await page.isVisible('#pcbWorkspace'));
    await click('simTab');
    await wait('result:has-text("0 unrouted")');
    assert(await bootLog.evaluate((el) => el.isConnected));
    console.log(
      'PASS · auto-resume, discard, stale approval, invalid PCB recovery and uninterrupted ESP32',
    );
  }
  assert.deepEqual(errors, []);
  console.log(
    'PASS · native footprint translation, download, unrouted count, single KiCad toolbar Undo',
  );
} finally {
  await browser.close();
}

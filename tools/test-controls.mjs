// Mock only Claude's tool choices. Use KiCad's actual schematic, PCB and
// router, then drive the new pins through compiled code in esp32sim.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { sse } from './mock-stream.mjs';
import { inferBoard } from '../site/kicad.mjs';

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
const errors = [],
  replies = [],
  results = [];
page.on('pageerror', (e) => errors.push(e.message));
page.setDefaultTimeout(30000);
const wait = (id) => page.waitForSelector('#' + id);
const click = (id) => page.click('#' + id);
const tool = (name, input = {}) => ({ name, input });
async function send(prompt, ...steps) {
  replies.push(...steps, { text: 'Ready for review.' });
  await page.fill('#aiInput', prompt);
  await click('aiSend:enabled');
  await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: 60000 });
}
async function edit(script) {
  await send(
    'Change the controls.',
    tool('get_schematic'),
    tool('execute_schematic_script', { script, pcb: 'route' }),
  );
  await click('moveApply');
  await wait('pcbBanner');
  await click('moveApply');
  await wait('pcbFit:enabled');
  const snapshot = await page
    .frames()
    .find((f) => f.url().endsWith('/kicad/index.html'))
    .evaluate(() => benchPCB.snapshot(false));
  assert.equal(snapshot.unrouted, 0);
  await click('simTab');
  await wait('run.on');
  return inferBoard(snapshot.source);
}
try {
  await page.route('https://api.anthropic.com/**', async (route) => {
    const blocks = route.request().postDataJSON().messages.at(-1).content;
    if (Array.isArray(blocks))
      for (const b of blocks) {
        const text = b.content[0].text;
        if (b.is_error) errors.push(text);
        else results.push(JSON.parse(text));
      }
    await route.fulfill({
      contentType: 'text/event-stream',
      body: sse([replies.shift() ?? { text: 'Done.' }]),
    });
  });
  await page.goto(process.env.BENCH_URL ?? 'http://127.0.0.1:6094/claude-prototype/');
  await wait('run.on');
  await page.fill('#apiKey', 'sk-ant-test-credential-only');
  await click('keySubmit');
  if (await page.isVisible('#walkthrough')) await click('guideToggle');
  await click('pcbTab');
  await wait('pcbExport:enabled');
  const board = await edit(`
   removePart("JP1");removePart("SW1");removePart("D1");
   led("D9");button("SW8");resistor("R8","330");
   connect("GND","D9.1","SW8.2");
   connect("STATUS",board.available[0].port,"R8.1");
   connect("ANODE","R8.2","D9.2");
   connect("KEY",board.available[1].port,"SW8.1");
 `);
  for (const ref of ['SW1', 'D1', 'JP1', 'R1']) assert(!board.placements[ref]);
  assert.deepEqual(Object.keys(board.controls).sort(), ['D9', 'SW8']);
  assert.equal(await page.getAttribute('#switch', 'data-control'), 'SW8');
  assert.equal(await page.getAttribute('#lamp', 'data-control'), 'D9');
  const { SW8, D9 } = board.controls;
  await send(
    'Build and check the new firmware.',
    tool('get_firmware'),
    tool('build_firmware', {
      edits: [
        { find: 'GPIO_NUM_5', replace: 'GPIO_NUM_' + SW8.gpio },
        { find: 'GPIO_NUM_17', replace: 'GPIO_NUM_' + D9.gpio },
      ],
    }),
    tool('press_button'),
  );
  const observation = results.find((r) => r.pressed);
  assert.equal(observation?.pressed, 'SW8');
  assert(observation.edges.some((e) => e.gpio === SW8.gpio && !e.level));
  assert(observation.edges.some((e) => e.gpio === D9.gpio && e.level));
  assert(observation.indicators.D9.lit);
  await click('fwApply');
  await wait('lamp.on');
  await click('switch');
  await wait('lamp:not(.on)');
  await click('mechTab');
  await wait('barePanel');
  await click('simTab');
  const empty = await edit('removePart("SW8");removePart("D9");');
  assert.equal(Object.keys(empty.controls).length, 0);
  assert.equal(await page.locator('[data-control]').count(), 0);
  await click('mechTab');
  await wait('barePanel');
  await click('simTab');
  const rebuilt = await edit(`
   led("D7");button("SW6");resistor("R9","470");
   connect("GND","D7.1","SW6.2");
   connect("OUT",board.available[0].port,"R9.1");
   connect("LIGHT","R9.2","D7.2");
   connect("INPUT",board.available[1].port,"SW6.1");
 `);
  assert.equal(rebuilt.controls.D7.series, 'R9');
  assert.equal(rebuilt.controls.SW6.kind, 'button');
  assert.deepEqual(errors, []);
  console.log(
    'PASS · replaced every control, routed, ran firmware, tested new GPIOs then removed and rebuilt all controls',
  );
} catch (err) {
  console.error(errors, (await page.innerText('#aiLog')).slice(-900));
  throw err;
} finally {
  await browser.close();
}

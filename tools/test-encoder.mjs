// End-to-end, using the generated model embedded in the KiCad file.
// The seven-segment levels come from esp32sim, independent of UART text.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { inferBoard } from '../site/kicad.mjs';
import { sse } from './mock-stream.mjs';
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
const shot = async (name) => {
  if (process.env.CAPTURE)
    await page.screenshot({ path: process.env.CAPTURE + '/' + name + '.png' });
};
const errors = [],
  calls = [],
  results = [];
page.on('pageerror', (e) => {
  errors.push(e.message);
  console.log(e.message);
});
page.setDefaultTimeout(15000);
const wait = (s) => page.waitForSelector(s),
  click = (s) => page.click(s);
const digit = async (expected) => {
  await page.waitForFunction(
    (target) =>
      document
        .getElementById('deviceOutputs')
        .textContent.split(' · ')[1]
        ?.split(' ')
        .sort()
        .join('') === target,
    ['ABCDEF', 'BC', 'ABDEG', 'ABCDG', 'BCFG', 'ACDFG', 'ACDEFG', 'ABC', 'ABCDEFG', 'ABCDFG'][
      expected
    ],
    { timeout: 6000 },
  );
  console.log('Digit', expected, '·', await page.textContent('#position-SW4'));
};
try {
  await page.exposeFunction('reply', (body) => {
    const last = JSON.parse(body).messages.at(-1).content;
    if (Array.isArray(last)) results.push(last[0].content[0].text);
    return sse([calls.shift() || { text: 'Test completed.' }]);
  });
  await page.addInitScript(() => {
    const fetch = window.fetch;
    window.fetch = async (url, options) =>
      url === 'https://api.anthropic.com/v1/messages'
        ? new Response(await window.reply(options.body), {
            headers: { 'Content-Type': 'text/event-stream' },
          })
        : fetch(url, options);
  });
  const url = process.env.BENCH_URL || 'http://127.0.0.1:6094/claude-prototype/';
  await page.goto(url + '?demo=encoder');
  await page.fill('#apiKey', 'sk-ant-test-credential-only');
  await click('#keySubmit');
  await wait('#run.on');
  await wait('#build:enabled');
  await digit(0);
  await shot('encoder');
  const shaft = '#part-SW4';
  const fixture = JSON.parse(await readFile('tools/fixtures/pec11r.json', 'utf8'));
  const generated = await page.evaluate(async (f) => {
    const { runComponent, runFootprint } = await import('./cad-runner.mjs');
    const { spec } = await runFootprint(f.footprint);
    const { model } = await runComponent({ spec, script: f.model });
    const { script, ...program } = f.program;
    return (await runComponent({ spec: { ...spec, model }, program, script })).model;
  }, fixture);
  const board = inferBoard(await readFile('site/model/Bench-01-encoder.kicad_pcb', 'utf8'));
  assert.deepEqual(generated, board.placements.SW4.body.model);
  await page.hover(shaft);
  await page.mouse.wheel(0, -100);
  await digit(1);
  await click('[data-action=cw]');
  await digit(2);
  await page.focus(shaft);
  await page.keyboard.press('ArrowLeft');
  await digit(1);
  await click(shaft);
  await digit(0);
  await click('[data-action=ccw]');
  await digit(9);
  await click('[data-action=cw]');
  await digit(0);
  await page.hover(shaft);
  await page.mouse.down();
  const { x, y, width, height } = await page.locator(shaft).boundingBox();
  await page.mouse.move(x + width / 2 + 36, y + height / 2);
  await page.mouse.up();
  await digit(2);
  await shot('turned');
  await click('[data-action=click]');
  await digit(0);
  await page.waitForFunction(
    () =>
      document.querySelector('#level-16').textContent === 'HIGH' &&
      document.querySelector('#position-SW4').textContent !== 'Pressed',
  );
  calls.push(
    { name: 'read_simulator', input: {} },
    { name: 'interact_component', input: { ref: 'SW4', action: 'cw' } },
  );
  if (!(await page.isVisible('#aiComposer'))) await click('#askClaude');
  await page.fill('#aiInput', 'Turn SW4 clockwise.');
  await click('#aiSend:enabled');
  await page.locator('#aiStop').waitFor({ state: 'hidden' });
  assert.deepEqual(JSON.parse(results[0]).devices.SW4.actions, ['cw', 'ccw', 'click']);
  const last = JSON.parse(results.at(-1));
  console.log('Captured', last.edges);
  const phases = last.edges.filter((e) => [4, 15].includes(e.gpio));
  assert.deepEqual(
    phases.map((e) => [e.gpio, e.level]),
    [
      [4, 0],
      [15, 0],
      [4, 1],
      [15, 1],
    ],
  );
  for (let i = 1; i < phases.length; i++)
    assert.ok(phases[i].ms > phases[i - 1].ms, 'Encoder phases collapsed at the ESP32');
  await digit(1);
  await click('#aiClose');
  await click('#reset');
  await wait('#run.on');
  await digit(0);
  await click('#schTab');
  await wait('#schExport:enabled');
  const [file] = await Promise.all([page.waitForEvent('download'), click('#schExport')]);
  assert((await readFile(await file.path(), 'utf8')).includes('PEC11R'));
  await click('#pcbTab');
  await wait('#pcbFit:enabled');
  const pcb = page.frames().find((f) => f.url().endsWith('/kicad/index.html'));
  const saved = await pcb.evaluate(() => benchPCB.snapshot(false));
  assert.equal(saved.unrouted, 0);
  assert.equal(inferBoard(saved.source).devices.SW4.pins.A.gpio, 4);
  await click('#simTab');
  await wait('#run.on');
  await digit(0);
  await click('[data-action=cw]');
  await digit(1);
  assert.deepEqual(errors, []);
  console.log('PASS · turn, click, wrap, drag, Claude GPIO test, reset and KiCad round trip');
} catch (e) {
  console.log(
    'Status',
    await page.textContent('#run'),
    await page.textContent('#result'),
    await page.textContent('#deviceOutputs'),
    (await page.textContent('#logs')).slice(-220),
    (await page.textContent('#aiLog')).slice(-180),
  );
  await shot('encoder-error');
  throw e;
} finally {
  await browser.close();
}

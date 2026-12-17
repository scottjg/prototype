// A real native board edit in both modes. --live uses the local Claude adapter.
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { inferBoard, readCopper } from '../site/kicad.mjs';
import { sse } from './mock-stream.mjs';
const live = process.argv.includes('--live');
const browser = await (process.argv.includes('--webkit')
  ? webkit.launch()
  : chromium.launch({ channel: 'chrome' }));
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  page.setDefaultTimeout(25000);
  const errors = [];
  page.on('pageerror', (e) => {
    console.log(e.message);
    errors.push(e.message);
  });
  const click = (id) => page.click('#' + id),
    wait = (id) => page.waitForSelector('#' + id);
  const shot = async (name) => {
    if (process.env.CAPTURE)
      await page.screenshot({ path: process.env.CAPTURE + '/add-' + name + '.png' });
  };
  const replies = [],
    results = [];
  const read = { name: 'get_pcb_placement', input: {} };
  const add = (input) => ({ name: 'add_component', input });
  const done = { text: 'Review the proposed change.' };
  if (!live) {
    await page.exposeFunction('reply', (body) => {
      const last = JSON.parse(body).messages.at(-1).content;
      if (Array.isArray(last)) {
        const text = last[0].content[0].text;
        results.push(text);
        if (last[0].is_error) console.log(text);
      }
      return sse([replies.shift() || done]);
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
  }
  await page.goto(
    process.env.BENCH_URL ||
      (live ? 'http://127.0.0.1:6095/' : 'http://127.0.0.1:6094/claude-prototype/'),
  );
  await wait('run.on');
  await wait('build:enabled');
  if (!live) {
    await page.fill('#apiKey', 'sk-ant-test-credential-only');
    await click('keySubmit');
  } else assert.equal(await page.locator('html[data-hosted]').count(), 0);
  await click('pcbTab');
  await wait('pcbFit:enabled');
  const frame = page.frames().find((f) => f.url().includes('/kicad/index.html'));
  const snapshot = () => frame.evaluate(() => benchPCB.snapshot(false).source);
  const original = await snapshot();
  const ask = async (prompt) => {
    if (!(await page.isVisible('#aiComposer'))) await click('askClaude');
    await page.fill('#aiInput', prompt);
    await click('aiSend:enabled');
    await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: live ? 180000 : 60000 });
    const log = await page.innerText('#aiLog');
    if (live) console.log(log.slice(-800));
    return log;
  };
  if (!live) {
    replies.push(read, add({ mode: 'unwired', copy_from: 'R1' }), done);
    await ask('Place a second copy of R1 without wiring it.');
    assert.match(await page.innerText('#moveTitle'), /R8/);
    await click('moveDiscard');
    assert(original === (await snapshot()));
    const args = { mode: 'gpio_input', copy_from: 'SW1' };
    replies.push(
      read,
      add({ ...args, gpio: 5 }),
      add({ ...args, at_mm: [145.75, 98] }),
      add(args),
      done,
    );
  }
  const log = await ask(
    'Add a second user button to the PCB and wire it to another free GPIO. Leave firmware as is.',
  );
  assert(await page.isVisible('#moveApply'), log);
  assert(original === (await snapshot()));
  if (!live) {
    assert.match(results.at(-3), /GPIO unavailable/);
    assert.match(results.at(-2), /overlaps/);
  }
  await shot('proposal');
  await click('moveApply');
  await page.locator('#moveReview').waitFor({ state: 'hidden' });
  console.log((await page.innerText('#aiLog')).slice(-230));
  const [download] = await Promise.all([page.waitForEvent('download'), click('pcbExport')]);
  const source = await readFile(await download.path(), 'utf8');
  if (process.env.CAPTURE) await writeFile(process.env.CAPTURE + '/add-export.kicad_pcb', source);
  const board = inferBoard(source),
    { SW4, SW1 } = board.controls;
  assert.deepEqual(SW1, inferBoard(original).controls.SW1);
  assert(SW4 && SW4.gpio !== SW1.gpio);
  assert.equal(board.placements.SW4.template, 'SW1');
  assert(readCopper(source).tracks.filter((t) => t.net === SW4.net).length >= 2);
  assert.equal(await frame.evaluate(() => benchPCB.snapshot(false).unrouted), 0);
  await click('aiClose');
  await click('simTab');
  await wait('run.on');
  await wait('switch-SW4:enabled');
  await page.waitForTimeout(500);
  await shot('running');
  const pin = SW4.gpio;
  console.log('SW4', SW4);
  await page.locator('#switch-SW4').hover();
  await page.mouse.down();
  await wait('level-' + pin + ':has-text("LOW")');
  assert.equal(await page.innerText('#input'), 'HIGH');
  await page.mouse.up();
  await wait('level-' + pin + ':has-text("HIGH")');
  if (!live) {
    replies.push(
      { name: 'read_simulator', input: {} },
      { name: 'press_button', input: { ref: 'SW4' } },
      done,
    );
    await ask('Test SW4.');
    const test = JSON.parse(results.at(-1));
    assert(test.edges.some((e) => e.gpio === pin && !e.level));
    assert(
      !test.edges.some((e) => e.gpio === board.controls.D1.gpio && e.level),
      'Stock firmware should ignore SW4',
    );
    // Prove the new pin reaches real firmware. Discard this test-only build.
    replies.push(
      { name: 'get_firmware', input: {} },
      {
        name: 'build_firmware',
        input: {
          edits: [{ find: '#define BUTTON GPIO_NUM_5', replace: '#define BUTTON GPIO_NUM_' + pin }],
        },
      },
      { name: 'press_button', input: { ref: 'SW4' } },
      done,
    );
    await ask('Temporarily change the button definition to SW4 and test the LED.');
    assert(
      JSON.parse(results.at(-1)).edges.some((e) => e.gpio === board.controls.D1.gpio && e.level),
    );
    await click('fwDiscard');
    await wait('run.on');
    await click('aiClose');
  }
  await click('mechTab');
  await wait('barePanel');
  await page.waitForTimeout(450);
  await shot('mechanical');
  if (!live) {
    replies.push(read, { name: 'remove_pcb_part', input: { ref: 'SW4' } }, done);
    await ask('Remove the added SW4 button.');
    assert.match(await page.innerText('#moveTitle'), /Remove SW4/);
    await click('moveApply');
    await page.locator('#moveReview').waitFor({ state: 'hidden' });
    const restored = await snapshot();
    assert(!inferBoard(restored).controls.SW4);
    assert(!readCopper(restored).tracks.some((t) => t.net === SW4.net));
    assert.equal(await frame.evaluate(() => benchPCB.snapshot(false).unrouted), 0);
    console.log('PASS · remove board-only switch and dedicated tracks');
  }
  assert.deepEqual(errors, []);
  console.log('PASS · independent button, copper, export, simulator and mechanical');
} finally {
  await browser.close();
}

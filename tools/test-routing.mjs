// --live exercises the signed-in Claude Code adapter. Otherwise only the API
// response is a fixture. Both paths use QuickJS, KiCad WASM and native Undo.
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { readCopper } from '../site/kicad.mjs';
import { sse } from './mock-stream.mjs';
const live = process.argv.includes('--live');
const repair = live && process.argv.includes('--repair');
const dx = repair ? 4 : 3;
const label = repair ? 'repair' : live ? 'live' : 'review';
const useWebKit = process.argv.includes('--webkit');
const browser = await (useWebKit
  ? webkit.launch()
  : chromium.launch({ channel: 'chrome', headless: true }));
try {
  const page = await browser.newPage({
    viewport: { width: 1240, height: 875 },
    deviceScaleFactor: useWebKit ? 2 : 1,
  });
  page.setDefaultTimeout(25000);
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
  const read = { name: 'read_pcb_routing', input: { ref: 'D1' } };
  const script = (code) => ({ name: 'execute_pcb_script', input: { script: code } });
  const routeCode = `
    if (typeof fetch!=='undefined'||typeof document!=='undefined'||typeof localStorage!=='undefined') throw Error('host access');
    const a=pad('R1',2),b=pad('D1',2);
    reroute('/LED_A',[a,[a[0],b[1]+Math.abs(b[0]-a[0])],b]);
  `;
  const done = { text: 'Review the proposed edit.' };
  const steps = [
    read,
    script("reroute('/LED_A',[pad('R1',2),[123,123]])"),
    script("reroute('/GND',[pad('D1',1),pad('R1',2)])"),
    script("reroute('/LED_A',[pad('R1',2),pad('D1',2)])"),
    script("reroute('/LED_A',[pad('R1',2),[161.825,100.25],pad('D1',2)])"),
    script("moveBy('D1',3,0);" + routeCode),
    done,
  ];
  const results = [];
  if (!live) {
    // WebKit can send a service-worker-controlled request past page.route.
    // Supply test responses before fetch reaches the network in either engine.
    await page.exposeFunction('routingReply', (body) => {
      const last = JSON.parse(body).messages.at(-1).content;
      if (Array.isArray(last)) {
        const result = last[0].content[0].text;
        results.push(result);
        if (last[0].is_error) console.log(result.slice(0, 350));
      }
      return sse([steps.shift() || done]);
    });
    await page.addInitScript(() => {
      const request = window.fetch;
      window.fetch = async (url, options) => {
        if (url !== 'https://api.anthropic.com/v1/messages') return request(url, options);
        return new Response(await window.routingReply(options.body), {
          headers: { 'Content-Type': 'text/event-stream' },
        });
      };
    });
  }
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
  const snapshot = () => frame.evaluate(() => benchPCB.snapshot(false).source);
  const original = await led();
  if (repair) {
    const unrouted = await frame.evaluate((dx) => {
      const { source, geometry } = benchPCB.placement();
      const { id, pos: from } = geometry.find((f) => f.ref === 'D1');
      return benchPCB.translate({ id, ref: 'D1', source, from, to: [from[0] + dx, from[1]] });
    }, dx);
    assert.equal(unrouted, 1);
  }
  const source = await snapshot(),
    initial = await led();
  const ask = async (prompt) => {
    if (prompt) await page.fill('#aiInput', prompt);
    else {
      if (await page.isVisible('#walkthrough')) await click('guideToggle');
      await click('routeLed');
    }
    await click('aiSend:enabled');
    await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: live ? 180000 : 65000 });
    const log = await page.innerText('#aiLog');
    if (live || !(await page.isVisible('#moveApply'))) console.log(log.slice(-950));
    assert(await page.isVisible('#moveApply'));
  };
  const apply = async (distance = dx) => {
    await click('moveApply');
    await page.locator('#moveReview').waitFor({ state: 'hidden' });
    if (live) console.log((await page.innerText('#aiLog')).slice(-300));
    assert.deepEqual(await led(), { ...original, x: original.x + distance * 1e6 });
  };
  if (!(await page.isVisible('#aiComposer'))) await click('askClaude');
  await ask(
    repair
      ? 'I moved D1 in KiCad. Reroute its disconnected trace without moving the LED again. Check the result.'
      : null,
  );
  assert.equal((await snapshot()) === source, true, 'preview changed the editor');
  if (!live) {
    assert.match(results[1], /join pad centers/);
    assert.match(results[2], /editable two-pad/);
    assert.match(results[3], /45 degrees/);
    assert.match(results[4], /too close to D1.1/);
    assert.equal(JSON.parse(results[5]).unrouted, 0);
  }
  if (process.env.CAPTURE)
    await page.screenshot({ path: process.env.CAPTURE + '/routing-' + label + '.png' });
  if (live) console.log((await page.textContent('#routeScript')).slice(0, 1100));
  await apply();
  assert.equal((await status()).unrouted, 0);
  const [download] = await Promise.all([page.waitForEvent('download'), click('pcbExport')]);
  const exported = await readFile(await download.path(), 'utf8');
  if (live && process.env.CAPTURE)
    await writeFile(process.env.CAPTURE + '/route-' + label + '.kicad_pcb', exported);
  const before = readCopper(source).tracks,
    after = readCopper(exported).tracks;
  const signal = (t) => t.net === '/LED_A',
    other = (t) => !signal(t);
  const ordered = (tracks) => tracks.sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(ordered(before.filter(other)), ordered(after.filter(other)));
  const fresh = after.filter(signal);
  assert(
    fresh.every((t) => t.width === 0.2 && t.layer === 'F.Cu' && !before.some((b) => b.id === t.id)),
  );
  const vertices = fresh.flatMap((t) => [t.start, t.end]);
  for (const [x, y] of [
    [161.825, 106.2],
    [159.73 + dx, 100.25],
  ])
    assert(vertices.some((p) => p[0] === x && p[1] === y));
  await click('aiClose');
  await page.waitForTimeout(250);
  const zones = (pcb) => pcb.slice(pcb.indexOf('\n\t(zone\n'));
  assert(zones(source) !== zones(exported), 'KiCad should refill planes for the moved holes');
  const undo = async () => {
    await page.mouse.click(269, 94);
    await page.waitForTimeout(350);
  };
  await undo();
  assert.equal((await led()).x, original.x + dx * 1e6);
  assert(zones(source) === zones(await snapshot()), 'undo zone refill');
  await undo();
  assert.deepEqual(await led(), initial);
  assert.deepEqual(ordered(readCopper(await snapshot()).tracks), ordered(before));
  console.log(
    'PASS · exported copper, unrelated traces untouched, native Undo for refill and compound move + reroute',
  );
  if (!live) {
    // Safari regression: an offscreen KiCad copy could read the moved board
    // but timed out on the queued repair from R1.2 to (166.98, 100.25).
    const distance = 7.25;
    const component = { name: 'get_component', input: { ref: 'D1' } };
    steps.push(
      { name: 'list_components', input: {} },
      component,
      { name: 'get_board_geometry', input: {} },
      { name: 'get_pcb_placement', input: {} },
      { name: 'move_component', input: { ref: 'D1', dx_mm: distance, dy_mm: 0 } },
      done,
      component,
      read,
      script(routeCode),
      done,
    );
    await page.evaluate(() => {
      window.tabChanges = 0;
      new MutationObserver(() => window.tabChanges++).observe(
        document.getElementById('mechanical'),
        { attributeFilter: ['hidden'] },
      );
    });
    await click('askClaude');
    await ask('Move the diode to the edge of the board.');
    assert.equal(
      await page.evaluate(() => window.tabChanges),
      0,
      'reading components switched to Mechanical',
    );
    const first = JSON.parse(results.at(-4));
    assert.equal(first.placement.x, 62.27);
    assert.equal(first.bounds.length, 2);
    assert.deepEqual(JSON.parse(results.at(-3)).size, [72, 40]);
    // Capture only D1 and its surroundings. Never move the pointer over
    // the editor to force a repaint after applying the proposal in chat.
    const capture = () =>
      page.screenshot({ clip: { x: 498, y: 459, width: 124, height: 60 }, scale: 'css' });
    const camera = () => frame.evaluate(() => JSON.parse(Module.kicadCollabGetViewport()));
    await page.waitForTimeout(400);
    const previous = await capture(),
      viewport = await camera();
    await apply(distance);
    assert.equal((await status()).unrouted, 1);
    await page.waitForTimeout(400);
    assert(!previous.equals(await capture()), 'LED did not repaint until pointer entry');
    assert.deepEqual(await camera(), viewport);
    const moved = await snapshot();
    await ask('reroute');
    assert.equal(await page.evaluate(() => window.tabChanges), 0);
    assert.equal(
      JSON.parse(results.at(-3)).placement.x,
      69.52,
      'component lookup ignored unsaved placement',
    );
    assert.equal((await snapshot()) === moved, true, 'repair preview changed the editor');
    assert.deepEqual(JSON.parse(results.at(-1)).points, [
      [161.825, 106.2],
      [161.825, 105.405],
      [166.98, 100.25],
    ]);
    await apply(distance);
    assert.equal((await status()).unrouted, 0);
    console.log('PASS · repair after separate placement');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

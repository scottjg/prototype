import { chromium, webkit } from 'playwright';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { parse, readCopper, inferBoard } from '../site/kicad.mjs';
import { sampleGPIO } from './peripheral-sample.mjs';
import { sse } from './mock-stream.mjs';
const live = process.argv.includes('--live');
const browser = await (process.argv.includes('--webkit')
  ? webkit.launch()
  : chromium.launch({ channel: 'chrome' }));
async function test() {
  const page = await browser.newPage({ viewport: { width: 1480, height: 960 } });
  page.setDefaultTimeout(30000);
  const replies = [],
    results = [];
  page.on('pageerror', (e) => console.log('PAGE', e.message.slice(0, 180)));
  if (!live) {
    await page.exposeFunction('reply', (body) => {
      const last = JSON.parse(body).messages.at(-1).content;
      if (Array.isArray(last)) {
        results.push(last[0].content[0].text);
        if (last[0].is_error) console.log('ERROR', results.at(-1));
      }
      return sse([replies.shift() || { text: 'Ready for review.' }]);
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
  const click = (id) => page.click('#' + id),
    wait = (id) => page.waitForSelector('#' + id);
  const shot = async (name) => {
    if (process.env.CAPTURE)
      await page.screenshot({ path: process.env.CAPTURE + '/' + name + '.png' });
  };
  const ask = async (prompt, script) => {
    replies.push(
      { name: 'get_schematic', input: {} },
      { name: 'execute_schematic_script', input: { script } },
      { text: 'Review the schematic.' },
    );
    if (!(await page.isVisible('#aiComposer'))) await click('askClaude');
    await page.fill('#aiInput', prompt);
    await click('aiSend:enabled');
    await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: live ? 180000 : 60000 });
    console.log((await page.innerText('#aiLog')).slice(-560));
    await shot(script.startsWith('remove') ? 'removal' : 'proposal');
    assert(await page.isVisible('#moveApply'));
    console.log(await page.textContent('#routeScript'));
    await click('moveApply');
    await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: 60000 });
    console.log((await page.innerText('#aiLog')).slice(-250));
    await shot(script.startsWith('remove') ? 'removed' : 'preview');
    assert(await page.isVisible('#pcbBanner'));
    console.log(await page.textContent('#moveCoords'));
  };
  const load = async () =>
    page
      .frames()
      .find((f) => f.url().endsWith('/kicad/index.html'))
      .evaluate(() => benchPCB.snapshot(false));
  await page.goto(
    (process.env.BENCH_URL ||
      (live ? 'http://127.0.0.1:6095/' : 'http://127.0.0.1:6094/claude-prototype/')) +
      '?demo=display',
  );
  await wait('run.on');
  if (!live) {
    await page.fill('#apiKey', 'sk-ant-test-credential-only');
    await click('keySubmit');
  }
  await click('pcbTab');
  await wait('pcbExport:enabled');
  const before = await load();
  if (process.env.REMOVE) {
    const ref = process.env.REMOVE;
    await ask('Remove ' + ref + ' from the board and schematic.', 'removePart("' + ref + '")');
    await click('moveApply');
    await wait('pcbFit:enabled');
    const after = await load();
    assert(!after.source.includes('"Reference" "' + ref + '"'));
    console.log('removed', ref, after.unrouted);
    return;
  }
  await ask(
    'can you redesign this board to have 3 leds, two buttons, and the 7 segment display in a more sensible layout?',
    `
    led("D3");led("D4");button("SW4");
    resistor("R16","330");resistor("R17","330");
    connect("GND","D3.1","D4.1","SW4.2");
    connect("RED1",board.available[0].port,"R16.1");connect("RED1_A","R16.2","D3.2");
    connect("RED2",board.available[1].port,"R17.1");connect("RED2_A","R17.2","D4.2");
    connect("PRESS2",board.available[2].port,"SW4.1");`,
  );
  if (process.env.CAPTURE) {
    const candidate = page
      .frames()
      .filter((f) => f.url().endsWith('/kicad/index.html'))
      .at(-1);
    await writeFile(
      process.env.CAPTURE + '/placement.json',
      JSON.stringify(await candidate.evaluate(() => benchPCB.placement())),
    );
  }
  await click('moveApply');
  await wait('pcbFit:enabled');
  const result = await load(),
    data = inferBoard(result.source);
  console.log(
    'controls',
    Object.keys(data.controls),
    'devices',
    Object.keys(data.devices),
    'unrouted',
    result.unrouted,
  );
  assert(data.controls.SW4 && data.devices.D3 && data.devices.D4 && data.devices.DS1);
  assert.equal(result.unrouted, 0);
  const footprints = parse(result.source).filter((f) => f[0] === 'footprint');
  function packageData(ref) {
    const fp = footprints.find((f) =>
      f.some((p) => p[0] === 'property' && p[1] === 'Reference' && p[2] === ref),
    );
    const pads = fp
      .filter((p) => p[0] === 'pad')
      .map((p) => p.filter((v) => !['uuid', 'net'].includes(v[0])));
    const model = fp.find((p) => p[0] === 'model');
    assert(model);
    return { pads, model, value: fp.find((p) => p[0] === 'property' && p[1] === 'Value')[2] };
  }
  for (const [ref, template] of [
    ['D3', 'D1'],
    ['D4', 'D1'],
    ['SW4', 'SW1'],
  ]) {
    assert.deepEqual(packageData(ref), packageData(template));
    assert.equal(data.placements[ref].template, template);
    assert.equal(data.placements[ref].footprint, data.placements[template].footprint);
    assert.equal(data.placements[ref].angle, data.placements[template].angle);
  }
  const out = data.devices.D3.pins['2'].gpio;
  assert.deepEqual(sampleGPIO(data.devices, 1n << BigInt(out)).D3.lit, ['LED']);
  assert.deepEqual(sampleGPIO(data.devices, 1n << BigInt(out)).D4.lit, []);
  assert.equal(new Set([out, data.devices.D4.pins['2'].gpio, data.controls.SW4.gpio]).size, 3);
  if (process.env.CAPTURE) {
    await writeFile(process.env.CAPTURE + '/Bench-01.kicad_pcb', result.source);
    await writeFile(
      process.env.CAPTURE + '/Bench-01.kicad_sch',
      await page
        .frames()
        .find((f) => f.url().includes('?schematic'))
        .evaluate(() => benchSheet.snapshot().source),
    );
  }
  await click('aiClose');
  await click('simTab');
  await wait('deviceOutputs');
  await wait('run.on');
  await wait('switch-SW4:enabled');
  assert.equal(await page.locator('.boardSwitch').count(), 2);
  assert.equal(await page.locator('.boardLamp').count(), 3);
  for (const ref of ['D1', 'D3', 'D4', 'SW1', 'SW4']) {
    const { gpio } = data.controls[ref];
    assert.equal(
      await page
        .locator('canvas.controlTrace[aria-label^="' + ref + ' · GPIO ' + gpio + ',"]')
        .count(),
      1,
    );
  }
  await shot('simulator');
  if (live) return;
  // An unsupported part must fail before approval. Then delete both new and
  // existing branches, checking shared rails, unused pins and unrelated copper.
  replies.push(
    { name: 'get_schematic', input: {} },
    { name: 'execute_schematic_script', input: { script: 'removePart("U1")' } },
  );
  await ask(
    'Remove the added LED and button and the display.',
    'removePart("D3");removePart("SW4");removePart("DS1");',
  );
  assert(results.some((x) => x.includes('Unsupported or shared part U1')));
  const stillLive = await load();
  assert.equal(stillLive.source, result.source);
  await click('moveDiscard');
  assert.equal((await load()).source, result.source);
  replies.push({ name: 'update_pcb_from_schematic', input: {} }, { text: 'Review the transfer.' });
  await page.fill('#aiInput', 'Apply the pending removals.');
  await click('aiSend:enabled');
  await wait('pcbBanner');
  await click('moveApply');
  await wait('pcbFit:enabled');
  const final = await load(),
    after = inferBoard(final.source);
  assert.equal(final.unrouted, 0);
  assert.deepEqual(Object.keys(after.devices).sort(), ['D1', 'D4']);
  assert(!after.controls.SW4 && !after.placements.R16 && !after.placements.R8);
  assert.deepEqual(after.devices.D4, data.devices.D4);
  const original = readCopper(before.source),
    retained = readCopper(final.source);
  for (const t of original.tracks.filter((t) => !/^\/(IO_|SEG_)/.test(t.net)))
    assert(retained.tracks.some((s) => s.id === t.id));
  assert(!retained.tracks.some((t) => /^\/(IO_|SEG_|RED1|PRESS2)/.test(t.net)));
  assert(!retained.vias.some((t) => /^\/(IO_|SEG_|RED1|PRESS2)/.test(t.net)));
  await click('schTab');
  const nets = await page
    .frames()
    .find((f) => f.url().includes('?schematic'))
    .evaluate(() => benchSheet.snapshot().nets);
  for (const pin of [9, 10, 11, 12, 13, 14, 21, 47, 48, 39])
    assert(
      nets.some((n) => n.pins.length === 1 && n.pins[0].name === 'IO' + pin && n.pins[0].noConnect),
    );
  console.log(
    'PASS · second schematic edit, LED and button wiring, removal preview, discard, reapply and copper preservation',
  );
}
try {
  await test();
} finally {
  await browser.close();
}

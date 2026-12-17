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
      await page.screenshot({ path: process.env.CAPTURE + '/pdf-' + name + '.png' });
  };
  const replies = [],
    results = [];
  const read = { name: 'get_pcb_placement', input: {} };
  const spec = JSON.parse(await readFile('tools/fixtures/switch-footprint.json'));
  const file = 'tools/fixtures/BT-42.pdf',
    bytes = await readFile(file);
  let seen = false;
  const done = { text: 'Review the proposed change.' };
  if (!live) {
    await page.exposeFunction('reply', (body) => {
      const last = JSON.parse(body).messages.at(-1).content;
      if (seen && typeof last === 'string') assert(!body.includes('application/pdf'));
      if (last[0]?.type === 'document') {
        assert.equal(last[0].source.media_type, 'application/pdf');
        assert(bytes.equals(Buffer.from(last[0].source.data, 'base64')));
        assert.deepEqual(
          last.map((block) => block.type),
          ['document', 'document', 'text'],
        );
        assert.deepEqual(
          last.slice(0, 2).map((block) => block.title),
          ['BT-42.pdf', 'notes.pdf'],
        );
        assert(bytes.equals(Buffer.from(last[1].source.data, 'base64')));
        seen = true;
      } else if (Array.isArray(last)) {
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
  if (!(await page.isVisible('#aiComposer'))) await click('askClaude');
  if (!live) {
    await page.setInputFiles('#pdfFile', {
      name: 'bad.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('bad'),
    });
    await wait('pdfError');
    await page.setInputFiles('#pdfFile', file);
    await page.click('#pdfList button');
    assert(!(await page.isVisible('#pdfChip')));
    await page.evaluate(() => {
      const transfer = new DataTransfer();
      for (const name of ['module.pdf', 'controller.pdf'])
        transfer.items.add(new File(['%PDF-' + name], name, { type: 'application/pdf' }));
      document
        .querySelector('#aiInput')
        .dispatchEvent(
          new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }),
        );
    });
    assert.deepEqual(await page.locator('#pdfList span').allTextContents(), [
      'module.pdf',
      'controller.pdf',
    ]);
    await page.setInputFiles('#pdfFile', file);
    await page.getByRole('button', { name: 'Remove module.pdf' }).click();
    assert.deepEqual(await page.locator('#pdfList span').allTextContents(), [
      'controller.pdf',
      'BT-42.pdf',
    ]);
    await page.getByRole('button', { name: 'Remove controller.pdf' }).click();
    replies.push(
      { name: 'create_footprint', input: spec },
      read,
      { name: 'place_footprint', input: { name: spec.name, mode: 'gpio_input' } },
      done,
    );
  }
  if (live) await page.setInputFiles('#pdfFile', file);
  else
    await page.setInputFiles('#pdfFile', {
      name: 'notes.pdf',
      mimeType: 'application/pdf',
      buffer: bytes,
    });
  await wait('pdfChip');
  const log = await ask(
    'Use the attached drawing to create a KiCad footprint for this switch, then add it to the board as a second user button wired to a free GPIO and ground. Leave the firmware unchanged.',
  );
  if (!live) assert(seen);
  assert(await page.isVisible('#moveApply'), log);
  assert(!(await page.isVisible('#pdfChip')));
  assert(original === (await snapshot()));
  await click('inspectFootprint');
  await wait('fpDrawing');
  await shot('review');
  const [lib] = await Promise.all([page.waitForEvent('download'), click('fpSave')]);
  const library = await readFile(await lib.path(), 'utf8');
  if (process.env.CAPTURE) await writeFile(process.env.CAPTURE + '/switch.kicad_mod', library);
  assert.equal(library.match(/\(drill 0\.85\)/g)?.length, 2);
  assert.match(library, /\(at 0 -1\.5\)/);
  assert.match(library, /\(at 0 1\.5\)/);
  await page.click('#footprintDialog form button');
  await shot('proposal');
  await click('moveApply');
  await page.locator('#moveReview').waitFor({ state: 'hidden' });
  console.log((await page.innerText('#aiLog')).slice(-230));
  const [download] = await Promise.all([page.waitForEvent('download'), click('pcbExport')]);
  const source = await readFile(await download.path(), 'utf8');
  if (process.env.CAPTURE) await writeFile(process.env.CAPTURE + '/pdf-export.kicad_pcb', source);
  const board = inferBoard(source),
    { SW4, SW1 } = board.controls;
  assert.deepEqual(SW1, inferBoard(original).controls.SW1);
  assert(SW4 && SW4.gpio !== SW1.gpio);
  assert.deepEqual(board.placements.SW4.body, { w: 5, d: 4.2, height: 3.8, button: true });
  assert(readCopper(source).tracks.filter((t) => t.net === SW4.net).length >= 1);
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
    const part = {
      name: 'TP_demo',
      prefix: 'TP',
      page: 1,
      evidence: 'SMD test',
      body_mm: [2, 1, 0],
      courtyard_mm: [-1.2, -0.7, 1.2, 0.7],
      pads: [
        { number: '1', shape: 'roundrect', at_mm: [-0.5, 0], size_mm: [0.8, 0.8] },
        { number: '', shape: 'circle', at_mm: [0.5, 0], size_mm: [0.5, 0.5], drill_mm: 0.5 },
      ],
    };
    const place = {
      name: 'place_footprint',
      input: {
        name: part.name,
        mode: 'connect',
        connections: [{ pad: '1', ref: 'R1', target_pad: '1' }],
      },
    };
    replies.push(
      { name: 'create_footprint', input: { ...part, pads: [part.pads[0], part.pads[0]] } },
      { name: 'create_footprint', input: part },
      done,
      read,
      place,
      done,
    );
    await click('pcbTab');
    await wait('pcbFit:enabled');
    assert.match(await ask('Generate an SMD test point footprint.'), /overlap/);
    assert(!(await page.isVisible('#moveApply')));
    assert(!inferBoard(await snapshot()).placements.TP1);
    const log = await ask('Place that part and connect it to R1 pad 1.');
    assert.equal(JSON.parse(results.at(-2)).generatedFootprint.name, part.name);
    assert(await page.isVisible('#moveApply'), log);
    assert.match(await page.innerText('#moveCoords'), /R1\.1/);
    await click('moveApply');
    await page.locator('#moveReview').waitFor({ state: 'hidden' });
    const updated = await snapshot();
    assert(inferBoard(updated).placements.TP1.body);
    assert(readCopper(updated).tracks.length > readCopper(source).tracks.length);
    assert.equal(await frame.evaluate(() => benchPCB.snapshot(false).unrouted), 0);
    await click('aiClose');
    await click('simTab');
    await wait('run.on');
  }
  await click('mechTab');
  await wait('barePanel');
  await page.waitForTimeout(450);
  await shot('mechanical');
  assert.deepEqual(errors, []);
  console.log(
    'PASS · datasheet, library part, routed GPIO, simulator and mechanical' +
      (live ? '' : ' plus follow-up SMD placement'),
  );
} finally {
  await browser.close();
}

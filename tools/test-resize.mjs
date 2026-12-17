// Simulated tool responses, real KiCad transfer, WASM zone refill and 3D views.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { writeFile, readFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { preview } from './preview-pages.mjs';
import { sse } from './mock-stream.mjs';
import { inferBoard, parse, readCopper } from '../site/kicad.mjs';
import { readPlacement } from '../site/pcb-placement.mjs';
import { planResize, freeSpace } from '../site/pcb-resize.mjs';

const source = await readFile('site/model/Bench-01.kicad_pcb', 'utf8');
const geometry = JSON.parse(gunzipSync(await readFile('site/model/Bench-01.layout.gz'))).records;
const initial = readPlacement({ placement: () => ({ source, geometry, outlineClosed: true }) });
assert(freeSpace(initial).estimated_free_square_mm < 27);
assert.throws(() => planResize(initial, { right_mm: -16 }), /cut into/);
assert.throws(() => planResize(initial, { left_mm: Infinity }), /finite/);
assert.throws(() => planResize(initial, { right_mm: 450 }), /dimensions/);
assert.throws(() => planResize(initial, {}), /Specify/);
assert.throws(() => planResize(initial, { fit_draft: true }), /generated footprint/);
assert.deepEqual(planResize(initial, { left_mm: 8, bottom_mm: 5 }).after, [92, 80, 172, 125]);
const { url, server } = await preview();
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1450, height: 950 } });
// A removed KiCad preview used to keep its suspended Wasm stack alive.
// Count all renderer threads. Main-thread timings miss concurrent GC, and
// forcing collection here would mask the bug. 100% is one logical CPU.
async function checkIdleCPU(stage) {
  const session = await browser.newBrowserCDPSession();
  async function sample() {
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    return {
      time: performance.now(),
      cpu: new Map(processInfo.filter((p) => p.type === 'renderer').map((p) => [p.id, p.cpuTime])),
    };
  }
  try {
    await page.waitForTimeout(800);
    const before = await sample();
    await page.waitForTimeout(2000);
    const after = await sample();
    let seconds = 0;
    for (const [id, time] of after.cpu) seconds += time - (before.cpu.get(id) ?? time);
    const percent = (100000 * seconds) / (after.time - before.time);
    console.log(stage + ' · idle renderer CPU ' + percent.toFixed(1) + '%');
    // Leave ample margin for compilation and slower machines. The leak
    // consistently consumed 500–650% during review and after boot.
    assert(percent < 180, 'Sustained multi-core CPU use while idle at ' + stage);
  } finally {
    await session.detach();
  }
}
const errors = [],
  responses = [],
  calls = [];
const shot = async (name) => {
  if (process.env.CAPTURE)
    await page.screenshot({ path: process.env.CAPTURE + '/' + name + '.png' });
};
const click = (id) => page.click('#' + id),
  wait = (id) => page.waitForSelector('#' + id);
try {
  page.setDefaultTimeout(18000);
  page.on('pageerror', (e) => {
    console.log(e.message);
    errors.push(e.message);
  });
  const attachments = [];
  await page.route('https://api.anthropic.com/**', async (route) => {
    const last = route.request().postDataJSON().messages.at(-1).content;
    if (last[0]?.type === 'document')
      attachments.push(last.filter((b) => b.type === 'document').map((b) => b.title));
    if (last[0]?.type === 'tool_result') {
      const response = last[0].content[0].text;
      if (last[0].content[1]?.type === 'image') {
        assert(last[0].content[1].source.data.length > 5000);
        if (process.env.CAPTURE)
          await writeFile(
            process.env.CAPTURE + '/copper.png',
            Buffer.from(last[0].content[1].source.data, 'base64'),
          );
      }
      if (last[0].content[1]?.text === 'DS1 framebuffer') {
        const image = last[0].content[2].source;
        assert.equal(image.media_type, 'image/png');
        if (process.env.CAPTURE)
          await writeFile(process.env.CAPTURE + '/frame.png', Buffer.from(image.data, 'base64'));
      }
      if (last[0].is_error && response.includes('via at') && response.includes('too close to DS1'))
        responses.push('collision');
      else if (last[0].is_error) {
        console.log(response);
        calls.length = 0;
      } else responses.push(JSON.parse(response));
    }
    await route.fulfill({
      contentType: 'text/event-stream',
      body: sse([calls.shift() || { text: 'Review the edit.' }]),
    });
  });
  await page.goto(url);
  await wait('run.on');
  await wait('build:enabled');
  await page.fill('#apiKey', 'sk-ant-test-credential-only');
  await click('keySubmit');
  await wait('assistant');
  const read = { name: 'get_pcb_placement', input: {} };
  async function ask(...actions) {
    calls.push(...actions);
    await page.fill(
      '#aiInput',
      oled
        ? 'Fit and route the OLED, draw a cow in firmware and adapt the case.'
        : 'Make room for the display.',
    );
    await click('aiSend:enabled');
    await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: 50000 });
    assert(await page.isVisible('#moveApply'), (await page.innerText('#aiLog')).slice(-420));
    return responses.at(-1);
  }
  async function apply() {
    await click('moveApply');
    await page.locator('#moveReview').waitFor({ state: 'hidden' });
    console.log((await page.innerText('#aiLog')).slice(-190));
  }
  const frame = () => page.frames().find((f) => f.url().endsWith('/kicad/index.html'));
  const snapshot = () => frame().evaluate(() => benchPCB.snapshot(false));
  // Conservative 28 x 28 mm test envelope with a seven-pin 2.54 mm header.
  const oled = process.argv.includes('--oled');
  const width = oled ? 108 : 109;
  const spec = {
    name: 'OLED_096_test',
    prefix: 'DS',
    page: 7,
    evidence: 'Fit-test envelope only.',
    body_mm: [28, 28, 5],
    courtyard_mm: [-14.5, -14.5, 14.5, 14.5],
    pads: Array.from({ length: 7 }, (_, i) => ({
      number: String(i + 1),
      at_mm: [-12, (3 - i) * 2.54],
      shape: 'circle',
      size_mm: [1.7, 1.7],
      drill_mm: 1,
    })),
  };
  const setup = [{ name: 'create_footprint', input: spec }];
  if (oled) {
    Object.assign(spec, {
      name: 'ER_OLEDM096_1_I2C',
      page: 6,
      evidence: 'Replay envelope from the chat, assumed header offset. Not a production footprint.',
      body_mm: [27, 27.8, 5],
      courtyard_mm: [-13.8, -14.2, 13.8, 14.2],
      pads: [
        ...Array.from({ length: 4 }, (_, i) => ({
          number: String(i + 1),
          at_mm: [(i - 1.5) * 2.54, -11.9],
          shape: 'circle',
          size_mm: [1.7, 1.7],
          drill_mm: 1,
        })),
        ...[-1, 1].flatMap((x) =>
          [-1, 1].map((y) => ({
            number: '',
            at_mm: [x * 11.65, y * 11.9],
            shape: 'circle',
            size_mm: [2.2, 2.2],
            drill_mm: 2.2,
          })),
        ),
      ],
    });
    setup.push(
      {
        name: 'create_component_model',
        input: {
          name: spec.name,
          script:
            'box("pcb",[0,0,.8],[27,27.8,1.6],"#243447");box("SCREEN",[0,0,2.2],[22,11,1.2],"#161617","#42bbff");',
        },
      },
      {
        name: 'create_component_program',
        input: {
          name: spec.name,
          ...JSON.parse(await readFile('tools/fixtures/ssd1306.json', 'utf8')),
        },
      },
    );
  }
  await ask(...setup, read, { name: 'resize_board', input: { fit_draft: true } });
  const before = await snapshot();
  assert.deepEqual(inferBoard(before.source).size, [72, 40]);
  await shot('resize');
  await click('moveDiscard');
  assert.equal((await snapshot()).source, before.source);
  const staged = process.argv.includes('--staged');
  const script = oled
    ? `
    addPart('DS1',{1:'GND',2:'VCC',3:'SCL',4:'SDA'});
    resistor('R8','4.7k');resistor('R9','4.7k');
    connect('GND','DS1.1');connect('+3V3','DS1.2','R8.1','R9.1');
    connect('OLED_SCL','DS1.3','R8.2',board.available.find(p=>p.gpio===41).port);
    connect('OLED_SDA','DS1.4','R9.2',board.available.find(p=>p.gpio===42).port);
  `
    : "const names=['GND','VCC','CLK','DIN','RES','DC','CS'];" +
      "addPart('DS1',Object.fromEntries(names.map((n,i)=>[String(i+1),n])));" +
      "connect('GND','DS1.1');connect('+3V3','DS1.2');" +
      "names.slice(2).forEach((name,i)=>connect('OLED_'+name,'DS1.'+(i+3),board.available[i].port));";
  const chain = oled && !staged;
  const schematic = [
    { name: 'get_schematic', input: {} },
    {
      name: 'execute_schematic_script',
      input: {
        script,
        pcb: staged ? 'sync' : 'route',
        ...(chain ? { next_step: 'Finish routing and test the OLED firmware' } : {}),
      },
    },
  ];
  if (!staged) {
    if (chain)
      await page.setInputFiles(
        '#pdfFile',
        ['module.pdf', 'controller.pdf'].map((name) => ({
          name,
          mimeType: 'application/pdf',
          buffer: Buffer.from('%PDF-1.4\n' + name + '\n%%EOF'),
        })),
      );
    const plan = await ask(...(chain ? setup : []), read, {
      name: 'resize_board',
      input: {
        fit_draft: true,
        ...(chain ? { next_step: 'Add the display to the schematic' } : {}),
      },
    });
    if (chain) calls.push(...schematic);
    assert.deepEqual(plan.after_mm, [width, 40]);
    assert.deepEqual(plan.moved.sort(), ['H2', 'H3']);
    await apply();
    const saved = await snapshot(),
      b = inferBoard(saved.source);
    assert(saved.outlineClosed);
    assert.deepEqual(b.size, [width, 40]);
    assert.equal(b.placements.H2.x, width - 3.5);
    assert.deepEqual(b.controls, inferBoard(before.source).controls);
    assert.deepEqual(readCopper(saved.source).tracks, readCopper(before.source).tracks);
    assert.equal(saved.unrouted, 0);
    const planes = parse(saved.source).filter((n) => n[0] === 'zone');
    assert.equal(planes.length, 2);
    for (const plane of planes) {
      const points = plane
        .filter((p) => p[0] === 'filled_polygon')
        .flatMap((p) => p.find((n) => n[0] === 'pts').slice(1));
      assert(
        points.some((p) => +p[1] > width + 99),
        'Expected refilled copper on the extension',
      );
    }
    if (process.env.CAPTURE)
      await writeFile(process.env.CAPTURE + '/resized.kicad_pcb', saved.source);
    await shot('wide');
  }
  if (chain) {
    await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: 50000 });
    await wait('moveNext:has-text("Finish routing")');
  } else await ask(...schematic);
  await click('moveApply');
  await wait('moveApply:enabled');
  assert(await page.isVisible('#pcbBanner'), (await page.innerText('#aiLog')).slice(-500));
  if (oled) await checkIdleCPU('PCB update preview');
  console.log(await page.textContent('#moveCoords'));
  const prompts = await page.locator('#aiLog .human').count();
  let explicit;
  const routes = [];
  if (oled) {
    if (chain) await wait('moveNext:has-text("Finish routing")');
    const routing = { name: 'read_pcb_routing', input: { ref: 'DS1' } };
    const nets = ['/OLED_SCL', '/OLED_SDA'];
    const script = `
      for(const [net,r,mcu,header] of [['/OLED_SCL','R8',34,3],['/OLED_SDA','R9',35,4]]){
        toPlane('/+3V3',pad(r,1));
        link(net,pad('U1',mcu),pad(r,2));
        link(net,pad(r,2),pad('DS1',header));
      }`;
    // Rehearse helper and explicit routes against the same live board.
    explicit = `
      const clk='/OLED_SCL', data='/OLED_SDA', rail='/+3V3';
      const start=pad('U1',34), r=pad('R8',2), end=pad('DS1',3);
      const tap=[r[0],start[1]];
      trace(clk,'F.Cu',[start,tap,[end[0],tap[1]],end]);
      trace(clk,'F.Cu',[r,tap]);
      const p=pad('R9',2),d=pad('DS1',4);
      link(data,pad('U1',35),p);
      const v=via(data,[p[0]+1.5,p[1]]);
      trace(data,'F.Cu',[p,v]);
      trace(data,'B.Cu',[v,[v[0],d[1]-1.8],[d[0],d[1]-1.8],d]);
      const power=pad('R8',1);
      trace(rail,'F.Cu',[power,via(rail,[power[0]-1,power[1]])]);
      toPlane(rail,pad('R9',1));`;
    routes.push(
      routing,
      { name: 'render_pcb', input: { nets } },
      { name: 'check_pcb_routing', input: { script: explicit.replace('p[0]+1.5', 'p[0]+3') } },
      { name: 'check_pcb_routing', input: { script, nets } },
      {
        name: 'execute_pcb_script',
        input: { script: explicit, next_step: 'Draw a cow on the OLED' },
      },
    );
  }
  if (chain) calls.push(...routes);
  await apply();
  if (staged) {
    const position = async () => inferBoard((await snapshot()).source).placements.DS1.x;
    const old = await position();
    assert(old > 72);
    const plan = await ask(read, { name: 'resize_board', input: { right_mm: 37 } });
    assert(plan.moved.includes('DS1'));
    await apply();
    assert.equal(await position(), old + 37);
    await ask(read, { name: 'layout_schematic_parts', input: { route: true } });
    await apply();
  }
  if (oled) {
    const base = await snapshot();
    assert.equal(base.unrouted, 6);
    if (staged) await ask(...routes);
    await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: 55000 });
    assert(await page.isVisible('#moveApply'), (await page.innerText('#aiLog')).slice(-500));
    const checked = responses.at(-1);
    assert.equal(responses.at(-3), 'collision');
    assert.equal(responses.at(-2).unrouted, 0);
    assert.equal(checked.vias, 3);
    console.log(JSON.stringify(checked).slice(0, 600));
    assert.equal(checked.unrouted, 0);
    assert(checked.vias >= 2);
    assert(checked.connectivity.every((n) => n.groups.length === 1));
    assert.equal((await snapshot()).source, base.source);
    await shot('branches');
    if (process.env.CAPTURE) await writeFile(process.env.CAPTURE + '/route.js', explicit);
    const cow = await readFile('tools/fixtures/oled-cow.c', 'utf8');
    const edits = [
      { find: 'void app_main(void)', replace: cow + '\nvoid app_main(void)' },
      { find: 'int last_mode', replace: 'cow(); int last_mode' },
    ];
    calls.push(
      { name: 'read_simulator', input: {} },
      { name: 'get_firmware', input: {} },
      {
        name: 'build_firmware',
        input: chain ? { edits, next_step: 'Fit the enclosure around the new OLED.' } : { edits },
      },
    );
    await wait('moveNext:has-text("Draw a cow")');
    const bootLog = await page.locator('#logs').evaluateHandle((el) => el.firstElementChild);
    await apply();
    await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: 55000 });
    assert(await page.isVisible('#fwApply'), (await page.innerText('#aiLog')).slice(-550));
    if (chain) {
      assert.equal(await page.locator('#aiLog .human').count(), prompts);
      assert.deepEqual(attachments, Array(4).fill(['module.pdf', 'controller.pdf']));
    }
    const initial = responses.find((r) => r.running && r.devices?.DS1);
    assert.equal(initial.devices.DS1.pins[3].gpio, 41);
    assert.equal(initial.devices.DS1.pins[4].gpio, 42);
    assert(
      !(await bootLog.evaluate((el) => el.isConnected)),
      'New GPIO bindings should restart the MCU',
    );
    if (chain)
      console.log(
        'PASS · resize → schematic → PCB → routing → firmware with approvals only and two PDFs',
      );
  }
  const routed = await snapshot(),
    placed = inferBoard(routed.source);
  async function saveDesign() {
    await writeFile(process.env.CAPTURE + '/oled.kicad_pcb', routed.source);
    await click('schTab');
    await wait('schExport:enabled');
    const [download] = await Promise.all([page.waitForEvent('download'), click('schExport')]);
    await download.saveAs(process.env.CAPTURE + '/oled.kicad_sch');
    await click('pcbTab');
    await wait('pcbFit:enabled');
  }
  if (process.env.CAPTURE && !oled) await saveDesign();
  assert(placed.placements.DS1.x > 72);
  assert.equal(routed.unrouted, 0);
  if (!oled) {
    await click('aiClose');
    await click('simTab');
    await wait('simTab[aria-pressed="true"]');
    await wait('run.on');
    await click('switch');
    await wait('lamp.on');
    await shot('sim');
  }
  if (oled) {
    await wait('simTab[aria-pressed="true"]');
    console.log((await page.innerText('#aiLog')).slice(-290));
    await page.waitForFunction(
      () =>
        document.querySelector('#logs').textContent.includes('Cow sent') ||
        document.querySelector('#run.error'),
    );
    console.log((await page.textContent('#logs')).slice(-300));
    assert.equal(await page.textContent('#run'), 'Running');
    await page.waitForFunction(() =>
      document.getElementById('position-DS1').title.includes('bytes 1042'),
    );
    calls.push({ name: 'read_simulator', input: { wait_ms: 300 } });
    await page.fill('#aiInput', 'Inspect the framebuffer.');
    await click('aiSend:enabled');
    await page.locator('#aiStop').waitFor({ state: 'hidden' });
    const observed = responses.at(-1);
    assert(observed.running);
    assert.equal(observed.devices.DS1.state.bytes, 1042);
    assert.equal(observed.devices.DS1.screen, 'SCREEN');
    assert.equal(observed.devices.DS1.pins[3].pullup, 'R8');
    assert.equal(observed.devices.DS1.pins[4].pullup, 'R9');
    assert.equal(observed.devices.DS1.pixels.join('').split('1').length - 1, 1786);
    if (chain) {
      await wait('fwNext:has-text("Fit the enclosure")');
      const before = await page.locator('#aiLog .human').count();
      calls.push(
        { name: 'get_enclosure', input: {} },
        {
          name: 'build_enclosure',
          input: {
            title: 'OLED base',
            program: {
              script: 'const [w,h]=board.size; return {base:box(w,h,2).translate(w/2,h/2,-6)}',
            },
          },
        },
      );
      await click('fwApply');
      await wait('aiApply:enabled');
      assert.equal(
        await page.locator('#aiLog .human').count(),
        before,
        'A firmware approval resumes without a new prompt',
      );
      assert.deepEqual(attachments, Array(5).fill(['module.pdf', 'controller.pdf']));
      assert(await page.isVisible('#mechanical'));
      assert.match(await page.innerText('#aiTitle'), /OLED base/);
      await click('aiDiscard');
      await click('simTab');
      await wait('run.on');
      console.log('PASS · verified OLED → firmware approval → enclosure preview with both PDFs');
    } else await click('fwApply');
    await click('aiClose');
    if (process.env.CAPTURE) {
      await saveDesign();
      await click('simTab');
      await wait('simTab[aria-pressed="true"]');
      await click('sourceTab');
      const [file] = await Promise.all([page.waitForEvent('download'), click('download')]);
      await file.saveAs(process.env.CAPTURE + '/main.c');
    }
    assert.equal(await page.textContent('#run'), 'Running');
    await shot('cow');
    if (process.env.CAPTURE)
      await page.locator('#pcb').screenshot({ path: process.env.CAPTURE + '/board.png' });
    const screen = page.locator('#screen-DS1');
    const bits = await screen.evaluate((c) => {
      const pixels = c.getContext('2d').getImageData(0, 0, 128, 64).data;
      return Array.from({ length: 8192 }, (_, i) => (pixels[i * 4] > 128 ? 1 : 0));
    });
    const lit = bits.reduce((a, b) => a + b);
    console.log('Lit pixels', lit);
    assert.equal(lit, 1786);
    await checkIdleCPU('OLED running');
    if (process.env.CAPTURE) await screen.screenshot({ path: process.env.CAPTURE + '/screen.png' });
  }
  await click('mechTab');
  await wait('editCode:enabled');
  assert((await page.innerText('#boardStats')).includes(width + ' × 40'));
  await shot('mechanical');
  if (oled) {
    if (process.env.CAPTURE)
      await page.locator('#caseCanvas').screenshot({ path: process.env.CAPTURE + '/assembly.png' });
    await click('simTab');
    await wait('run.on');
    // Test the other way C firmware releases a bus. Leave the latch at zero
    // and toggle direction instead of ever writing a high level.
    const native = await readFile('tools/fixtures/oled-cow.c', 'utf8');
    const alternate = native
      .replaceAll('gpio_set_level(', 'bus_write(')
      .replace('GPIO_MODE_INPUT_OUTPUT_OD', 'GPIO_MODE_INPUT')
      .replace(
        'static void send_byte',
        'static void bus_write(int pin,int bit){gpio_set_direction(pin,bit?GPIO_MODE_INPUT:GPIO_MODE_OUTPUT);}\nstatic void send_byte',
      );
    await click('askClaude');
    calls.push(
      { name: 'get_firmware', input: {} },
      { name: 'build_firmware', input: { edits: [{ find: native, replace: alternate }] } },
    );
    await page.fill('#aiInput', 'Test direction-based open drain');
    await click('aiSend:enabled');
    await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: 55000 });
    await wait('fwApply:enabled');
    await page.waitForFunction(() =>
      document.getElementById('position-DS1').title.includes('bytes 1042'),
    );
    calls.push({ name: 'read_simulator', input: { wait_ms: 300 } });
    await page.fill('#aiInput', 'Inspect the framebuffer.');
    await click('aiSend:enabled');
    await page.locator('#aiStop').waitFor({ state: 'hidden' });
    const frames = responses.filter(
      (r) => r.devices?.DS1?.state.bytes === 1042 && r.devices.DS1.pixels,
    );
    assert.equal(frames.length, 2);
    assert.deepEqual(frames[0].devices.DS1.pixels, frames[1].devices.DS1.pixels);
    assert(frames[1].running && frames[1].devices.DS1.state.addrOk);
    await click('fwDiscard');
    await click('aiClose');
    await wait('run.on');
    await page.waitForFunction(() =>
      document.getElementById('position-DS1').title.includes('bytes 1042'),
    );
    console.log(
      'PASS · open-drain GPIO mode and direction switching produce identical OLED frames',
    );
  }
  assert.deepEqual(errors, []);
  console.log('PASS · review, discard, resize, refill, OLED envelope, firmware and mechanical');
} catch (e) {
  console.error((await page.textContent('#logs')).slice(-250));
  console.error(
    await page.getAttribute('#position-DS1', 'title', { timeout: 400 }).catch(() => ''),
  );
  console.error((await page.textContent('#pcbMessage')).slice(-250));
  await shot('error');
  throw e;
} finally {
  await browser.close();
  server.close();
}

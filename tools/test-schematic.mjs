// A real native board edit in both modes. --live uses the local Claude adapter.
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { sampleGPIO } from './peripheral-sample.mjs';
import { parse, readCopper, inferBoard } from '../site/kicad.mjs';
import { testCaseButtons } from './test-workspace.cjs';
import { sse } from './mock-stream.mjs';
const live = process.argv.includes('--live'),
  revB = process.argv.includes('--rev-b');
const browser = await (process.argv.includes('--webkit')
  ? webkit.launch()
  : chromium.launch({ channel: 'chrome' }));
async function test() {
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
      await page.screenshot({ path: process.env.CAPTURE + '/sch-' + name + '.png' });
  };
  const replies = [],
    results = [];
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
  const url =
    process.env.BENCH_URL ||
    (live ? 'http://127.0.0.1:6095/' : 'http://127.0.0.1:6094/claude-prototype/');
  await page.goto(url + (revB ? '?demo=rev-b' : ''));
  await wait('run.on');
  await wait('build:enabled');
  if (!live) {
    await page.fill('#apiKey', 'sk-ant-test-credential-only');
    await click('keySubmit');
  } else assert.equal(await page.locator('html[data-hosted]').count(), 0);

  const read = { name: 'get_schematic', input: {} };
  const run = (script) => ({ name: 'execute_schematic_script', input: { script } });
  const ask = async (prompt, review = 'moveApply') => {
    if (!(await page.isVisible('#aiComposer'))) await click('askClaude');
    await page.fill('#aiInput', prompt);
    await click('aiSend:enabled');
    await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: live ? 180000 : 60000 });
    const log = await page.innerText('#aiLog');
    console.log(log.slice(-460));
    assert(await page.isVisible('#' + review), log.slice(-600));
  };
  const save = async (id) => {
    const [file] = await Promise.all([page.waitForEvent('download'), click(id)]);
    return readFile(await file.path(), 'utf8');
  };
  const cold = process.argv.includes('--cold');
  let original;
  if (!cold) {
    await click('schTab');
    await wait('schExport:enabled');
    await shot('open');
    original = await save('schExport');
    if (!live) {
      const native = await page
        .frames()
        .find((f) => f.url().includes('?schematic'))
        .evaluate(() => benchSheet.snapshot().nets);
      const byPort = new Map(
        native.flatMap(({ net, pins }) => pins.map((p) => [p.ref + '.' + p.pin, net])),
      );
      const project = parse(
        await readFile('site/model/Bench-01' + (revB ? '-B' : '') + '.kicad_pcb', 'utf8'),
      );
      for (const fp of project.filter((f) => f[0] === 'footprint')) {
        const ref = fp.find((i) => i[0] === 'property' && i[1] === 'Reference')[2];
        for (const pad of fp.filter((p) => p[0] === 'pad' && p[1]))
          assert.equal(
            byPort.get(ref + '.' + pad[1]),
            pad.find((i) => i[0] === 'net')?.[1],
            ref + '.' + pad[1],
          );
      }
      replies.push(read, run('connect("GND","U1.17");'), run('setValue("R1","470");'), done);
      await ask('Change R1 to 470 ohms in the schematic.');
      assert.match(results.at(-2), /short GPIOs/);
      await click('moveDiscard');
      assert.equal(original, await save('schExport'));
    }
  }
  if (!live) {
    // Exercise a script that supplies DS1 for a footprint with a U prefix.
    const spec = {
      name: 'LTS-5001AWC',
      prefix: 'U',
      page: 4,
      evidence: 'Top view. Test land sizes are provisional.',
      body_mm: [12.4, 17, 8],
      courtyard_mm: [-6.5, -8.8, 6.5, 8.8],
      pads: Array.from({ length: 10 }, (_, i) => ({
        number: String(i + 1),
        shape: 'circle',
        size_mm: [1.6, 1.6],
        drill_mm: 1,
        at_mm: [(i < 5 ? i - 2 : 7 - i) * 2.54, i < 5 ? 7.62 : -7.62],
      })),
    };
    const script =
      'const names=["E","D","CA","C","DP","B","A","CA","F","G"];' +
      'addPart("DS1",Object.fromEntries(names.map((n,i)=>[i+1,n])));connect("+3V3","DS1.3","DS1.8");' +
      '[7,6,4,2,1,9,10,5].forEach((p,i)=>{const r="R"+(8+i),n=names[p-1];resistor(r,"1k");connect("IO_"+n,board.available[i].port,r+".1");connect("SEG_"+n,r+".2","DS1."+p)});';
    const model = {
      name: 'create_component_model',
      input: {
        name: spec.name,
        script: `
      box("case",[0,0,4],[...body],"#232425");
      for(const p of pads)box("lead"+p.number,[p.x,p.y,-1.5],[.5,.3,3],"#aaaaaa");
      const bars=[[0,-6,5,1],[3,-3,1,5],[3,3,1,5],[0,6,5,1],[-3,3,1,5],[-3,-3,1,5],[0,0,5,1]];
      bars.forEach(([x,y,w,h],i)=>box("ABCDEFG"[i],[x,y,8.05],[w,h,.1],"#433331","#ff3814"));
      disc("DP",4.7,6,.7,8,.1,"#433331","#ff3814");`,
      },
    };
    const behavior = {
      name: 'create_component_program',
      input: {
        name: spec.name,
        ...JSON.parse(await readFile('tools/fixtures/lts5001.json', 'utf8')),
      },
    };
    if (cold) {
      // Start on Simulator. Removing JP1 refills zones in the hidden PCB
      // preview immediately before the placement tool reads that same board.
      assert.equal(await page.locator('#pcbFrame iframe').count(), 0);
      const redesign =
        script +
        `
        removePart("JP1");led("D3");led("D4");button("SW4");
        resistor("R16","330");resistor("R17","330");
        connect("GND","D3.1","D4.1","SW4.2");
        connect("RED1",board.available[8].port,"R16.1");connect("RED1_A","R16.2","D3.2");
        connect("RED2",board.available[9].port,"R17.1");connect("RED2_A","R17.2","D4.2");
        connect("PRESS2",board.available[10].port,"SW4.1");`;
      replies.push(
        { name: 'create_footprint', input: spec },
        model,
        behavior,
        read,
        run(redesign),
        done,
      );
      await ask('Redesign with three LEDs, two buttons and the display. Remove the jumper.');
      await click('moveApply');
      await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: 60000 });
      console.log((await page.innerText('#aiLog')).slice(-280));
      assert(await page.isVisible('#pcbBanner'));
      await wait('moveApply:enabled');
      assert.match(
        await page.textContent('#moveCoords'),
        /14 moves · 21 routes · \d+ vias · \d+ → 0 unrouted/,
      );
      await shot('cold');
      await click('moveApply');
      await wait('pcbFit:enabled');
      const data = inferBoard(await save('pcbExport'));
      assert(!data.controls.JP1 && !data.placements.JP1);
      assert(data.controls.SW4 && data.devices.DS1 && data.devices.D3 && data.devices.D4);
      await click('aiClose');
      await click('simTab');
      await wait('deviceOutputs');
      await wait('run.on');
      assert(await page.isHidden('#jp1'));
      assert(await page.isHidden('.jpSignals'));
      await click('mechTab');
      await wait('barePanel');
      await testCaseButtons(page, data.controls.SW4.gpio);
      assert.deepEqual(errors, []);
      console.log(
        'PASS · cold PCB preview after jumper removal, placement, simulation and mechanical view',
      );
      return;
    }
    // Fail the first module load. Only the ready worker may receive the script.
    await page.evaluate(() => {
      window.schematicStarts = 0;
      window.schematicPosts = 0;
      window.Worker = class extends Worker {
        constructor(url, options) {
          if (String(url).includes('schematic-worker.mjs') && ++window.schematicStarts === 1)
            url = new URL('missing-schematic-worker.mjs', location.href);
          super(url, options);
          this.schematic = String(url).includes('schematic-worker.mjs');
        }
        postMessage(...args) {
          if (this.schematic) window.schematicPosts++;
          return super.postMessage(...args);
        }
      };
    });
    replies.push(
      { name: 'create_footprint', input: spec },
      model,
      behavior,
      read,
      run(script),
      done,
    );
  }
  await ask(
    live
      ? 'Change R1 to 470 ohms in the schematic.'
      : 'Add the new display and series resistors to the schematic.',
  );
  if (!live) {
    assert.equal(await page.evaluate(() => window.schematicStarts), 2);
    assert.equal(await page.evaluate(() => window.schematicPosts), 1);
    // Guest exceptions and cancellation must never trigger a second attempt.
    const failures = await page.evaluate(async () => {
      const { runSheet } = await import('./cad-runner.mjs');
      const payload = { board: {}, script: 'throw Error("guest exception")' };
      const guest = await runSheet(payload).catch((e) => e.message);
      const controller = new AbortController();
      const pending = runSheet(payload, controller.signal);
      controller.abort();
      const cancelled = await pending.catch((e) => e.name);
      return { guest, cancelled, starts: window.schematicStarts, posts: window.schematicPosts };
    });
    assert.match(failures.guest, /guest exception/);
    assert.equal(failures.cancelled, 'AbortError');
    assert.equal(failures.starts, 4);
    assert.equal(failures.posts, 2);
    const { footprint } = JSON.parse(results.at(-2));
    assert.equal(footprint.ref, 'U3');
    assert.match(await page.textContent('#routeScript'), /addPart\("DS1"/);
  }
  await shot('proposal');
  await click('moveApply');
  if (!live) {
    await wait('pcbBanner');
    await wait('moveApply:enabled');
    assert.match(
      await page.textContent('#moveCoords'),
      /9 moves · 16 routes · \d+ vias · \d+ → 0 unrouted/,
    );
    assert(await page.isDisabled('#pcbFit'));
    assert(await page.isDisabled('#schSync'));
    await shot('auto-layout');
    if (process.argv.includes('--auto')) {
      await click('moveApply');
      await wait('pcbFit:enabled');
      assert(await page.isHidden('#pcbBanner'));
      const routed = await save('pcbExport');
      assert.equal(inferBoard(routed).devices.DS1.pins['7'].gpio, 9);
      assert.equal(await page.locator('#pcbFrame iframe').count(), 1);
      assert.equal(
        await page
          .frames()
          .find((f) => f.url().endsWith('/kicad/index.html'))
          .evaluate(() => benchPCB.snapshot(false).unrouted),
        0,
      );
      await click('schTab');
      await click('schSync');
      await wait('syncDetails:has-text("No schematic changes to transfer.")');
      await click('syncCancel');
      assert.deepEqual(errors, []);
      console.log(
        'PASS · automatic schematic transfer, routed board approval and synchronized baseline',
      );
      return;
    }
    await click('moveDiscard');
    await wait('pcbFit:enabled');
    assert(!(await save('pcbExport')).includes('LTS-5001AWC'));
    await click('schTab');
  }
  await page.locator('#moveReview').waitFor({ state: 'hidden' });
  const sheet = await save('schExport');
  assert(sheet !== original);
  if (process.env.CAPTURE) await writeFile(process.env.CAPTURE + '/design.kicad_sch', sheet);
  await click('schSync');
  await page.waitForFunction(
    () =>
      !document.querySelector('#syncApply').disabled ||
      !document.querySelector('#syncDetails').textContent.startsWith('Checking'),
  );
  console.log(await page.innerText('#syncDetails'));
  await shot('sync');
  assert(await page.isEnabled('#syncApply'));
  if (!live) {
    await click('syncCancel');
    await wait('pcbFit:enabled');
    assert(!(await save('pcbExport')).includes('LTS-5001AWC'));
    // Resume from the approved schematic without recreating the parts.
    replies.push({ name: 'update_pcb_from_schematic', input: { pcb: 'sync' } }, done);
    await ask('Transfer the approved schematic to the PCB without placing the parts.');
    assert.equal(JSON.parse(results.at(-1)).changes.length, 17);
    assert(await page.isVisible('#pcbBanner'));
    assert(await page.isHidden('#moveMap'));
    await click('moveApply');
  } else await click('syncApply');
  await wait('pcbFit:enabled');
  await page.waitForTimeout(600);
  await shot('board');
  const pcb = await save('pcbExport');
  if (process.env.CAPTURE) await writeFile(process.env.CAPTURE + '/design.kicad_pcb', pcb);
  const fps = parse(pcb).filter((i) => i[0] === 'footprint');
  const part = (ref) =>
    fps.find((f) => f.some((i) => i[0] === 'property' && i[1] === 'Reference' && i[2] === ref));
  if (!live) {
    const originalCount = parse(await readFile('site/model/Bench-01.kicad_pcb', 'utf8')).filter(
      (i) => i[0] === 'footprint',
    ).length;
    assert.equal(fps.length, originalCount + 9);
    const net = (ref, pad) =>
      part(ref)
        .find((p) => p[0] === 'pad' && p[1] === String(pad))
        .find((n) => n[0] === 'net')[1];
    assert.equal(net('DS1', 3), '/+3V3');
    assert.equal(net('DS1', 8), '/+3V3');
    for (const [i, pad] of [7, 6, 4, 2, 1, 9, 10, 5].entries()) {
      assert.equal(net('DS1', pad), net('R' + (8 + i), 2));
      assert.equal(net('U1', 17 + i), net('R' + (8 + i), 1));
    }
    const placement = { name: 'get_pcb_placement', input: {} };
    const layout = (input) => ({ name: 'layout_schematic_parts', input });
    replies.push(
      placement,
      layout({ anchors: [{ ref: 'DS1', at_mm: [100, 80] }] }),
      layout({ route: false }),
      done,
    );
    await ask('Place the synced parts only.');
    assert.match(results.at(-2), /No clear placement/);
    const positions = JSON.parse(results.at(-1));
    assert.equal(positions.moves.length, 9);
    assert.equal(positions.routed.length, 0);
    await click('moveDiscard');
    assert.equal(await save('pcbExport'), pcb);
    // Also exercise resuming from the old front-only layout, where two
    // resistor pads need narrow via escapes and no part may move again.
    const resume = process.argv.includes('--resume');
    let before = pcb,
      front;
    if (resume) {
      replies.push(placement, layout({ multilayer: false }), done);
      await ask('Place and route on front copper only.');
      front = JSON.parse(results.at(-1));
      assert.equal(front.routed.length, 12);
      assert.equal(front.vias, 0);
      assert.equal(front.unrouted, 4);
      await click('moveApply');
      await page.locator('#moveReview').waitFor({ state: 'hidden' });
      before = await save('pcbExport');
    }
    replies.push(placement, layout({}), done);
    await ask(
      resume
        ? 'Route the remaining signals using vias.'
        : 'Place and route the parts I just synced.',
    );
    const proposal = JSON.parse(results.at(-1));
    console.log('Layout', proposal);
    assert.equal(proposal.moves.length, resume ? 0 : 9);
    assert.equal(proposal.routed.length, resume ? 4 : 16);
    assert.deepEqual(proposal.blocked, []);
    assert.equal(proposal.unrouted, 0);
    assert(proposal.vias > 0 && proposal.back.length > 0);
    assert.equal(await save('pcbExport'), before);
    await shot('layout');
    await click('moveApply');
    await page.locator('#moveReview').waitFor({ state: 'hidden' });
    const updated = await save('pcbExport');
    const previous = readCopper(before),
      next = readCopper(updated);
    assert.equal(next.vias.length, previous.vias.length + proposal.vias);
    assert.deepEqual(
      next.vias.filter((v) => !proposal.routed.includes(v.net)),
      previous.vias,
    );
    for (const net of proposal.back)
      assert(next.tracks.some((t) => t.net === net && t.layer === 'B.Cu'));
    for (const v of next.vias.filter((v) => proposal.routed.includes(v.net))) {
      assert.deepEqual(v.layers, ['F.Cu', 'B.Cu']);
      assert((v.diameter === 0.6 && v.drill === 0.3) || (v.diameter === 0.55 && v.drill === 0.25));
      for (const layer of v.layers)
        assert(
          next.tracks.some(
            (t) =>
              t.net === v.net &&
              t.layer === layer &&
              [t.start, t.end].some((pt) => pt.every((x, i) => x === v.pos[i])),
          ),
        );
    }
    if (process.env.CAPTURE) await writeFile(process.env.CAPTURE + '/layout.kicad_pcb', updated);
    assert.deepEqual(
      next.tracks.filter((t) => previous.tracks.some((p) => p.id === t.id)),
      previous.tracks,
    );
    for (const net of proposal.routed) assert(next.tracks.some((t) => t.net === net));
    const frame = page.frames().find((f) => f.url().endsWith('/kicad/index.html'));
    const count = await frame.evaluate(() => benchPCB.snapshot(false).unrouted);
    assert.equal(count, proposal.unrouted);
    for (const { ref, to } of (front || proposal).moves) {
      const fp = parse(updated).find(
        (f) =>
          f[0] === 'footprint' &&
          f.some((i) => i[0] === 'property' && i[1] === 'Reference' && i[2] === ref),
      );
      assert.deepEqual(
        fp
          .find((i) => i[0] === 'at')
          .slice(1, 3)
          .map(Number),
        to,
      );
      assert.equal(fp.find((i) => i[0] === 'path')[1], part(ref).find((i) => i[0] === 'path')[1]);
    }
    await shot('routed');
    const { devices } = inferBoard(updated);
    const { pins } = devices.DS1;
    assert.equal(pins['7'].series, 'R8');
    assert.equal(pins['7'].gpio, 9);
    assert.equal(pins['5'].gpio, 47);
    assert.deepEqual(sampleGPIO(devices, ~(1n << 47n)).DS1.lit, ['DP']);
    assert.deepEqual(sampleGPIO(devices, ~(1n << 9n)).DS1.lit, ['A']);
    const swapped = updated.replace('IO9_17', 'IO10_17').replace('IO10_18', 'IO9_18');
    assert.deepEqual(sampleGPIO(inferBoard(swapped).devices, ~(1n << 9n)).DS1.lit, ['B']);
    await click('aiClose');
    await click('simTab');
    await wait('run.on');
    await wait('deviceOutputs');
    const edit = {
      find: 'void app_main(void) {',
      replace: `
      static void digit(int value) {
        int outputs[] = {9,10,11,12,13,14,21,47};
        for(int i=0;i<8;i++){
          gpio_set_direction(outputs[i], GPIO_MODE_OUTPUT);
          gpio_set_level(outputs[i], !(value & (1<<i)));
        }
      }
      void app_main(void) {
        digit(63);`,
    };
    replies.push(
      { name: 'read_simulator', input: {} },
      { name: 'get_firmware', input: {} },
      {
        name: 'build_firmware',
        input: {
          edits: [
            edit,
            {
              find: 'if (pressed && !was_pressed) {',
              replace: 'if (pressed && !was_pressed) { digit(6);',
            },
          ],
        },
      },
      { name: 'press_button', input: {} },
      done,
    );
    await ask('Show zero, then show one when SW1 is pressed. Test the result.', 'fwApply');
    assert.deepEqual(JSON.parse(results.at(-1)).devices.DS1.lit, ['B', 'C']);
    await shot('one');
    await click('fwApply');
    await click('reset');
    await wait('deviceOutputs:has-text("A B C D E F")');
    await shot('zero');
    await click('switch');
    await page.waitForFunction(
      () => document.querySelector('#deviceOutputs').textContent === 'DS1 · B C',
    );
    console.log(
      'PASS · embedded digital model, high GPIO, remapping, compiled zero → one and simulator inspection',
    );
  } else assert(part('R1').some((i) => i[1] === 'Value' && i[2] === '470'));
  await click('schTab');
  assert.equal(await save('schExport'), sheet);
  assert.deepEqual(errors, []);
  console.log('PASS · schematic and PCB synchronization');
}
try {
  await test();
} finally {
  await browser.close();
}

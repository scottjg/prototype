const { enterWorkspace } = require('./test-workspace.cjs');
// Exercise the actual KiCad frame, a native interactive footprint move,
// serialization, switching back to the simulator, and undo.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const { inferBoard } = await import('../site/kicad.mjs');
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1240, height: 875 } });
  const q = (s) => page.locator(s),
    click = (s) => q(s).click(),
    wait = (s) => q(s).waitFor({ state: 'visible' });
  const shot = async (name) => {
    if (process.env.CAPTURE)
      await page.screenshot({ path: process.env.CAPTURE + '/' + name + '.png' });
  };
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  try {
    await page.goto(process.env.BENCH_URL || 'http://127.0.0.1:6092/');
    await wait('#run.on');
    await enterWorkspace(page);
    await wait('#build:enabled');
    await wait('#device[data-view="3d"]');
    assert.equal(await q('#pcbFrame iframe').count(), 0);
    const pos = async () => {
      const { x, y } = await q('#lamp').boundingBox();
      return [x, y];
    };
    // Compare positions at the same full workspace width before and after Undo.
    await click('#aiClose');
    await page.waitForFunction(() => document.querySelector('#pcb').clientWidth > 650);
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    const initial = await pos();
    await click('#mechTab');
    await wait('#barePanel');
    await click('#editCode');
    // Standalone test plate with a clearance window following the D1 anchor.
    await q('#cadScript').fill(
      'const [x,y]=board.anchors.D1;return {plate:box(25,20,1).translate(58,20,12).subtract(box(7,7,3).translate(x,y,12))}',
    );
    await click('#previewCode');
    await click('#aiApply');
    await click('#aiClose');
    await wait('#caseExport:enabled');
    await click('#follow');
    await wait('#caseExport:enabled');
    await click('#pcbTab');
    await wait('#pcbFit:enabled');
    await click('#pcbFit');
    const frame = page.frames().find((f) => f.url().includes('/kicad/index.html'));
    const fp = () =>
      frame.evaluate(() =>
        JSON.parse(Module.kicadBoardStatus()).footprints.find((p) => p.ref === 'D1'),
      );
    const original = await fp();
    const save = async () => {
      const down = page.waitForEvent('download');
      await click('#pcbExport');
      return inferBoard(fs.readFileSync(await (await down).path(), 'utf8'));
    };
    const initialBoard = await save();
    assert.equal(initialBoard.controls.D1.gpio, 17);
    await shot('kicad-open');
    // Fixed desktop viewport, hit the body of D1 between its pads. Drop it 5 mm right.
    await page.mouse.click(813, 470);
    await page.waitForTimeout(180);
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'IFRAME');
    await page.keyboard.press('m');
    await page.waitForTimeout(170);
    await page.mouse.move(874, 488, { steps: 9 });
    await page.mouse.click(874, 488);
    await page.waitForTimeout(100);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(250);
    const moved = await fp();
    console.log(
      'KiCad D1 position before and after (nm)',
      original.x,
      original.y,
      moved.x,
      moved.y,
    );
    await shot('kicad-moved');
    assert.notEqual(moved.x, original.x);
    const exported = await save();
    assert.equal(exported.placements.D1.x, moved.x / 1e6 - 100);
    await click('#mechTab');
    await wait('#caseSource:has-text("KiCad preview")');
    await wait('#caseWarnings:has-text("plate intersects D1")');
    await shot('case-fixed');
    await click('#follow');
    await wait('#caseExport:enabled');
    assert(!(await q('#caseWarnings').isVisible()));
    await click('#simTab');
    await wait('#simTab[aria-pressed="true"]');
    await click('#pcbTab');
    await wait('#pcbFit:enabled');
    assert.equal((await fp()).x, moved.x);
    await click('#simTab');
    await wait('#run.on');
    await wait('#notice:not([hidden])');
    await page.waitForFunction(
      (x) => Math.abs(document.querySelector('#lamp').getBoundingClientRect().x - x) > 5,
      initial[0],
    );
    console.log(await q('#result').textContent());
    await click('#switch');
    await wait('#lamp.on');
    await shot('kicad-preview');
    await click('#pcbTab');
    await wait('#pcbFit:enabled');
    assert.equal((await fp()).x, moved.x);
    await page.mouse.click(269, 94);
    await page.waitForTimeout(300);
    assert.equal((await fp()).x, original.x);
    await click('#simTab');
    await wait('#run.on');
    await page.waitForFunction(
      (x) => Math.abs(document.querySelector('#lamp').getBoundingClientRect().x - x) < 1,
      initial[0],
    );
    await click('#wiring');
    page.once('dialog', (d) => d.accept());
    await click('#sampleBoard');
    await wait('#ledGPIO:has-text("GPIO 18")');
    await wait('#run.on');
    await click('#pcbTab');
    await wait('#pcbFit:enabled');
    assert.equal((await save()).controls.D1.gpio, 18);
    await click('#simTab');
    await wait('#run.on');
    await wait('#ledGPIO:has-text("GPIO 18")');
    assert.deepEqual(errors, []);
    console.log('PASS · PCB editor, move, download, automatic simulator sync, LED, undo, Rev B');
  } catch (err) {
    console.log(err.message.slice(0, 340), await q('#pcbMessage').textContent(), errors);
    await shot('pcb-failed');
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();

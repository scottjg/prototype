const { enterWorkspace } = require('./test-workspace.cjs');
// Deliberately edit only a drill, silkscreen and trace. An implementation
// that just repositions the GLB components would show no pixel changes.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../site/model/Bench-01.kicad_pcb'), 'utf8');
const edited = source
  .replace('(at 103.5 83.5)', '(at 106.5 83.5)')
  .replace('"BENCH / 01"', '"REV / 02"')
  .replace('"BENCH  01    /    A"', '"BENCH  01    /    TEST"')
  .replace(
    '(segment',
    `(segment (start 121 106.9) (end 139 106.9) (width 0.8)
    (layer "F.Cu") (net "/GND") (uuid "b7ddf18f-2426-47ad-81ae-c87039f1e002"))
  (segment`,
  );
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1240, height: 875 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const click = (s) => page.locator(s).click();
  const wait = (s) => page.locator(s).waitFor({ state: 'visible' });
  const capture = async (name) => {
    const png = await page.locator('#device').screenshot();
    if (process.env.CAPTURE) fs.writeFileSync(path.join(process.env.CAPTURE, name + '.png'), png);
    return png.toString('base64');
  };
  // Compare actual WebGL output in fixed camera regions at this viewport.
  async function measure(a, b, regions) {
    return page.evaluate(
      async ([a, b, regions]) => {
        async function pixels(base64) {
          const img = new Image();
          img.src = 'data:image/png;base64,' + base64;
          await img.decode();
          const ctx = new OffscreenCanvas(img.width, img.height).getContext('2d');
          ctx.drawImage(img, 0, 0);
          return ctx;
        }
        const [one, two] = await Promise.all([pixels(a), pixels(b)]);
        return regions.map((rect) => {
          const p = one.getImageData(...rect).data,
            q = two.getImageData(...rect).data;
          let changed = 0;
          for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i + 1] - q[i + 1]) > 12) changed++;
          return changed;
        });
      },
      [a, b, regions],
    );
  }
  try {
    await page.goto(process.env.BENCH_URL || 'http://127.0.0.1:6092/');
    await wait('#run.on');
    await enterWorkspace(page);
    await wait('#device[data-view="3d"]');
    const initial = await capture('layout-initial');
    await click('#flip');
    await wait('#device.back');
    const back = await capture('layout-back');
    assert.equal(await page.locator('#switch').isVisible(), false);
    await click('#home');
    await click('#wiring');
    await page.locator('#pcbFile').setInputFiles({
      name: 'layout.kicad_pcb',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(edited),
    });
    await wait('#wiringLabel:has-text("local")');
    await wait('#run.on');
    const uploaded = await capture('layout-file');
    await click('#pcbTab');
    await wait('#pcbFit:enabled');
    await click('#simTab');
    await wait('#simTab[aria-pressed="true"]');
    await wait('#wiringLabel:has-text("local")');
    await wait('#run.on');
    const live = await capture('layout-live');
    const regions = [
      [137, 66, 49, 25],
      [254, 225, 160, 12],
      [254, 245, 160, 30],
      [523, 54, 83, 75],
    ];
    for (const render of [uploaded, live]) {
      const counts = await measure(initial, render, regions);
      console.log('Pixels changed at H1, trace, text and unchanged region:', counts);
      assert(counts[0] > 300 && counts[1] > 260 && counts[2] > 320 && counts[3] < 30);
    }
    await click('#flip');
    await wait('#device.back');
    const newBack = await capture('layout-edited-back');
    const [delta] = await measure(back, newBack, [[100, 35, 540, 302]]);
    assert(delta > 350);
    await click('#flip');
    await click('#switch');
    await wait('#lamp.on');
    assert.deepEqual(errors, []);
    console.log(
      'PASS · drill, copper and silkscreen rendered on file load and automatic simulator sync, underside and controls.',
    );
  } finally {
    await browser.close();
  }
})();

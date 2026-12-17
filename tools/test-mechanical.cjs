const { enterWorkspace, previewFixture } = require('./test-workspace.cjs');
const { chromium } = require('playwright');
const fs = require('node:fs');
const assert = require('node:assert/strict');
// Check every exported triangle has a reverse-matching neighbour across
// every edge. Also check external sizes and the print bed offset, in mm.
function inspect(bytes) {
  const count = bytes.readUInt32LE(80);
  assert(count > 100);
  assert.equal(bytes.length, 84 + 50 * count);
  const edges = new Map(),
    low = [Infinity, Infinity, Infinity],
    high = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    const tri = [];
    for (let v = 0; v < 3; v++) {
      const vertex = [];
      for (let d = 0; d < 3; d++) {
        const n = bytes.readFloatLE(96 + i * 50 + v * 12 + d * 4);
        assert(Number.isFinite(n));
        vertex.push(n);
        low[d] = Math.min(low[d], n);
        high[d] = Math.max(high[d], n);
      }
      tri.push(vertex.join(','));
    }
    assert.equal(new Set(tri).size, 3);
    for (let j = 0; j < 3; j++) {
      const a = tri[j],
        b = tri[(j + 1) % 3],
        edge = [a, b].sort().join('|');
      const [num, balance] = edges.get(edge) || [0, 0];
      edges.set(edge, [num + 1, balance + (a < b ? 1 : -1)]);
    }
  }
  assert(
    [...edges.values()].every(([n, s]) => n === 2 && s === 0),
    'Open or non-manifold STL',
  );
  assert(low.every((x) => Math.abs(x) < 0.001));
  return high.map((n) => +n.toFixed(2));
}
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({
    viewport: { width: 1240, height: 875 },
    reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const q = (s) => page.locator(s),
    click = (s) => q(s).click(),
    wait = (s) => q(s).waitFor({ state: 'visible' });
  page.setDefaultTimeout(12000);
  async function exportPart(key) {
    await click('#caseExport');
    const download = page.waitForEvent('download');
    await click('[data-piece="' + key + '"]');
    const out = await download;
    assert.equal(out.suggestedFilename(), 'Bench-01-' + key + '.stl');
    const bytes = fs.readFileSync(await out.path());
    const size = inspect(bytes);
    console.log(key, size);
    if (process.env.CAPTURE && !fs.existsSync(process.env.CAPTURE + '/' + out.suggestedFilename()))
      fs.writeFileSync(process.env.CAPTURE + '/' + out.suggestedFilename(), bytes);
    return { bytes, size };
  }
  try {
    await page.goto(process.env.BENCH_URL || 'http://127.0.0.1:6092/');
    await wait('#run.on');
    await enterWorkspace(page);
    await click('#mechTab');
    await wait('#barePanel');
    assert.equal(await q('#caseExport').isVisible(), false);
    await previewFixture(page);
    await shotDesign();
    async function shotDesign() {
      if (process.env.CAPTURE)
        await page.screenshot({ path: process.env.CAPTURE + '/case-generated.png' });
    }
    console.log('Fit:', await q('#aiFit').innerText());
    await click('#aiApply');
    await click('#aiClose');
    await wait('#caseExport:enabled');
    const names = await page.locator('#caseFiles button').allTextContents();
    assert(names.length >= 2);
    assert(names.includes('button'));
    for (const key of names) await exportPart(key);
    await click('[data-mode="assembled"]');
    await click('#casePress');
    await page.waitForFunction(() => document.querySelector('#lamp').classList.contains('on'));
    await click('[data-mode="xray"]');
    await click('[aria-label="Ocean"]');
    await click('#boardOnly');
    await wait('#barePanel');
    await click('#boardOnly');
    await wait('#casePress');
    await click('#simTab');
    await click('#mechTab');
    await wait('#caseExport:enabled');
    assert.deepEqual(await page.locator('#caseFiles button').allTextContents(), names);
    await page.setViewportSize({ width: 390, height: 844 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    console.log(
      'PASS · generated assembly, closed STLs, case controls, firmware, tab state, mobile',
    );
  } catch (err) {
    console.log(errors, await q('#mechanical').innerText());
    throw err;
  } finally {
    await browser.close();
  }
})();

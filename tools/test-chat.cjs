const { enterWorkspace, previewFixture } = require('./test-workspace.cjs');
// Explicit --live sends one example request to Claude Code with the sample PCB.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({
    viewport: { width: 1370, height: 890 },
    reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', (e) => {
    console.log('ERROR', e.message);
    errors.push(e.message);
  });
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('Console', m.text().slice(0, 200));
  });
  const q = (s) => page.locator(s),
    click = (s) => q(s).click(),
    wait = (s) => q(s).waitFor({ state: 'visible' });
  const shot = async (name) => {
    if (process.env.CAPTURE)
      await page.screenshot({ path: process.env.CAPTURE + '/ai-' + name + '.png' });
  };
  page.setDefaultTimeout(9000);
  try {
    await page.goto(process.env.BENCH_URL || 'http://127.0.0.1:6092/');
    await wait('#run.on');
    await enterWorkspace(page);
    await wait('#assistant');
    await click('#mechTab');
    await wait('#editCode:enabled');
    await wait('#barePanel');
    await shot('welcome');
    if (process.argv.includes('--live')) {
      await q('#aiInput').fill(
        'Which part is highest on this board? Read the board geometry. Do not design anything.',
      );
      await click('#aiSend');
      await q('#aiStop').waitFor({ state: 'hidden', timeout: 160000 });
      assert.match(await q('#aiLog').innerText(), /D1/);
      assert(!(await q('#aiReview').isVisible()));
    }
    await previewFixture(page);
    await click('#aiDiscard');
    await wait('#barePanel');
    await click('#editCode');
    await click('#cadJsonTab');
    await q('#cadSource').fill('{"exec":"alert(1)"}');
    await click('#previewCode');
    await wait('#cadError:has-text("Unknown field")');
    const source = {
      color: 'sage',
      params: { z: 9 },
      script: 'return {disc:cylinder(3,4).translate(...board.anchors.D1,params.z)}',
    };
    await q('#cadSource').fill(JSON.stringify(source));
    await click('#previewCode');
    await wait('#aiFit:has-text("disc intersects D1")');
    await shot('warn');
    await click('#aiEdit');
    await click('#cadJsonTab');
    const draft = JSON.parse(await q('#cadSource').inputValue());
    draft.params.z = 17;
    await q('#cadSource').fill(JSON.stringify(draft));
    await click('#previewCode');
    await wait('#aiFit:has-text("No intersections")');
    await click('#aiApply');
    await click('#simTab');
    await wait('#run.on');
    await wait('#assistant');
    await click('#mechTab');
    await wait('#caseExport:enabled');
    await click('#aiUndo');
    await wait('#barePanel');
    await previewFixture(page);
    // Replay just the tool request so we can test the real PNG return path
    // offline, including designs which name their lower part "tray".
    let rendered;
    await page.route('**/api/result/mock', async (route) => {
      rendered = route.request().postDataJSON();
      await route.fulfill({ json: { ok: true } });
    });
    let submitted;
    await page.route('**/api/chat', (route) => {
      submitted = route.request().postDataJSON();
      return route.fulfill({
        contentType: 'application/x-ndjson',
        body: [
          { type: 'start', session: 'mock' },
          { type: 'tool', name: 'render_assembly', args: { view: 'assembled' }, id: 'test' },
          { type: 'done' },
        ]
          .map((e) => JSON.stringify(e) + '\n')
          .join(''),
      });
    });
    if (!(await q('html[data-hosted]').count()) && (await q('#aiSend').isVisible())) {
      await q('#aiInput').fill('Render this design');
      if (await q('#aiSend').isEnabled()) {
        await q('#aiModel').selectOption('claude-haiku-5-5');
        await q('#aiEffort').selectOption('low');
        await click('#aiSend');
        await q('#aiStop').waitFor({ state: 'hidden' });
        assert.equal(submitted.model, 'claude-haiku-5-5');
        assert.equal(submitted.effort, 'low');
        assert(!rendered.error, JSON.stringify(rendered.content).slice(0, 140));
        assert.equal(rendered.content[0].mimeType, 'image/png');
        assert(rendered.content[0].data.length > 10000);
        console.log('PASS · captured assembly image for the render tool');
      }
    }
    await page.setViewportSize({ width: 806, height: 810 });
    await page.waitForTimeout(300);
    await shot('medium');
    await page.setViewportSize({ width: 390, height: 790 });
    await shot('mobile');
    await click('#aiClose');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(errors, []);
    console.log('PASS · source validation, warnings, review, apply, undo, discard, tab switching');
  } catch (e) {
    console.log((await q('#aiLog').innerText()).slice(-850));
    await shot('failed');
    throw e;
  } finally {
    await browser.close();
  }
})();

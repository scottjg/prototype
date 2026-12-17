const { enterWorkspace } = require('./test-workspace.cjs');
// --live sends one design request using the local Claude Code login.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({
    viewport: { width: 1410, height: 940 },
    reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const q = (s) => page.locator('#' + s),
    click = (id) => q(id).click(),
    wait = (id) => q(id).waitFor({ state: 'visible' });
  const shot = async (name) => {
    if (process.env.CAPTURE)
      await page.screenshot({ path: process.env.CAPTURE + '/cad-' + name + '.png' });
  };
  page.setDefaultTimeout(10000);
  const preview = async () => {
    await click('previewCode');
    await page.waitForFunction(
      () =>
        document.querySelector('#cadError').textContent ||
        !document.querySelector('#caseCode').open,
    );
    const msg = await q('cadError').textContent();
    assert(!msg, msg);
    await wait('aiReview');
  };
  try {
    await page.goto(process.env.BENCH_URL || 'http://127.0.0.1:6092/');
    await wait('run.on');
    await enterWorkspace(page);
    await click('mechTab');
    await wait('barePanel');
    assert(!(await q('caseExport').isVisible()));
    await shot('bare');
    await click('editCode');
    assert.equal(await q('cadScript').inputValue(), '');
    if (process.argv.includes('--live')) {
      await click('closeCode');
      if (!(await page.isVisible('#assistant'))) await click('generateCase');
      await q('aiInput').fill(
        'Design a compact sage tabletop enclosure from scratch for this board, with rounded corners, a honeycomb vent over U1, visible LED, a working plunger named button on SW1 and USB-C access. Use the mounting holes. Check the fit and explain your clearance choices.',
      );
      await click('aiSend');
      await q('aiStop').waitFor({ state: 'hidden', timeout: 315000 });
      console.log((await q('aiLog').innerText()).slice(-1900));
      await shot('live');
      await wait('aiReview');
      await click('aiEdit');
      const src = JSON.parse(await q('cadSource').inputValue());
      assert(src.script?.includes('return'));
      console.log(src.params);
      if (process.env.CAPTURE)
        fs.writeFileSync(process.env.CAPTURE + '/opus-case.json', JSON.stringify(src, null, 2));
      await click('closeCode');
      await click('aiApply');
      await wait('aiUndo');
      await click('aiUndo');
      await wait('barePanel');
      console.log('PASS · Opus authored complete solids, review, apply, undo');
      return;
    }
    const example =
      'const [w,d]=board.size;return {plate:roundedBox(w,d,2,3).translate(w/2,d/2,-6)}';
    await q('cadScript').fill(example);
    await preview();
    await wait('caseCheck:has-text("measurements")');
    await click('aiEdit');
    await wait('cadScript');
    for (const [src, msg] of [
      ['while(true){}', /timed out/],
      ['fetch("https://example.invalid");', /fetch/],
      ['return {lid:box(1,2,Infinity)}', /number/],
      ['for(let i=0;i<802;i++)box(2,3,4);return {}', /budget/],
      ['const s=new ArrayBuffer(25*1024*1024);return {}', /memory|allocation/i],
      [
        'throw Error([typeof document,typeof postMessage,typeof importScripts,typeof WebSocket,typeof indexedDB,typeof localStorage,typeof process,typeof fetch].join(","))',
        /undefined(,undefined){7}/,
      ],
    ]) {
      await q('cadScript').fill(src);
      await click('previewCode');
      await wait('cadError:not(:empty)');
      const error = await q('cadError').innerText();
      console.log(error);
      assert.match(error, msg);
      assert.match(await q('caseCheck').textContent(), /measurements/);
    }
    await q('cadScript').fill('return {rib:box(5,5,18).translate(25,23,7)}');
    await preview();
    await wait('aiFit:has-text("rib intersects PCB")');
    await click('aiEdit');
    await q('cadScript').fill(example);
    await preview();
    await click('aiApply');
    await click('caseExport');
    const download = page.waitForEvent('download');
    await page.locator('[data-piece="plate"]').click();
    const bytes = fs.readFileSync(await (await download).path());
    assert.equal(bytes.length, 84 + bytes.readUInt32LE(80) * 50);
    console.log('STL triangles', bytes.readUInt32LE(80));
    await click('aiUndo');
    await wait('barePanel');
    await click('editCode');
    await click('cadJsonTab');
    const design = {
      params: { angle: 41 },
      script:
        'const vent=slot(2,8,6).rotate(params.angle); return {deck:box(20,20,2).subtract(vent).translate(30,20,25),leg:box(3,3,8).translate(10,10,-10)}',
    };
    await q('cadSource').fill(JSON.stringify(design));
    await preview();
    await click('aiApply');
    const field = page.locator('[data-param="angle"]');
    await field.fill('22');
    await field.press('Tab');
    await wait('aiReview');
    await click('aiApply');
    await click('simTab');
    await click('mechTab');
    await wait('caseExport:enabled');
    assert.equal(await field.inputValue(), '22');
    await click('editCode');
    assert.match(await q('cadScript').inputValue(), /rotate/);
    assert.deepEqual(errors, []);
    console.log(
      'PASS · isolation, CPU/memory limits, validation, fit checks, STL, recovery, parameter and tab changes',
    );
  } catch (e) {
    console.log(errors);
    await shot('failed');
    throw e;
  } finally {
    await browser.close();
  }
})();

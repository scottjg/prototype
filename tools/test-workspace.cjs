// Browser tests only. No test assets or credentials ship with the site.
async function enterWorkspace(page) {
  if (!(await page.locator('html[data-hosted]').count())) return;
  await page.route('https://api.anthropic.com/**', (route) => route.abort());
  await page.fill('#apiKey', 'sk-ant-test-credential-only');
  await page.click('#keySubmit');
}

async function previewFixture(page, program = require('./fixtures/enclosure.json')) {
  await page.click('#editCode');
  await page.click('#cadJsonTab');
  await page.fill('#cadSource', JSON.stringify(program));
  await page.click('#previewCode');
  await page.waitForSelector('#aiReview');
}

// Exercise the projected hit targets, including a plunger whose name and
// order give no indication of which switch it should drive.
async function testCaseButtons(page, pin) {
  const assert = require('node:assert/strict');
  const click = (s) => page.click(s);
  await previewFixture(page, {
    color: 'sage',
    script: `
    const [w,d]=board.size;
    const bore=ref=>cylinder(2.9,10).translate(...board.anchors[ref],16);
    const cap=ref=>{
      const bottom=board.boxes[ref][1][2]+.3;
      return cylinder(2.5,19-bottom).translate(...board.anchors[ref],(bottom+19)/2);
    };
    const lid=roundedBox(w,d,2,3).translate(w/2,d/2,16).subtract(bore("SW1"),bore("SW4"));
    return {lid, auxiliary:cap("SW4"), button:cap("SW1")};`,
  });
  await click('#aiApply');
  await click('#aiClose');
  await click('[data-mode="assembled"]');
  const both = page.locator('.casePress:visible');
  await page.waitForSelector('#casePress-SW4:visible');
  assert.equal(await both.count(), 2);
  const second = '#level-' + pin;
  for (const [ref, input, other] of [
    ['SW4', second, '#input'],
    ['SW1', '#input', second],
  ]) {
    await page.hover('.casePress[data-ref="' + ref + '"]');
    await page.mouse.down();
    await page.waitForFunction((id) => document.querySelector(id).textContent === 'LOW', input);
    assert.equal(await page.textContent(other), 'HIGH');
    await page.waitForFunction(
      (ref) => document.querySelector('#caseHint').textContent.startsWith(ref + ' · GPIO '),
      ref,
    );
    await page.mouse.up();
    await page.waitForFunction((id) => document.querySelector(id).textContent === 'HIGH', input);
  }
  await click('[data-mode="exploded"]');
  await page.waitForSelector('.casePress:visible', { state: 'hidden' });
  await click('[data-mode="xray"]');
  await page.waitForSelector('#casePress-SW4:visible');
  assert.equal(await both.count(), 2);
  // A replacement lid exposes SW4 directly and covers SW1. Old cap
  // targets must have been removed when the case was rebuilt.
  await previewFixture(page, {
    color: 'sage',
    script: `
    const [w,d]=board.size;
    return {lid:box(w,d,2).translate(w/2,d/2,16)
      .subtract(cylinder(3,10).translate(...board.anchors.SW4,16))};`,
  });
  await click('#aiApply');
  await click('#aiClose');
  await page.waitForSelector('#casePress-SW4:visible');
  assert.equal(await both.count(), 1);
  assert.equal(await page.locator('#casePress').count(), 0);
  console.log('PASS · independent enclosure presses and releases, cutout and covered switch');
}

module.exports = { enterWorkspace, previewFixture, testCaseButtons };

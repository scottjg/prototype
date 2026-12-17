// Real compiler, MCU and CAD kernel, scripted responses from the demo API.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { preview } from './preview-pages.mjs';
import { sse } from './mock-stream.mjs';

const { server, url } = await preview();
server.prependListener('request', (req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
});
const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1280, height: 600 } });
page.setDefaultTimeout(20000);
const errors = [],
  requests = [];
page.on('pageerror', (err) => errors.push(err.message));
const tool = (name, input = {}) => ({ name, input });
const build = (from, to, next_step) =>
  tool('build_firmware', {
    edits: [{ find: '#define PULSE_MS ' + from, replace: '#define PULSE_MS ' + to }],
    next_step,
  });
const caseRead = tool('get_enclosure');
const replies = [
  [tool('get_firmware')],
  [build(500, 650)],
  [tool('read_simulator')],
  // No next_step. The whole batch must pause before opening Mechanical.
  [
    caseRead,
    tool('build_enclosure', {
      title: 'Stale proposal',
      program: { script: 'throw Error("stale arguments")' },
    }),
  ],
  [caseRead],
  [
    tool('build_enclosure', {
      title: 'New base',
      program: { script: 'return {base:box(72,40,2).translate(36,20,-6)}' },
    }),
  ],
  [{ text: 'Review the base.' }],
  [tool('get_firmware')],
  [build(650, 750, 'Change the case.')],
  [{ text: 'Review firmware.' }],
];
let release;
const hold = new Promise((resolve) => {
  release = resolve;
});
await page.route('**/api/demo', (r) =>
  r.fulfill({ json: { enabled: true, model: 'claude-opus-5-5', effort: 'medium' } }),
);
await page.route('**/api/messages', async (r) => {
  const body = r.request().postDataJSON();
  requests.push(body);
  if (requests.length === 3) await hold;
  if (body.at(-1).content[0]?.is_error) errors.push(body.at(-1).content[0].content[0].text);
  await r.fulfill({
    contentType: 'text/event-stream',
    body: sse(replies.shift() || [{ text: 'Unexpected request.' }]),
  });
});
const click = (id) => page.click('#' + id),
  wait = (id) => page.waitForSelector('#' + id);
const ask = async (prompt) => {
  await page.fill('#aiInput', prompt);
  await click('aiSend:enabled');
};
try {
  await page.goto(url);
  await wait('demoNotice');
  await wait('run.on');
  await wait('build:enabled');
  await ask('Change the pulse to 650 ms and make a base.');
  await wait('aiLog .waiting:has-text("Checking the firmware preview")');
  assert(await page.isHidden('#fwReview'));
  assert(await page.isVisible('#aiStop'));
  release();
  await wait('fwApply:enabled');
  assert.match(await page.innerText('#fwNext'), /enclosure/);
  assert.equal(requests.length, 4);
  assert.equal(await page.getAttribute('#simTab', 'aria-pressed'), 'true');
  assert.equal(await page.locator('#aiLog .issue,#aiLog .interrupted').count(), 0);
  assert.match(await page.innerText('#fwAdded'), /650/);
  assert(
    await page.locator('#fwApply').evaluate((b) => {
      const r = b.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b;
    }),
  );
  await click('fwApply');
  await wait('aiApply:enabled');
  assert.equal(requests.length, 7);
  assert.match(JSON.stringify(requests[4]), /Applied firmware preview/);
  assert.match(JSON.stringify(requests[4]), /Change the pulse to 650/);
  assert.equal(await page.innerText('#aiTitle'), 'New base');
  assert.equal(await page.locator('#aiLog .human').count(), 1);
  await click('aiDiscard');
  await click('simTab');
  await wait('run.on');
  await ask('Change the pulse to 750 ms and change the case.');
  await wait('fwApply:enabled');
  assert.match(await page.innerText('#fwNext'), /Change the case/);
  await click('fwDiscard');
  await wait('run.on');
  await wait('help:has-text("650 ms")');
  assert.equal(requests.length, 10);
  assert.equal(await page.getAttribute('#simTab', 'aria-pressed'), 'true');
  assert.deepEqual(errors, []);
  console.log(
    'PASS · review after checks, deferred CAD batch, firmware acceptance resumes once, discard restores without resuming',
  );
} finally {
  release();
  await browser.close();
  server.close();
}

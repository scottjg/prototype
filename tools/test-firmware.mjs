// --live uses the local Claude Code adapter and the bundled Rev B sample.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { sse } from './mock-stream.mjs';
const live = process.argv.includes('--live');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1460, height: 970 } });
  page.setDefaultTimeout(16000);
  const errors = [],
    observed = [];
  page.on('pageerror', (err) => {
    errors.push(err.message);
    console.error(err.message);
  });
  const click = (s) => page.click('#' + s),
    wait = (s) => page.waitForSelector('#' + s);
  const shot = async (name) => {
    if (process.env.CAPTURE)
      await page.screenshot({ path: process.env.CAPTURE + '/revb-' + name + '.png' });
  };
  const url =
    process.env.BENCH_URL ||
    (live ? 'http://127.0.0.1:6095/' : 'http://127.0.0.1:6094/claude-prototype/');
  const mockResults = [];
  if (!live) {
    const get = (name) => ({ name, input: {} });
    const move = (position) => ({ name: 'set_jumper', input: { position } });
    const patch = (replace) => ({
      name: 'build_firmware',
      input: { edits: [{ find: 'GPIO_NUM_17', replace }] },
    });
    const steps = [
      [get('read_simulator'), get('get_firmware')],
      [get('press_button')],
      [move('left')],
      [move('right')],
      [patch('bad_pin')],
      [patch('GPIO_NUM_18')],
      [get('press_button')],
      [{ text: 'Review this fix.' }],
      [get('get_firmware')],
      [
        {
          name: 'build_firmware',
          input: { edits: [{ find: 'GPIO_NUM_18', replace: 'GPIO_NUM_17' }] },
        },
      ],
      [{ text: 'Second preview.' }],
    ];
    await page.route('https://api.anthropic.com/**', async (route) => {
      const request = route.request().postDataJSON();
      const results = request.messages.at(-1).content;
      if (Array.isArray(results))
        for (const r of results) {
          const text = r.content[0].text;
          const value = r.is_error ? text : JSON.parse(text);
          mockResults.push(value);
          if (value.edges) observed.push(value);
        }
      await route.fulfill({
        contentType: 'text/event-stream',
        body: sse(steps.shift() || [{ text: 'Unexpected turn' }]),
      });
    });
    await page.goto(url + '?demo=rev-b');
    await wait('run.on');
    await wait('apiDialog[open]');
    await wait('build:enabled');
    assert.equal(await page.locator('#replayFix').count(), 0);
    await page.fill('#apiKey', 'sk-ant-test-credential-only');
    await click('keySubmit');
    await wait('debugLed');
    assert.equal(steps.length, 11);
    assert.equal(await page.innerText('#aiLog'), '');
    await shot('start');
  } else {
    await page.goto(url);
    await wait('run.on');
    await wait('build:enabled');
    assert.equal(await page.locator('html[data-hosted]').count(), 0);
    page.on('request', (req) => {
      if (!req.url().includes('/api/result/')) return;
      const body = req.postDataJSON();
      if (body.content?.[0]?.type !== 'text') return;
      const text = body.content[0].text;
      if (body.error) {
        console.log('Tool error', text.slice(0, 200));
        return;
      }
      const result = JSON.parse(text);
      if (result.edges) observed.push(result);
      console.log('Tool result', Object.keys(result).slice(0, 3), result.edges || '');
    });
  }
  if (live) {
    await click('wiring');
    await click('sampleBoard');
    if (await page.isVisible('#walkthrough')) await click('guideToggle');
  }
  await wait('ledGPIO:has-text("GPIO 18")');
  await wait('run.on');
  await wait('help:has-text("Pulse")');
  await click('debugLed');
  await click('aiSend:enabled');
  await page.locator('#aiStop').waitFor({ state: 'hidden', timeout: live ? 320000 : 45000 });
  if (live || !(await page.isVisible('#fwReview')))
    console.log((await page.innerText('#aiLog')).slice(-1600));
  await shot(live ? 'live' : 'mock');
  assert(await page.isVisible('#fwReview'), 'Expected a firmware preview');
  assert.match(await page.innerText('#fwRemoved'), /GPIO_NUM_17/);
  assert.match(await page.innerText('#fwAdded'), /GPIO_NUM_18/);
  const presses = observed.filter((r) => r.edges.some((e) => e.gpio === 5 && e.level === 0));
  assert(presses.length >= 2);
  assert(presses[0].uart.some((l) => l.includes('LED    ON')));
  assert(!presses[0].edges.some((e) => e.gpio === 18 && e.level === 1));
  assert(presses.at(-1).edges.some((e) => e.gpio === 18 && e.level === 1));
  if (!live) {
    assert.equal(mockResults[0].controls.D1.gpio, 18);
    assert.match(mockResults[1].source, /GPIO_NUM_17/);
    assert.equal(mockResults[3].mode, 'Hold');
    assert.equal(mockResults[4].mode, 'Pulse');
    assert.match(mockResults[5], /error:.*bad_pin/);
    assert(mockResults[6].started);
  }
  await click('fwApply');
  await click('switch');
  await wait('lamp.on');
  assert.equal(await page.inputValue('#aiInput'), '');
  if (!live) {
    await click('hideNotice');
    await page.locator('#editor .view-line').nth(4).click();
    await page.keyboard.press('ControlOrMeta+a');
    const dirty =
      '// preserved edit\n' + mockResults[1].source.replace('GPIO_NUM_17', 'GPIO_NUM_18');
    await page.keyboard.insertText(dirty);
    await wait('change:has-text("Unbuilt")');
    const downloadSource = async () => {
      const [download] = await Promise.all([page.waitForEvent('download'), click('download')]);
      return readFile(await download.path(), 'utf8');
    };
    const before = await downloadSource();
    assert(before.includes('preserved edit'));
    await page.fill('#aiInput', 'Try a different GPIO');
    await click('aiSend');
    await wait('fwDiscard:enabled');
    await click('fwDiscard');
    await wait('run.on');
    await wait('change:has-text("Unbuilt")');
    assert.equal(await downloadSource(), before);
    await click('switch');
    await wait('lamp.on');
    console.log('PASS · discard restores both dirty source and running binary');
  }
  assert.deepEqual(errors, []);
  console.log('PASS · Rev B failure, repair, measured LED transitions, apply and manual press');
} finally {
  await browser.close();
}

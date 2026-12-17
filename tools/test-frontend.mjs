// No real keys or paid requests. Exercise the browser path with deterministic
// Claude events and real board measurements, CAD execution and PNG capture.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const url = process.env.BENCH_URL || 'http://127.0.0.1:6094/claude-prototype/';
const key = 'sk-ant-' + 'test-credential-only';
import { sse } from './mock-stream.mjs';
try {
  const context = await browser.newContext({ viewport: { width: 1360, height: 890 } });
  context.setDefaultTimeout(12000);
  const page = await context.newPage();
  const errors = [],
    requests = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (m) => {
    if (m.text().includes(key)) errors.push('Credential in console');
  });
  const click = (s) => page.click('#' + s),
    wait = (s) => page.waitForSelector('#' + s);
  const shot = async (name) => {
    if (process.env.CAPTURE)
      await page.screenshot({ path: process.env.CAPTURE + '/api-' + name + '.png' });
  };
  const replies = [
    [
      { name: 'get_board', input: {} },
      { name: 'get_component', input: { ref: 'D1' } },
    ],
    [
      {
        name: 'build_enclosure',
        input: {
          title: 'Test plate',
          program: { script: 'return {plate:box(60,30,2).translate(36,20,-4)}' },
        },
      },
    ],
    [{ name: 'render_assembly', input: { view: 'exploded' } }],
    [{ text: 'Built a **test plate** below the PCB.' }],
    [{ text: 'The LED is D1.' }],
  ];
  await context.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request(),
      headers = req.headers();
    if (
      req.url() !== 'https://api.anthropic.com/v1/messages' ||
      req.method() !== 'POST' ||
      headers['x-api-key'] !== key ||
      headers['anthropic-dangerous-direct-browser-access'] !== 'true' ||
      req.postData().includes(key)
    )
      errors.push('Bad request');
    requests.push(req.postDataJSON());
    const reply = replies.shift();
    if (reply) await route.fulfill({ contentType: 'text/event-stream', body: sse(reply) });
    else
      await route.fulfill({ status: 401, json: { error: { message: 'Do not echo this ' + key } } });
  });
  await page.goto(url);
  await wait('run.on');
  await wait('apiDialog[open]');
  await wait('build:enabled');
  await shot('welcome');
  await click('keyCancel');
  await page.click('.guideSteps button:last-child');
  await page.click('.guidePrompt:visible');
  await wait('pdfChip');
  const draft = await page.inputValue('#aiInput');
  assert.match(draft, /OLED/);
  await click('aiSend');
  await wait('apiDialog[open]');
  assert.equal(requests.length, 0);
  await page.keyboard.press('Escape');
  assert.equal(await page.inputValue('#aiInput'), draft);
  assert.equal(await page.locator('#pdfList button').count(), 2);
  await click('aiSend');
  await wait('apiDialog[open]');
  await page.fill('#apiKey', 'wrong');
  await click('keySubmit');
  await wait('keyError');
  await page.fill('#apiKey', key);
  await click('keySubmit');
  assert.equal(await page.inputValue('#aiInput'), draft);
  assert.equal(await page.locator('#pdfList button').count(), 2);
  assert.equal(requests.length, 0);
  const stored = () =>
    page.evaluate(
      (k) => [sessionStorage, localStorage].map((s) => Object.values(s).includes(k)),
      key,
    );
  assert.deepEqual(await stored(), [true, false]);
  await page.reload();
  await wait('run.on');
  await wait('assistant');
  assert.equal(requests.length, 0);
  assert.equal(await page.inputValue('#aiModel'), 'claude-opus-5-5');
  assert.equal(await page.inputValue('#aiEffort'), 'medium');
  await page.selectOption('#aiModel', 'claude-sonnet-5-5');
  await page.selectOption('#aiEffort', 'xhigh');
  await page.reload();
  await wait('run.on');
  await wait('assistant');
  assert.equal(requests.length, 0);
  // Hold the streamed tool input before its final JSON chunk. No tool
  // should run until the full message has been received.
  await page.evaluate(() => {
    const fetchOriginal = window.fetch;
    window.fetch = async (...args) => {
      const response = await fetchOriginal(...args);
      if (!response.url.includes('api.anthropic.com')) return response;
      const body = await response.text();
      if (!body.includes('"name":"build_enclosure"'))
        return new Response(body, { status: response.status });
      window.fetch = fetchOriginal;
      const split = body.lastIndexOf('event: content_block_delta');
      const encode = (s) => new TextEncoder().encode(s);
      return new Response(
        new ReadableStream({
          start(ctrl) {
            ctrl.enqueue(encode(body.slice(0, split)));
            window.finishToolInput = () => {
              ctrl.enqueue(encode(body.slice(split)));
              ctrl.close();
            };
          },
        }),
      );
    };
  });
  await page.fill('#aiInput', 'Build a test plate');
  await click('aiSend');
  const calls = page.locator('#aiLog .toolStep');
  const cad = calls.nth(2);
  await cad.locator('.stepInput:has-text("return")').waitFor();
  assert.equal(await calls.count(), 3);
  assert.equal(await cad.evaluate((d) => d.open), true);
  assert.equal(requests.length, 2);
  await shot('live');
  await cad.locator('summary').click();
  assert.equal(await cad.evaluate((d) => d.open), false);
  await page.evaluate(() => window.finishToolInput());
  await wait('aiReview');
  await wait('aiLog .reply strong');
  assert.equal(requests.length, 4);
  assert.equal(await calls.count(), 4);
  assert.equal(await page.locator('#aiLog .toolStep[open]').count(), 0);
  await cad.locator('summary').focus();
  await page.keyboard.press('Enter');
  await cad.locator('.stepResult').waitFor();
  assert.match(await cad.innerText(), /return .*plate:box/);
  assert.match(await cad.innerText(), /warnings/);
  await shot('details');
  await cad.locator('summary').click();
  await calls.nth(3).locator('summary').click();
  await calls.nth(3).locator('img').waitFor();
  assert(
    (await calls.nth(3).locator('img').getAttribute('src')).startsWith('data:image/png;base64,'),
  );
  await calls.nth(3).locator('summary').click();
  assert(!(await page.textContent('#aiLog')).includes(key));
  assert(requests[0].tools.some((t) => t.name === 'move_component'));
  for (const request of requests) {
    assert.equal(request.model, 'claude-sonnet-5-5');
    assert.equal(request.output_config.effort, 'xhigh');
  }
  const results = (i) => requests[i].messages.at(-1).content;
  assert.deepEqual(
    results(1).map((r) => r.tool_use_id),
    ['call0', 'call1'],
  );
  assert.deepEqual(JSON.parse(results(1)[0].content[0].text).size, [72, 40]);
  assert(!results(2)[0].is_error);
  assert.match(results(3)[0].content[0].source.data, /^iVBOR/);
  await shot('review');
  await click('aiApply');
  await page.selectOption('#aiModel', 'claude-opus-5-5');
  await page.selectOption('#aiEffort', 'medium');
  await page.fill('#aiInput', 'What is the LED?');
  await click('aiSend');
  await wait('aiLog .reply:has-text("LED is D1")');
  assert.equal(requests.length, 5);
  assert.equal(requests[4].model, 'claude-opus-5-5');
  assert.equal(requests[4].output_config.effort, 'medium');
  assert(requests[4].messages.some((m) => m.content === 'Build a test plate'));
  assert(!JSON.stringify(requests[4]).includes('iVBOR'));
  await page.fill('#aiInput', 'Another question');
  await click('aiSend');
  await wait('apiDialog[open]');
  assert.equal(await page.inputValue('#apiKey'), '');
  assert.match(await page.innerText('#keyError'), /rejected the API key/);
  assert(!(await page.locator('body').innerText()).includes(key));
  await page.fill('#apiKey', key);
  await page.check('#keyRemember');
  await click('keySubmit');
  assert.deepEqual(await stored(), [false, true]);
  const other = await context.newPage();
  await other.goto(url);
  await other.waitForSelector('#run.on');
  await other.waitForSelector('#assistant');
  await other.waitForSelector('#aiInput');
  await page.reload();
  await wait('run.on');
  await wait('assistant');
  await click('keySettings');
  await click('keyForget');
  for (const tab of [page, other]) {
    await tab.waitForSelector('#aiStatus:text-is("Add a key to chat")');
    assert(await tab.isHidden('#apiDialog'));
    await tab.fill('#aiInput', 'Is this connected?');
    await tab.click('#aiSend');
    await tab.waitForSelector('#apiDialog[open]');
    await tab.click('#keyCancel');
  }
  await other.close();
  assert.deepEqual(await stored(), [false, false]);
  assert.equal(requests.length, 6);
  assert.deepEqual(errors, []);
  console.log(
    'PASS · key storage and removal, 401, direct streaming, batched tool calls, CAD review, image return and follow-up',
  );
} finally {
  await browser.close();
}

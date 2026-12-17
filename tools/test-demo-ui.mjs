// Run against the opt-in demo build. Intercept both Claude routes before
// navigating. No credentials or test data are sent to a live service.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { preview } from './preview-pages.mjs';
import { sse } from './mock-stream.mjs';

const { server, url } = await preview();
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 890 } });
  page.setDefaultTimeout(20000);
  const errors = [],
    demo = [],
    direct = [];
  const key = 'sk-ant-test-credential-only';
  await page
    .context()
    .addCookies([
      { name: 'test-session', value: 'local', url: new URL(url).origin + '/', httpOnly: true },
    ]);
  async function checkSession(route) {
    if (!(await route.request().headerValue('cookie'))?.includes('test-session=local'))
      errors.push('Missing session cookie');
  }
  let enabled = true;
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/api/demo', async (route) => {
    await checkSession(route);
    return route.fulfill({ json: { enabled, model: 'claude-opus-5-5', effort: 'medium' } });
  });
  await page.route('**/api/messages', async (route) => {
    await checkSession(route);
    const req = route.request();
    if (req.headers()['x-claude-model'] === 'claude-fable-5-2')
      return route.fulfill({ status: 422, json: { code: 'model_unavailable' } });
    if (req.headers()['x-claude-model'] !== 'claude-haiku-5-5') errors.push('Incorrect demo model');
    demo.push(req.postDataJSON());
    if (req.headers()['x-api-key'] || req.postData().includes(key)) errors.push('Key sent to demo');
    if (demo.length > 2) return route.fulfill({ status: 402, json: { code: 'demo_unavailable' } });
    const reply = demo.length === 1 ? { name: 'get_board', input: {} } : { text: 'Demo answer' };
    return route.fulfill({ contentType: 'text/event-stream', body: sse([reply]) });
  });
  await page.route('https://api.anthropic.com/**', async (route) => {
    if (await route.request().headerValue('cookie')) errors.push('Cookie sent to Anthropic');
    if (route.request().headers()['x-api-key'] !== key) errors.push('Missing direct key');
    if (route.request().headers()['x-claude-model']) errors.push('Demo header sent to Anthropic');
    direct.push(route.request().postDataJSON());
    return route.fulfill({
      contentType: 'text/event-stream',
      body: sse([{ text: 'Personal answer' }]),
    });
  });
  await page.goto(url);
  await page.waitForSelector('#run.on');
  assert(!(await page.isVisible('#apiDialog')));
  await page.waitForSelector('#assistant');
  await page.waitForSelector('#demoNotice');
  assert.equal(await page.inputValue('#aiModel'), 'claude-opus-5-5');
  assert(await page.isEnabled('#aiModel'));
  assert(await page.isDisabled('#aiEffort'));
  assert.equal(await page.inputValue('#aiEffort'), 'medium');
  await page.selectOption('#aiModel', 'claude-fable-5-2');
  await page.fill('#aiInput', 'Check the board');
  await page.click('#aiSend');
  await page.waitForSelector('#aiLog .issue:has-text("Choose another model")');
  assert(!(await page.isVisible('#apiDialog')));
  assert.equal(await page.inputValue('#aiInput'), 'Check the board');
  await page.selectOption('#aiModel', 'claude-haiku-5-5');
  await page.reload();
  await page.waitForSelector('#run.on');
  await page.waitForSelector('#assistant');
  await page.waitForSelector('#demoNotice');
  assert.equal(await page.inputValue('#aiModel'), 'claude-haiku-5-5');
  await page.fill('#aiInput', 'Inspect the board');
  await page.click('#aiSend');
  await page.waitForSelector('#aiLog .reply:has-text("Demo answer")');
  assert(Array.isArray(demo[0]));
  assert.equal(demo[1].at(-1).content[0].type, 'tool_result');
  await page.setInputFiles('#pdfFile', {
    name: 'part.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n'),
  });
  await page.fill('#aiInput', 'Try this PDF');
  await page.click('#aiSend');
  await page.waitForSelector('#apiDialog[open]');
  assert.equal(await page.innerText('#keyTitle'), 'Use your own API key?');
  assert.match(await page.innerText('#keyFallback'), /Free demo credits are unavailable/);
  assert(await page.isHidden('#keyError'));
  assert.equal(await page.innerText('#keyCancel'), 'Keep editing without chat');
  assert(!(await page.isChecked('#keyRemember')));
  await page.click('#keyCancel');
  assert.equal(await page.inputValue('#aiInput'), 'Try this PDF');
  assert(await page.isVisible('#pdfChip'));
  await page.click('#aiSend');
  await page.waitForSelector('#apiDialog[open] #keyFallback');
  assert.equal(demo.length, 3);
  await page.fill('#apiKey', key);
  await page.click('#keySubmit');
  assert.equal(direct.length, 0);
  assert(await page.isEnabled('#aiModel'));
  await page.click('#aiSend');
  await page.waitForSelector('#aiLog .reply:has-text("Personal answer")');
  assert.equal(demo.length, 3);
  assert.equal(direct.length, 1);
  assert.equal(direct[0].model, 'claude-opus-5-5');
  assert(direct[0].messages.some((m) => m.content === 'Demo answer'));
  assert.equal(direct[0].messages.at(-1).content[0].type, 'document');
  enabled = false;
  await page.click('#keySettings');
  assert(await page.isHidden('#keyFallback'));
  assert.equal(await page.innerText('#keyTitle'), 'Manage Claude API key');
  await page.click('#keyForget');
  await page.reload();
  await page.waitForSelector('#run.on');
  await page.waitForSelector('#assistant');
  await page.waitForSelector('#aiStatus:has-text("Add a key")');
  await page.fill('#aiInput', 'Offline test');
  await page.click('#aiSend');
  await page.waitForSelector('#apiDialog[open]');
  assert.equal(demo.length, 3);
  assert.equal(direct.length, 1);
  assert.deepEqual(errors, []);
  console.log(
    'PASS · sponsored tools, billing fallback, draft, PDF and history preserved, direct-key isolation, disabled demo',
  );
} finally {
  await browser.close();
  server.close();
}

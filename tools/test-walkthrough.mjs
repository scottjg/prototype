// Real board, Monaco and PDFs. Intercept the model requests before they leave the tab.
import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { preview } from './preview-pages.mjs';
import { sse } from './mock-stream.mjs';
import { readFile } from 'node:fs/promises';
const { server, url } = await preview();
// Same isolation headers as the sponsored demo, without a Pages service worker.
server.prependListener('request', (req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
});
const browser = process.argv.includes('--webkit')
  ? await webkit.launch()
  : await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.setDefaultTimeout(12000);
const errors = [],
  messages = [];
page.on('pageerror', (e) => errors.push(e.message));
const shot = async (name) => {
  if (process.env.CAPTURE)
    await page.screenshot({ path: process.env.CAPTURE + '/' + name + '.png' });
};
const click = (id) => page.click('#' + id),
  wait = (id) => page.waitForSelector('#' + id);
const draft = () => page.click('.guidePrompt:visible');
async function checkNav() {
  for (const [width, height] of [
    [1440, 900],
    [1100, 600],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width, height });
    assert(
      await page.evaluate(() => {
        const visible = (button) => {
          const rect = button.getBoundingClientRect();
          return (
            rect.top >= 0 &&
            rect.bottom <= innerHeight &&
            rect.right <= innerWidth &&
            [rect.top + 4, rect.bottom - 4].every((y) =>
              button.contains(document.elementFromPoint(rect.x + rect.width / 2, y)),
            )
          );
        };
        const page = document.querySelector('#guidePages section:not([hidden])');
        const copy = page.querySelector('.guideCopy');
        const buttons = [
          ...document.querySelectorAll('#guideNext, #guideBack, #guideToggle'),
          page.querySelector('.guidePrompt'),
        ];
        if (copy.clientHeight < 60 || !buttons.every(visible)) return false;
        copy.scrollTop = copy.scrollHeight;
        const pinned = buttons.every(visible);
        copy.scrollTop = 0;
        return pinned;
      }),
      'Obscured walkthrough controls at ' + width + ' × ' + height,
    );
  }
}
await page.route('**/api/demo', (r) =>
  r.fulfill({ json: { enabled: true, model: 'claude-opus-5-5', effort: 'medium' } }),
);
await page.route('**/api/messages', (r) => {
  messages.push(r.request().postDataJSON().at(-1).content);
  return r.fulfill({
    contentType: 'text/event-stream',
    body: sse([{ text: 'Example response. '.repeat(100) }]),
  });
});
try {
  await page.goto(url);
  await wait('run.on');
  await wait('demoNotice');
  await wait('build:enabled');
  await wait('walkthrough');
  await wait('simTab[aria-pressed=true]');
  await page.evaluate(() => document.fonts.ready);
  await checkNav();
  await shot('guide1');
  await click('aiClose');
  await click('askClaude');
  await page.click('[data-target=switch]');
  await wait('lamp.on');
  await page.click('[data-target=serialTab]');
  await wait('serialTab[aria-pressed=true]');
  await page.click('[data-target=sourceTab]');
  await wait('sourceTab[aria-pressed=true]');
  await draft();
  assert.match(await page.inputValue('#aiInput'), /second button/);
  assert.equal(messages.length, 0);
  await click('aiSend');
  await wait('guideContinue');
  await shot('guide-continue');
  await page.locator('#conversation').evaluate((el) => (el.scrollTop = 0));
  assert(
    await page.locator('#guideContinue').evaluate((button) => {
      const rect = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(rect.x + 10, rect.y + rect.height / 2));
    }),
    'Continue should stay visible when reading earlier messages',
  );
  assert.match(await page.innerText('#guideContinue'), /Step 2 of 3.*Design a case/s);
  await click('guideContinue');
  await wait('mechTab[aria-pressed=true]');
  await wait('barePanel');
  await checkNav();
  await shot('guide2');
  await draft();
  assert.match(await page.inputValue('#aiInput'), /case/);
  await click('aiSend');
  await wait('guideContinue');
  await click('guideContinue');
  await wait('simTab[aria-pressed=true]');
  await checkNav();
  await shot('guide3');
  await draft();
  await wait('pdfChip');
  await draft();
  await wait('aiSend:enabled');
  await page.waitForSelector('.guidePrompt:visible:enabled');
  assert.equal(await page.locator('#pdfList button').count(), 2);
  assert.equal(messages.length, 2);
  assert.equal(await page.locator('#pdfList span[title="SSD1306.pdf"]').count(), 1);
  assert.equal(
    await page.locator('#pdfList span[title="ER-OLEDM0.96-1_Series_Datasheet.pdf"]').count(),
    1,
  );
  await checkNav();
  await shot('guide-files');
  // Changing guide drafts must not send a previous step's attachments.
  await click('guideBack');
  await wait('barePanel');
  await draft();
  assert(await page.isHidden('#pdfChip'));
  await click('guideNext');
  await draft();
  await wait('pdfChip');
  assert.equal(await page.locator('#pdfList button').count(), 2);
  await click('aiSend');
  await wait('guideContinue');
  const docs = messages[2].filter((x) => x.type === 'document');
  assert.equal(docs.length, 2);
  assert.deepEqual(
    docs.map((d) => d.title),
    ['ER-OLEDM0.96-1_Series_Datasheet.pdf', 'SSD1306.pdf'],
  );
  for (const doc of docs)
    assert(
      Buffer.from(doc.source.data, 'base64').equals(await readFile('site/datasheets/' + doc.title)),
    );
  const oled = messages[2].find((x) => x.type === 'text').text;
  assert.match(oled, /draw a cow/i);
  assert.match(oled, /adapt it.*design a new two-piece case.*window over the screen/i);
  assert.equal(await page.innerText('#guideDestination'), 'Check the case in Mechanical');
  await click('guideContinue');
  await wait('mechTab[aria-pressed=true]');
  assert(await page.isHidden('#guideContinue'));
  await click('guideToggle');
  await wait('walkthrough');
  await click('guideNext');
  assert(await page.isHidden('#walkthrough'));
  assert.equal(await page.locator('#aiLog .human').count(), 3);
  await click('newChat');
  await wait('aiIntro');
  await click('guideToggle');
  await wait('simTab[aria-pressed=true]');
  // Reproduce a static preview without a demo account. No live API call.
  const key = 'sk-ant-test-credential-only';
  let calls = 0;
  await page.route('**/api/demo', (r) => r.fulfill({ status: 404, body: 'Not found' }));
  const replacement = 'sk-ant-replacement-test-only';
  await page.route('https://api.anthropic.com/**', (r) => {
    const content = r.request().postDataJSON().messages.at(-1).content;
    assert.deepEqual(
      content.filter((x) => x.type === 'document'),
      docs,
    );
    calls++;
    assert.equal(r.request().headers()['x-api-key'], calls <= 2 ? key : replacement);
    if (calls === 1)
      return r.fulfill({
        status: 400,
        json: {
          request_id: 'req_test',
          error: {
            message: 'Your credit balance is too low to access the Anthropic API. ' + key,
          },
        },
      });
    if (calls === 2)
      return r.fulfill({
        status: 429,
        json: { error: { details: { error_code: 'enforced_spend_limit_reached' } } },
      });
    if (calls === 3)
      return r.fulfill({
        status: 400,
        json: { error: { message: 'prompt is too long: 220000 tokens' } },
      });
    if (calls === 4)
      return r.fulfill({ status: 429, json: { error: { message: 'Too many requests' } } });
    return r.fulfill({
      contentType: 'text/event-stream',
      body: sse([{ text: 'Retry succeeded.' }]),
    });
  });
  await page.reload();
  await wait('run.on');
  await wait('aiStatus:has-text("Add a key")');
  await click('keySettings');
  await page.fill('#apiKey', key);
  await click('keySubmit');
  await page.click('.guideSteps button:last-child');
  await draft();
  await wait('pdfChip');
  const prompt = await page.inputValue('#aiInput');
  await click('aiSend');
  await wait('aiLog .issue:has-text("credit balance")');
  assert(await page.isHidden('#guideContinue'));
  const issue = await page.innerText('#aiLog .issue');
  assert.match(issue, /before any tools ran.*HTTP 400.*req_test/);
  assert(!issue.includes(key) && !issue.includes('password protection'));
  assert.equal(
    await page.getAttribute('#aiLog .issue a', 'href'),
    'https://platform.claude.com/spending/billing',
  );
  await wait('apiDialog[open] #keyBillingIssue');
  assert.equal(await page.innerText('#keyTitle'), 'Use a different API key?');
  assert.equal(await page.inputValue('#apiKey'), '');
  assert(await page.isHidden('#keyFallback'));
  assert.equal(
    await page.getAttribute('#keyBillingIssue a', 'href'),
    'https://platform.claude.com/spending/billing',
  );
  await click('keyCancel');
  assert.equal(calls, 1);
  await click('aiSend');
  await wait('apiDialog[open] #keyBillingIssue');
  await page.fill('#apiKey', replacement);
  await click('keySubmit');
  assert.equal(calls, 2);
  assert.equal(await page.inputValue('#aiInput'), prompt);
  assert.equal(await page.locator('#pdfList button').count(), 2);
  await click('aiSend');
  await wait('aiLog .issue:has-text("prompt is too long")');
  assert(await page.isHidden('#apiDialog'));
  await click('aiSend');
  await wait('aiLog .issue:has-text("rate limit")');
  assert(await page.isHidden('#apiDialog'));
  assert.equal(await page.locator('#aiLog .issue a').count(), 2);
  await click('aiSend');
  await wait('aiLog :text("Retry succeeded.")');
  await wait('guideContinue');
  assert.equal(calls, 5);
  assert(await page.isHidden('#pdfChip'));
  await click('mechTab');
  await wait('guideDestination:text-is("Finish guide")');
  await click('simTab');
  await wait('guideDestination:text-is("Check the case in Mechanical")');
  await click('mechTab');
  await wait('guideDestination:text-is("Finish guide")');
  await page.locator('#mechTab').evaluate((tab) => {
    tab.addEventListener('click', () => {
      throw Error('Guide reopened Mechanical');
    });
  });
  await click('guideContinue');
  assert(await page.isHidden('#guideContinue'));
  assert(await page.isVisible('#mechanical'));
  assert.deepEqual(errors, []);
  console.log(
    'PASS · interactive tour, real ESP32 LED pulse, tabs, editable prompts and both OLED PDFs, direct billing and context errors, retry',
  );
} finally {
  await browser.close();
  server.close();
}

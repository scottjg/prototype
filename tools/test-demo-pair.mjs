// Simulated model replies, real KiCad editors. Drop one preview-ready event
// to exercise recovery after schematic approval without another model turn.
import { chromium, webkit } from 'playwright';
import assert from 'node:assert/strict';
import { preview } from './preview-pages.mjs';
import { sse } from './mock-stream.mjs';
import { inferBoard } from '../site/kicad.mjs';
const { server, url } = await preview();
server.prependListener('request', (req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cache-Control', 'private, no-cache, must-revalidate');
});
const useWebKit = process.argv.includes('--webkit');
const browser = useWebKit ? await webkit.launch() : await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const script = `
  led("D3");button("SW4");resistor("R8","330");
  connect("GND","D3.1","SW4.2");
  connect("LED2",board.available[0].port,"R8.1");
  connect("LED2_A","R8.2","D3.2");
  connect("BUTTON2",board.available[1].port,"SW4.1");
`;
const replies = [
  { name: 'get_schematic', input: {} },
  {
    name: 'execute_schematic_script',
    input: {
      script,
      pcb: 'route',
      next_step:
        'Update the firmware to give the second button and LED the same behavior as the originals and verify both channels.',
    },
  },
  {
    text: 'Review these changes to add a second button and LED to your board. Once approved, I will route them and test the firmware.',
  },
];
let wasm = 0,
  requests = 0;
let resumeReply;
const approvalCheck = new Promise((resolve) => {
  resumeReply = resolve;
});
page.on('request', (req) => {
  if (req.url().endsWith('/kicad_editor.wasm')) wasm++;
});
await page.addInitScript((webKit) => {
  if (top !== window) {
    if (webKit && frameElement?.title === 'PCB update preview' && ++top.previews === 1) {
      // Fail one pthread instead of dropping the ready message in WebKit.
      let failed = false;
      window.Worker = class extends Worker {
        constructor(url, options) {
          if (!failed && options?.name === 'em-pthread') {
            failed = true;
            url = new URL('missing-pthread.js', location.href);
          }
          super(url, options);
        }
      };
    }
    return;
  }
  // Simulate an opaque browser worker load failure. Only the replacement
  // worker should receive the board, even though both editors are active.
  window.layoutStarts = [];
  window.layoutPosts = 0;
  window.Worker = class extends Worker {
    constructor(url, options) {
      const layout = options?.name === 'Layout';
      if (layout && window.layoutStarts.push(String(url)) <= (webKit ? 2 : 1))
        url = new URL('missing-layout-worker.mjs', location.href);
      super(url, options);
      this.layout = layout;
    }
    postMessage(...args) {
      if (this.layout) window.layoutPosts++;
      return super.postMessage(...args);
    }
  };
  window.previews = 0;
  window.addEventListener('message', (event) => {
    if (
      !webKit &&
      event.data?.type === 'pcb-ready' &&
      event.source.frameElement?.title === 'PCB update preview'
    ) {
      if (++window.previews === 1) event.stopImmediatePropagation();
    }
  });
}, useWebKit);
await page.route('**/api/demo', (route) =>
  route.fulfill({ json: { enabled: true, model: 'claude-opus-5-5', effort: 'medium' } }),
);
await page.route('**/api/messages', async (route) => {
  requests++;
  if (requests === 3) await approvalCheck;
  const result = route.request().postDataJSON().at(-1).content[0];
  if (result.is_error) errors.push(result.content[0].text);
  return route.fulfill({
    contentType: 'text/event-stream',
    body: sse([replies.shift() || { text: 'Ready.' }]),
  });
});
const click = (id) => page.click('#' + id),
  wait = (id) => page.waitForSelector('#' + id, { timeout: 70000 });
async function checkApproval() {
  for (const height of [560, 720]) {
    await page.setViewportSize({ width: 1280, height });
    for (const id of ['moveApply', 'moveDiscard']) {
      assert(
        await page.locator('#' + id).evaluate((button) => {
          const b = button.getBoundingClientRect();
          return (
            b.top >= 0 &&
            b.bottom <= innerHeight &&
            document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2) === button
          );
        }),
        id + ' is obscured at height ' + height,
      );
    }
  }
}
try {
  await page.goto(url);
  await wait('run.on');
  await wait('demoNotice');
  await page.click('.guidePrompt:visible');
  assert.match(await page.inputValue('#aiInput'), /second button and LED/);
  await click('aiSend');
  await wait('schBanner');
  try {
    assert(await page.isVisible('#aiStop'));
    assert(await page.isHidden('#moveReview'), 'Do not offer approval until Claude is done');
  } finally {
    resumeReply();
  }
  await wait('moveApply:enabled');
  await checkApproval();
  const before = await page
    .locator('#schFrame iframe')
    .last()
    .evaluate((el) => el.contentWindow.benchSheet.snapshot().source);
  await page.route('**/pcb-detour.mjs', (route) => route.abort());
  await click('moveApply');
  if (useWebKit) {
    await wait('retryPCB');
    assert.match(
      await page.innerText('#aiLog'),
      /layout sandbox could not initialize after two attempts/i,
    );
    assert.equal(await page.evaluate(() => window.layoutPosts), 0);
    assert.equal(await page.locator('#pcbFrame iframe:not([data-disposing])').count(), 0);
    await click('retryPCB');
  }
  await wait('pcbBanner');
  await wait('moveApply:enabled');
  await checkApproval();
  assert.equal(await page.evaluate(() => window.previews), useWebKit ? 3 : 2);
  const starts = await page.evaluate(() => window.layoutStarts);
  assert.equal(starts.length, useWebKit ? 3 : 2);
  assert.match(starts[0], /^blob:/);
  assert.match(starts[1], /pcb-layout-worker\.mjs\?retry=/);
  assert.equal(await page.evaluate(() => window.layoutPosts), 1);
  assert.equal(requests, 3, 'Retry must not repeat a model request');
  assert.equal(wasm, 1, 'All editors should share the compiled module');
  assert.equal(
    await page
      .locator('#schFrame iframe')
      .evaluate((el) => el.contentWindow.benchSheet.snapshot().source),
    before,
  );
  const pcb = () =>
    page
      .locator('#pcbFrame iframe:not([data-disposing])')
      .first()
      .evaluate((el) => el.contentWindow.benchPCB.snapshot(false));
  const editors = await page
    .locator('iframe[src*="kicad/index"]:not([data-disposing])')
    .evaluateAll((frames) =>
      frames.map((f) => {
        const pool = f.contentWindow.PThread;
        return [f.title, pool.unusedWorkers.length + Object.keys(pool.pthreads).length];
      }),
    );
  assert.deepEqual(editors, [
    ['KiCad schematic editor', 4],
    ['PCB update preview', 4],
  ]);
  assert(await page.isDisabled('#pcbExport'), 'Preview must stay uncommitted until approval');
  await click('moveApply');
  await wait('pcbFit:enabled');
  await wait('demoNotice');
  const updated = await pcb(),
    data = inferBoard(updated.source);
  assert.equal(updated.unrouted, 0);
  assert(data.controls.SW4 && data.devices.D3 && data.placements.R8);
  assert.notEqual(data.controls.SW4.gpio, data.devices.D3.pins[2].gpio);
  await page.locator('#aiStop').waitFor({ state: 'hidden' });
  assert.equal(requests, 4, 'Continue to firmware once after approving PCB');
  assert.deepEqual(errors, []);
  console.log(
    'PASS · visible approvals, PCB preview and layout worker recovery, one KiCad download, distinct button and LED GPIOs, zero unrouted',
  );
} finally {
  await browser.close();
  server.close();
}

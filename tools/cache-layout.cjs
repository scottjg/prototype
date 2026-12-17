// Run with the static server up. Use precisely the same WASM extraction as
// an uploaded file and cache the bundled layouts for fast initial load.
const { chromium } = require('playwright');
const { writeFileSync, readFileSync } = require('node:fs');
const { gzipSync } = require('node:zlib');
const { createHash } = require('node:crypto');
const { join } = require('node:path');
(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  try {
    const page = await browser.newPage();
    await page.goto(process.env.BENCH_URL || 'http://127.0.0.1:6092/');
    await page.waitForFunction(() => crossOriginIsolated);
    for (const name of [
      'Bench-01',
      'Bench-01-B',
      'Bench-01-display',
      'Bench-01-encoder-start',
      'Bench-01-encoder',
      'Bench-01-shift',
    ].filter((n) => !process.argv[2] || process.argv[2] === n)) {
      const base = join(__dirname, '../site/model', name);
      const source = readFileSync(base + '.kicad_pcb', 'utf8');
      const hash = createHash('sha256').update(source).digest('hex');
      const records = await page.evaluate(async (text) => {
        const { layoutFromFile } = await import('./pcb-editor.js');
        return layoutFromFile(text);
      }, source);
      if (!records[0].outline.length) throw Error('Missing outline in ' + name);
      const bytes = gzipSync(JSON.stringify({ hash, records }), { level: 9 });
      writeFileSync(base + '.layout.gz', bytes);
      console.log(name, records.length, 'geometry records,', bytes.length, 'bytes');
    }
  } finally {
    await browser.close();
  }
})();

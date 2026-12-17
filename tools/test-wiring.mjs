import { enterWorkspace } from './test-workspace.cjs';
// Run with node tools/test-wiring.mjs. Fixtures change pad assignments in
// memory only. They are netlist tests, not routed fabrication revisions.
import { readFileSync } from 'node:fs';
import { strict as assert } from 'node:assert';
import { inferBoard } from '../site/kicad.mjs';

const source = readFileSync(new URL('../site/model/Bench-01.kicad_pcb', import.meta.url), 'utf8');
const { SW1, D1, JP1 } = inferBoard(source).controls;
assert.deepEqual([SW1.gpio, D1.gpio, ...JP1.pins.map((p) => p.gpio)], [5, 17, 6, null, 7]);
assert.equal(D1.pad, '10');
assert.equal(D1.series, 'R1');
assert.equal(D1.active, 'high');
assert.deepEqual(SW1.center, [49, 20.25]);
assert.deepEqual(D1.center, [61, 20.25]);
assert.deepEqual(
  JP1.pins.map((p) => p.center),
  [
    [52.46, 7.6],
    [55, 7.6],
    [57.54, 7.6],
  ],
);

function wire(text, func, net) {
  const re = new RegExp('\\(net "[^"]+"\\)(\\s+\\(pinfunction "' + func + '"\\))');
  assert(re.test(text), 'Missing fixture pin ' + func);
  return text.replace(re, '(net "' + net + '")$1');
}
const moved = wire(wire(source, 'IO17_10', 'unconnected-(U1-IO17-Pad10)'), 'IO18_11', '/LED')
  .replace(/(pinfunction "IO18_11"\)\s+\(pintype ")bidirectional\+no_connect/, '$1bidirectional')
  .replace(/(pinfunction "IO17_10"\)\s+\(pintype ")bidirectional"/, '$1bidirectional+no_connect"');
assert.equal(inferBoard(moved).controls.D1.gpio, 18);
const swapped = wire(wire(source, 'IO6_6', '/PULSE'), 'IO7_7', '/HOLD');
assert.deepEqual(
  inferBoard(swapped).controls.JP1.pins.map((p) => p.gpio),
  [7, null, 6],
);
const renamed = source
  .replaceAll('/BUTTON', '/net 21')
  .replaceAll('/GND', '/net 22')
  .replaceAll('/HOLD', '/net 23')
  .replaceAll('/PULSE', '/net 24')
  .replaceAll('/LED', '/net 25')
  .replaceAll('"R1"', '"R88"')
  .replace('"IO17_10"', '"GPIO17"');
assert.equal(inferBoard(renamed).controls.D1.series, 'R88');
assert.equal(inferBoard(renamed).controls.D1.gpio, 17);
// References identify instances. The footprint and netlist determine their roles.
const relabeled = inferBoard(
  source.replaceAll('"SW1"', '"KEY8"').replaceAll('"D1"', '"LAMP7"').replaceAll('"JP1"', '"J9"'),
);
assert.deepEqual(Object.keys(relabeled.controls).sort(), ['J9', 'KEY8', 'LAMP7']);
assert.deepEqual(relabeled.controls.KEY8, { ...SW1, ref: 'KEY8' });
assert.deepEqual(relabeled.controls.LAMP7, { ...D1, ref: 'LAMP7' });
assert.deepEqual(relabeled.controls.J9, { ...JP1, ref: 'J9' });
assert.deepEqual(relabeled.devices.LAMP7, inferBoard(source).devices.D1);
const alternateButton = wire(wire(source, 'IO5_5', '/unused'), 'IO35_28', '/BUTTON');
assert.equal(inferBoard(alternateButton).controls.SW1.gpio, 35);
const invalid = wire(source, 'IO18_11', '/LED');
assert.throws(() => inferBoard(invalid), /unique MCU pad/);
assert.throws(() => inferBoard(wire(source, 'IO5_5', '/other')), /unique MCU pad/);
assert.throws(
  () =>
    inferBoard(source.replace(/\(net "\/GND"\)(\s+\(pinfunction "Pin_2_2")/, '(net "/+3V3")$1')),
  /center pin/,
);
assert.throws(() => inferBoard(source.slice(0, -30)), /complete KiCad/);
console.log(
  'PASS • actual PCB, pad rotation, renamed nets, GPIO reassignment, swapped bridges and rejection of invalid connections.',
);

if (process.argv.includes('--browser')) {
  const { createRequire } = await import('node:module');
  const { chromium } = createRequire(import.meta.url)('playwright');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 900 } });
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(String(error)));
    const q = (s) => page.locator(s);
    const wait = (s) => q(s).waitFor({ state: 'visible' });
    const click = (s) => q(s).click();
    async function upload(content) {
      await q('#pcbFile').setInputFiles({
        name: 'Bench-01-test.kicad_pcb',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from(content),
      });
    }
    const shot = async (name) => {
      if (process.env.CAPTURE)
        await page.screenshot({ path: process.env.CAPTURE + '/' + name + '.png' });
    };
    await page.goto(process.env.BENCH_URL || 'http://127.0.0.1:6092/');
    await wait('#run.on');
    await enterWorkspace(page);
    await wait('#device[data-view="3d"]');
    await wait('#build:enabled');
    await click('#wiring');
    await wait('#paths:has-text("GPIO 17")');
    await shot('wiring');
    await upload(invalid);
    await wait('#boardFeedback:has-text("Board unchanged")');
    await wait('#paths:has-text("GPIO 17")');
    await upload(relabeled.source);
    await wait('#switch[data-control="KEY8"]:enabled');
    await wait('#jumperName:has-text("J9")');
    await click('#switch');
    await wait('#lamp[data-control="LAMP7"].on');
    await click('#wiring');
    await click('#sampleBoard');
    await wait('#ledGPIO:has-text("GPIO 18")');
    await wait('#run.on');
    await click('#jpRight');
    await wait('#help:has-text("Toggle")');
    await click('#switch');
    await page.waitForFunction(() =>
      document.querySelector('#logs').textContent.includes('LED    ON'),
    );
    await wait('#input.high');
    assert.equal(await q('#output').textContent(), 'LOW');
    assert.equal(await q('#lamp').getAttribute('aria-label'), 'LED off');
    console.log('PASS • GPIO18 revision, old firmware reports LED ON over UART but D1 stays off.');
    const code = readFileSync(new URL('../site/main.c', import.meta.url), 'utf8').replace(
      'GPIO_NUM_17',
      'GPIO_NUM_18',
    );
    await q('#editor .view-line').first().click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText(code);
    await click('#build');
    await wait('#notice:not(.busy):not([hidden])');
    await wait('#run.on');
    await wait('#help:has-text("Toggle")');
    await click('#switch');
    await wait('#lamp.on');
    await wait('#output.high');
    await shot('rewired');
    console.log('PASS • rebuilt with GPIO_NUM_18, the actual D1 signal is HIGH.');
    await click('#wiring');
    await wait('#paths:has-text("U1.11")');
    await upload(swapped);
    await wait('#run.on');
    await wait('#leftGPIO:has-text("GPIO 7")');
    await click('#jpLeft');
    await wait('#help:has-text("Pulse")');
    await wait('#leftLevel:has-text("LOW")');
    await click('#wiring');
    await click('#originalBoard');
    await wait('#run.on');
    await wait('#help:has-text("Hold")');
    await wait('#ledGPIO:has-text("GPIO 17")');
    assert.deepEqual(errors, []);
    console.log(
      'PASS • swapped jumper nets change firmware behavior, restoring original wiring reverses it.',
    );
  } finally {
    await browser.close();
  }
}

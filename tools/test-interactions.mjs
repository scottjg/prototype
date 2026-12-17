// Change only the program or the netlist and verify the shared circuit responds.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { quickJS } from '../site/vendor/quickjs.js';
import { createGpioTimeline } from '../site/gpio-timeline.mjs';
import { createCircuit } from '../site/peripheral.mjs';
import { componentPackage, inferBoard } from '../site/kicad.mjs';
import { encodeModel, decodeModel, sampleDevices } from '../site/component.mjs';
const Q = await quickJS();
const source = readFileSync('site/model/Bench-01-encoder.kicad_pcb', 'utf8');
const original = inferBoard(source).devices;
for (const ref of ['D1', 'DS1', 'SW4']) {
  const spec = componentPackage(source, ref);
  assert.ok(spec.model.program.script);
  assert.deepEqual(decodeModel(encodeModel(spec), spec), spec.model);
}
const spec = componentPackage(source, 'SW4');
assert.equal(spec.pads.filter((p) => !p.number).length, 2);
const remap = source.replace('"IO4_4"', '"IO18_4"');
assert.equal(inferBoard(remap).devices.SW4.pins.A.gpio, 18);
assert.throws(() => inferBoard(source.replace('"IO4_4"', '"IO5_4"')), /Conflicting digital driver/);
const tick = createCircuit(Q, original);
tick();
const act = (action) => tick({ action: ['SW4', action] });
act('cw');
act('ccw');
let snap = tick({ until: 250000 });
assert.equal(snap.parts.SW4.state.position, 1);
assert.deepEqual(snap.gpio, [
  [4, 0, 50000],
  [15, 0, 100000],
  [4, 1, 150000],
  [15, 1, 200000],
]);
assert.equal(Math.abs(snap.parts.SW4.visuals.shaft.pose[1]), 15);
snap = tick({ until: 500000 });
assert.deepEqual(snap.gpio, [
  [15, 0, 300000],
  [4, 0, 350000],
  [15, 1, 400000],
  [4, 1, 450000],
]);
assert.equal(snap.parts.SW4.state.position, 0);
assert.deepEqual(act('click').gpio, [[16, 0, 500000]]);
assert.deepEqual(tick({ until: 620000 }).gpio, [[16, 1, 620000]]);
// Force a click release and two quadrature transitions into one late batch.
// The polling firmware must still see 11 → 10 → 00 → 01 → 11.
const burst = createCircuit(Q, original);
burst();
burst({ action: ['SW4', 'click'] });
burst({ until: 90000, action: ['SW4', 'ccw'] });
const timeline = createGpioTimeline(240e6);
let cycle = 240e6;
const delivered = [];
const drive = (pin, level) => delivered.push([pin, level, cycle]);
function feed(snapshot) {
  timeline.enqueue(snapshot.gpio, cycle, snapshot.timersPending);
  timeline.deliver(cycle, drive);
}
function runNext() {
  const step = timeline.slice(cycle, 240e6);
  assert.ok(step > 0);
  cycle += step;
  timeline.deliver(cycle, drive);
}
feed(burst({ until: 200000 }));
assert.deepEqual(delivered, [[16, 1, 240e6]]);
assert.equal(timeline.slice(cycle, 1000), 1000);
runNext();
runNext();
feed(burst({ until: 340000 }));
runNext();
runNext();
assert.deepEqual(delivered, [
  [16, 1, 240e6],
  [15, 0, 244800000],
  [4, 0, 256800000],
  [15, 1, 268800000],
  [4, 1, 280800000],
]);
// An independent interaction starts now. Same-time outputs stay simultaneous.
feed({
  gpio: [
    [4, 0, 350000],
    [15, 0, 350000],
  ],
  timersPending: false,
});
assert.deepEqual(delivered.slice(-2), [
  [4, 0, cycle],
  [15, 0, cycle],
]);
const high = { edges: [[700000000, 17, 1]] };
assert.deepEqual(sampleDevices(original, tick(high)).D1.lit, ['LED']);
const changed = structuredClone(original);
changed.D1.program.script = "emit('LED',false)";
assert.deepEqual(sampleDevices(changed, createCircuit(Q, changed)(high)).D1.lit, []);
assert.throws(
  () => createCircuit(Q, { D1: { ...changed.D1, lights: [] } }),
  /Invalid peripheral effect/,
);
console.log('PASS · program replacement, encoder actions, physical pin mapping and conflicts');

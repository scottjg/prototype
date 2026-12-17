// Exercise the same QuickJS runtime and graph used in the browser worker.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { quickJS } from '../site/vendor/quickjs.js';
import { createCircuit, createProgram } from '../site/peripheral.mjs';
import { inferBoard, componentPackage } from '../site/kicad.mjs';
import { sampleDevices, validateModel } from '../site/component.mjs';

const Q = await quickJS();
const source = readFileSync('site/model/Bench-01-shift.kicad_pcb', 'utf8');
const { devices, placements } = inferBoard(source);
const { U3, DS1 } = devices;
assert.equal(DS1.pins['7'].driver, 'U3');
assert.equal(DS1.pins['7'].series, 'R8');
assert.deepEqual(
  [14, 11, 12].map((n) => U3.pins[n].gpio),
  [9, 10, 11],
);
const model = placements.U3.body.model;
assert.throws(
  () =>
    validateModel(
      { ...model, program: { ...model.program, outputs: ['14'] } },
      componentPackage(source, 'U3'),
    ),
  /distinct/,
);

// Rewire OE and clear in memory for the two functions tied to rails on the PCB.
const ic = structuredClone(U3);
ic.pins['13'] = { gpio: 4 };
ic.pins['10'] = { gpio: 6 };
const run = createCircuit(Q, { DS1, U3: ic });
let time = 0;
const send = (...values) => run({ edges: values.map(([pin, v]) => [++time, pin, v]) });
const clock = (pin) => [
  [pin, 1],
  [pin, 0],
];
send([6, 1]);
for (const bit of '11000000') send([9, +bit], ...clock(10));
let snap = send();
assert.deepEqual(snap.parts.U3.state, { shift: 192, latch: 0 });
assert.equal(snap.parts.U3.levels['9'], 1);
snap = send(...clock(11));
assert.equal(sampleDevices(devices, snap).DS1.lit.sort().join(''), 'ABCDEF');
snap = send([4, 1]);
assert.equal(snap.parts.U3.levels['9'], 1);
assert.equal(sampleDevices(devices, snap).DS1.unknown.length, 8);
snap = send([6, 0], [9, 1], ...clock(10), [4, 0]);
assert.deepEqual(snap.parts.U3.state, { shift: 0, latch: 192 });
assert.equal(snap.parts.U3.levels['9'], 0);
assert.equal(sampleDevices(devices, snap).DS1.lit.sort().join(''), 'ABCDEF');

// A different pair of programs share a net, timer and user action.
const pulse = {
  shapes: [],
  pins: { out: { wire: 'W' } },
  program: {
    inputs: [],
    outputs: ['out'],
    events: ['tap'],
    script: "drive('out',0);onInteraction('tap',()=>{drive('out',1);after(25,()=>drive('out',0))})",
  },
};
const receiver = {
  shapes: ['lamp'],
  pins: { in: { wire: 'W' }, out: { gpio: 18 } },
  program: {
    inputs: ['in'],
    outputs: ['out'],
    script:
      "state.edges=0;onChange('in',v=>{state.edges++;state.t=now();drive('out',v);draw([String(v)]);setMaterial('lamp',v?'#abcdef':'#000000');setTransform('lamp',[0,0,v],90)})",
  },
};
const tick = createCircuit(Q, { receiver, pulse });
assert.deepEqual(tick().gpio, [[18, 0, 0]]);
assert.deepEqual(tick({ action: ['pulse', 'tap'], until: 5 }).gpio, [[18, 1, 5]]);
assert.equal(tick({ until: 29 }).parts.receiver.visuals.lamp.color, '#abcdef');
snap = tick({ until: 30 });
assert.deepEqual(snap.parts.receiver.state, { edges: 3, t: 30 });
assert.deepEqual(snap.parts.receiver.pixels, ['0']);
assert.deepEqual(snap.parts.receiver.visuals.lamp.pose, [[0, 0, 0], 90]);
assert.deepEqual(snap.gpio, [[18, 0, 30]]);

// Backwards-compatible and named screens, including validation of the face.
const display = {
  shapes: ['face', 'power'],
  lights: ['power'],
  pins: { n: { gpio: 12, pullup: 'R8' } },
  program: {
    inputs: ['n'],
    outputs: [],
    script: `
    function paint(){draw('face',[read('n')?'10':'01'])}
    paint();onChange('n',paint);`,
  },
};
const frame = createCircuit(Q, { display });
let pixels = frame().parts.display;
assert.equal(pixels.screen, 'face');
assert.deepEqual(pixels.pixels, ['10']);
assert.deepEqual(frame({ edges: [[20, 12, 0]] }).parts.display.pixels, ['01']);
assert.deepEqual(frame({ edges: [[21, 12, null]] }).parts.display.pixels, ['10']);
assert.throws(
  () =>
    createCircuit(Q, {
      display: { ...display, program: { ...display.program, script: "draw('missing',['1'])" } },
    }),
  /Invalid peripheral effect/,
);
const openDriver = {
  ...pulse,
  pins: { out: { wire: 'W', pullup: 'R8' } },
  program: {
    ...pulse.program,
    script: "drive('out',0);onInteraction('tap',()=>drive('out',null))",
  },
};
const pulled = createCircuit(Q, { receiver, openDriver });
assert.equal(pulled().parts.receiver.levels.in, 0);
const released = pulled({ action: ['openDriver', 'tap'] });
assert.equal(released.parts.openDriver.levels.out, null);
assert.equal(released.parts.receiver.levels.in, 1);
assert.equal(
  sampleDevices(
    { display: { ...display, lights: ['face'] } },
    { parts: { display: { pixels: ['1'] } } },
  ).display.screen,
  'face',
);

const test = (script) => createProgram(Q, { inputs: [], outputs: ['1'], script }, {}, []);
test(
  "if(typeof fetch!=='undefined'||typeof document!=='undefined'||typeof postMessage!=='undefined'||typeof localStorage!=='undefined')throw Error('Unexpected host access')",
);
assert.throws(() => test("drive('2',1)"), /Undeclared pin/);
assert.throws(() => test("drive('1',5)"), /Invalid peripheral effect/);
assert.throws(() => test("draw(['12'])"), /Invalid peripheral effect/);
assert.throws(() => test('after(0,()=>{})'), /Invalid peripheral effect/);
assert.throws(() => test("state.s='x'.repeat(5000)"), /limit/);
assert.throws(() => test('while(true){}'), /time limit|interrupted/);
assert.throws(
  () =>
    createCircuit(Q, {
      loop: {
        ...receiver,
        pins: { in: { wire: 'W' }, out: { wire: 'W' } },
        program: {
          ...receiver.program,
          script: "onChange('in',v=>drive('out',1-v));drive('out',0)",
        },
      },
    }),
  /event limit/,
);
console.log(
  'PASS · shift, latch, clear, high impedance, cascade, timers, interactions, component wiring and sandbox limits',
);

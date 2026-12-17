import { evaluate } from './quickjs-eval.mjs';
import { quickJS } from './vendor/quickjs.js';
import manifold from './vendor/manifold.js';
import { guestProgram } from './cad-guest.mjs';

function requireThat(ok, message = 'Invalid CAD operation.') {
  if (!ok) throw Error(message);
}
function number(x, min = -500, max = 500) {
  requireThat(
    Number.isFinite(x) && x >= min && x <= max,
    'Expected a number between ' + min + ' and ' + max + '.',
  );
  return x;
}
function int(x, min, max) {
  requireThat(Number.isInteger(x), 'Expected an integer.');
  return number(x, min, max);
}
const length = (x) => number(x, 0.01, 500);
function points(list, d) {
  requireThat(
    Array.isArray(list) && list.length >= d + 1 && list.length <= 256,
    'Use a profile with ' + (d + 1) + ' to 256 points.',
  );
  for (const pt of list) {
    requireThat(Array.isArray(pt) && pt.length === d, 'Expected ' + d + ' coordinates per point.');
    pt.forEach((x) => number(x));
  }
  return list;
}

// Only this switch invokes Manifold. No dynamic method names, JS callbacks,
// host objects or raw WASM pointers are accepted from a script.
function build(M, plan, board) {
  requireThat(Array.isArray(plan) && plan.length === 2);
  const [ops, output] = plan;
  requireThat(
    Array.isArray(ops) &&
      ops.length <= 800 &&
      Array.isArray(output) &&
      output.length >= 1 &&
      output.length <= 8,
    'Return 1 to 8 named parts.',
  );
  const names = new Set();
  for (const entry of output) {
    requireThat(
      Array.isArray(entry) &&
        entry.length === 2 &&
        typeof entry[0] === 'string' &&
        /^[a-zA-Z][a-zA-Z0-9_-]{0,30}$/.test(entry[0]) &&
        !names.has(entry[0]) &&
        !Object.hasOwn(Object.prototype, entry[0]),
      'Use unique, short part names without spaces.',
    );
    names.add(entry[0]);
  }
  const values = [];
  const ref = (i) => values[int(i, 0, values.length - 1)];
  function operation(command) {
    requireThat(Array.isArray(command) && command.length <= 257);
    const [op, ...a] = command;
    const [x, y, z, w, t] = a;
    const size = (n) => requireThat(a.length === n, 'Wrong number of arguments.');
    switch (op) {
      case 'box':
        size(3);
        return M.cube(a.map(length), true);
      case 'cylinder':
        size(4);
        return M.cylinder(length(y), length(x), number(w, 0), int(z, 3, 128), true);
      case 'sphere':
        size(2);
        return M.sphere(length(x), int(y, 4, 80));
      case 'roundedBox': {
        size(4);
        a.forEach(length);
        requireThat(2 * w <= Math.min(x, y), 'Corner radius is too large.');
        const c = M.cylinder(z, w, w, 40, true);
        return M.hull(
          [-1, 1].flatMap((i) =>
            [-1, 1].map((j) => c.translate(i * (x / 2 - w), j * (y / 2 - w), 0)),
          ),
        );
      }
      case 'slot': {
        size(3);
        a.forEach(length);
        const r = Math.min(x, y) / 2,
          dx = x / 2 - r,
          dy = y / 2 - r;
        const cap = M.cylinder(z, r, r, 32, true);
        return M.hull([cap.translate(-dx, -dy, 0), cap.translate(dx, dy, 0)]);
      }
      case 'hullPoints':
        size(1);
        return M.hull(points(x, 3));
      case 'extrude':
        size(5);
        points(x, 2);
        int(w, 1, 64);
        requireThat(x.length * w <= 4096, 'Extrusion too complex.');
        return M.extrude([x], length(y), w - 1, number(z, -720, 720), number(t, 0, 10));
      case 'revolve':
        size(3);
        points(x, 2);
        int(y, 3, 128);
        requireThat(x.length * y <= 8192, 'Revolution too complex.');
        return M.revolve([x], y, number(z, 0.1, 360));
      case 'translate':
        size(4);
        return ref(x).translate(a.slice(1).map((v) => number(v)));
      case 'rotate':
        size(4);
        return ref(x).rotate(a.slice(1).map((v) => number(v, -3600, 3600)));
      case 'scale':
        size(4);
        return ref(x).scale(a.slice(1).map((v) => number(v, 0.001, 100)));
      case 'mirror':
        size(4);
        requireThat(Math.hypot(...a.slice(1).map((v) => number(v))) > 0.001);
        return ref(x).mirror([y, z, w]);
      case 'union':
      case 'subtract':
      case 'intersect':
      case 'hull': {
        requireThat(a.length > 0, 'Missing solid.');
        const args = a.map(ref);
        requireThat(
          args.reduce((n, s) => n + s.numTri(), 0) <= 160000,
          'Too many triangles in one operation.',
        );
        if (op === 'hull') return M.hull(args);
        if (a.length === 1) return args[0];
        if (op === 'union') return M.union(args);
        if (op === 'intersect') return M.intersection(args);
        return M.difference(args);
      }
      default:
        throw Error('Unknown CAD instruction.');
    }
  }
  let cost = 0;
  for (const [index, cmd] of ops.entries()) {
    try {
      const s = operation(cmd);
      requireThat(s.status() === 'NoError', 'Invalid solid.');
      cost += s.numTri();
      requireThat(
        s.numTri() <= 100000 && cost <= 1600000,
        'CAD complexity limit reached. Batch cuts or reduce resolution.',
      );
      if (!s.isEmpty()) {
        const { min, max } = s.boundingBox();
        [...min, ...max].forEach((v) => number(v, -1000, 1000));
      }
      values.push(s);
    } catch (e) {
      throw Error('Operation ' + (index + 1) + ': ' + e.message);
    }
  }

  const solids = {},
    warnings = [],
    checks = [],
    shapes = output.map(([, i]) => ref(i));
  let total = 0;
  const low = [Infinity, Infinity, Infinity],
    high = low.map((n) => -n);
  const round = (x) => +x.toFixed(4);
  const pcb = M.extrude([board.outline], board.thickness);
  const holes = board.holes.map((h) =>
    M.cylinder(board.thickness + 2, h.diameter / 2, h.diameter / 2, 40).translate(...h.center, -1),
  );
  const substrate = holes.length ? M.difference([pcb, ...holes]) : pcb;
  requireThat(
    substrate.status() === 'NoError' && !substrate.isEmpty(),
    'Cannot measure board outline.',
  );
  const targets = [['PCB', substrate]];
  for (const [key, [a, b]] of Object.entries(board.boxes)) {
    if (b.every((v, i) => v > a[i]))
      targets.push([key, M.cube(b.map((v, i) => v - a[i])).translate(a)]);
  }
  function compare(part, s, target, other, kind) {
    const gap = s.minGap(other, 2000);
    const overlap = gap < 0.0001 ? Math.max(0, s.intersect(other).volume()) : 0;
    requireThat(
      Number.isFinite(gap) && Number.isFinite(overlap),
      'Measurement failed for ' + part + ' and ' + target,
    );
    checks.push({ part, target, kind, gap: round(gap), overlap: round(overlap) });
    if (overlap > 0.001)
      warnings.push(part + ' intersects ' + target + ' · ' + round(overlap) + ' mm³');
  }
  for (const [i, s] of shapes.entries()) {
    const name = output[i][0];
    total += s.numTri();
    requireThat(total <= 120000, 'Output exceeds 120,000 triangles.');
    requireThat(!s.isEmpty() && s.volume() > 0.001, 'Empty ' + name + '.');
    const { min, max } = s.boundingBox();
    for (let k = 0; k < 3; k++) {
      low[k] = Math.min(low[k], number(min[k]));
      high[k] = Math.max(high[k], number(max[k]));
    }
    const { vertProperties: vertices, triVerts: indices } = s.mirror([0, 1, 0]).getMesh();
    requireThat(
      vertices.every(Number.isFinite) && indices.every((v) => v < vertices.length / 3),
      'Invalid mesh.',
    );
    solids[name] = { vertices, indices, volume: s.volume(), min, max };
    if (s.decompose().length > 1) warnings.push(name + ' contains separate solids');
    for (const [key, target] of targets) compare(name, s, key, target, 'board');
    for (let j = 0; j < i; j++) compare(name, s, output[j][0], shapes[j], 'part');
  }
  return { solids, warnings, checks, low, high, triangles: total, operations: ops.length };
}

self.onmessage = async ({ data: { program, board, actual = board } }) => {
  try {
    const Q = await quickJS();
    const plan = evaluate(Q, guestProgram, program.script, { board, params: program.params });
    const kernel = await manifold({
      locateFile: () => new URL('./vendor/manifold-cad.wasm', import.meta.url).href,
    });
    kernel.setup();
    const result = build(kernel.Manifold, plan, actual);
    const transfer = Object.values(result.solids).flatMap((s) => [
      s.vertices.buffer,
      s.indices.buffer,
    ]);
    self.postMessage(result, transfer);
  } catch (err) {
    self.postMessage({ error: String(err.message || err).slice(0, 450) });
  }
};

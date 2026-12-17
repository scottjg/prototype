// Search the two outer copper layers. A third mask reserves drill sites
// independently of trace clearance, even over pads on the same net.
import { detour, routingGrid } from './pcb-detour.mjs';
import { inside } from './pcb-placement.mjs';
import { gap, polyGap } from './pcb-routing.mjs';

const layers = ['F.Cu', 'B.Cu'],
  F = 1,
  B = 2,
  VIA = 4;
const width = 0.2,
  diameter = 0.6,
  drill = 0.3,
  clearance = 0.2;
const round = (v) => Math.round(v * 1e6) / 1e6;
const distance = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1]);

function obstacles(grid, board, pads, copper, net) {
  const { mark, block, obstacle } = grid;
  for (const pad of pads)
    for (const [i, side] of ['F', 'B'].entries()) {
      for (const { outline } of pad.polygons[side] || []) {
        const xs = outline.map((p) => p[0]),
          ys = outline.map((p) => p[1]);
        const box = (r) =>
          block(Math.min(...xs) - r, Math.min(...ys) - r, Math.max(...xs) + r, Math.max(...ys) + r);
        mark(VIA);
        box(diameter / 2 + clearance + 0.01);
        if (pad.net !== net) {
          mark(1 << i);
          box(width / 2 + clearance + 0.01);
        }
      }
    }
  for (const { start, end, width: w, layer } of copper.tracks) {
    mark(VIA);
    obstacle(start, end, (w + diameter) / 2 + clearance + 0.02);
    if (layers.includes(layer)) {
      mark(layer === layers[0] ? F : B);
      obstacle(start, end, (w + width) / 2 + clearance + 0.02);
    }
  }
  for (const { pos, diameter: d } of copper.vias) {
    mark(VIA);
    obstacle(pos, pos, (d + diameter) / 2 + clearance + 0.02);
    mark(F | B);
    obstacle(pos, pos, (d + width) / 2 + clearance + 0.02);
  }
  for (const ring of [board.ring, ...board.holes, ...copper.keepouts]) {
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % ring.length];
      mark(VIA);
      obstacle(p, q, diameter / 2 + 0.32);
      mark(F | B);
      obstacle(p, q, width / 2 + 0.32);
    });
  }
}

// Dijkstra with integer distance buckets. Each grid point has two states.
// A via costs about 5 mm of travel. Prefer long runs over many small bends.
function search({ n, w, mask, index }, p, q) {
  const start = index(p.pos),
    end = index(q.pos);
  const parent = new Int32Array(2 * n),
    cost = new Int32Array(2 * n).fill(0x7fffffff);
  const buckets = [];
  function offer(to, from, d) {
    if (cost[to] <= d) return;
    cost[to] = d;
    parent[to] = from;
    (buckets[d] ??= []).push(to);
  }
  if (p.escape) {
    if (!(mask[start] & B)) offer(start + n, start + n, 0);
  } else if (!(mask[start] & F)) offer(start, start, 0);
  if (p.type === 'tht' && p.polygons.B?.length && !(mask[start] & B))
    offer(n + start, n + start, 0);
  const dirs = [1, -1, w, -w];
  for (let d = 0; d < buckets.length; d++) {
    if (!buckets[d]) continue;
    for (const i of buckets[d]) {
      if (cost[i] !== d) continue;
      const k = i % n,
        back = i >= n;
      if (k === end && (q.escape ? back : !back || (q.type === 'tht' && q.polygons.B?.length))) {
        const path = [i];
        for (let step = i; parent[step] !== step; step = parent[step]) path.push(parent[step]);
        return path.reverse();
      }
      const prev = i - parent[i];
      for (const dir of dirs) {
        const next = k + dir;
        if (
          next < 0 ||
          next >= n ||
          mask[next] & (back ? B : F) ||
          (dir === 1 && next % w === 0) ||
          (dir === -1 && k % w === 0)
        )
          continue;
        const bend = prev && Math.abs(prev) !== n && prev !== dir;
        offer(i + dir, i, d + 10 + (bend ? 22 : 0));
      }
      if (!mask[k]) offer(back ? k : k + n, i, d + 300);
    }
  }
}

function compact({ point, n }, path, net) {
  const points = [point(path[0] % n).map(round)],
    vias = [],
    sides = [];
  let length = 0;
  for (let i = 1; i < path.length; i++) {
    const step = path[i] - path[i - 1];
    if (Math.abs(step) === n) {
      vias.push({ net, pos: points.at(-1), diameter, drill });
    } else if (path[i + 1] - path[i] !== step) {
      const end = point(path[i] % n).map(round);
      length += distance(points.at(-1), end);
      points.push(end);
      sides.push(layers[Number(path[i] >= n)]);
    }
  }
  return { net, width, points, layers: sides, vias, length: round(length) };
}

function segments(route) {
  return route.points.slice(1).map((end, i) => ({
    start: route.points[i],
    end,
    net: route.net,
    width: route.width,
    layer: route.layers?.[i] ?? 'F.Cu',
  }));
}

// Validate continuous geometry after rounding to KiCad's file precision.
// Through-vias must clear both sides, every existing track and all holes.
function clearanceTest(board, pads, copper, net) {
  return function clear(a, b, layer, radius) {
    if (
      !inside(a, board.ring) ||
      board.ring.some(
        (pt, i) => gap(a, b, pt, board.ring[(i + 1) % board.ring.length]) < radius + 0.3,
      )
    )
      return false;
    const min = radius + clearance;
    if ([...board.holes, ...copper.keepouts].some((r) => polyGap(a, b, r) < min)) return false;
    for (const pad of pads) {
      if (layer && pad.net === net) continue;
      for (const side of layer ? [layer[0]] : ['F', 'B'])
        for (const shape of pad.polygons[side] || [])
          if (polyGap(a, b, shape.outline) < min) return false;
    }
    return (
      !copper.tracks.some(
        (t) => (!layer || t.layer === layer) && gap(a, b, t.start, t.end) < min + t.width / 2,
      ) && !copper.vias.some((v) => gap(a, b, v.pos, v.pos) < min + v.diameter / 2)
    );
  };
}

function valid(clear, route, p, q) {
  const { points, vias } = route;
  if (distance(points[0], p.pos) > 1e-6 || distance(points.at(-1), q.pos) > 1e-6) return false;
  for (const [i, { pos, diameter: d }] of vias.entries()) {
    if (
      !clear(pos, pos, null, d / 2) ||
      vias.slice(0, i).some((v) => distance(v.pos, pos) < (d + v.diameter) / 2 + clearance)
    )
      return false;
  }
  return segments(route).every(
    ({ start, end, layer }) => distance(start, end) >= 0.05 && clear(start, end, layer, width / 2),
  );
}

// A tight gap between two rounded SMD lands may be narrower than a
// grid step. Search along the bisector for a legal through-via and a
// short front stub. Use Bench's 0.55 mm minimum and a 0.25 mm drill.
function escapePad(p, pads, clear) {
  if (p.type !== 'smd') return;
  const radius = 0.275;
  for (const neighbor of pads) {
    const d = distance(p.pos, neighbor.pos);
    if (d < 1 || d > 2.5 || !neighbor.polygons.F?.length) continue;
    const axis = p.pos[0] === neighbor.pos[0] ? 1 : p.pos[1] === neighbor.pos[1] ? 0 : -1;
    if (axis === -1) continue;
    const mid = p.pos.slice();
    mid[axis] = round((neighbor.pos[axis] + p.pos[axis]) / 2);
    if (!clear(p.pos, mid, 'F.Cu', width / 2)) continue;
    for (let i = 0; i <= 240; i++) {
      const pos = mid.slice();
      pos[1 - axis] = round(mid[1 - axis] + (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 0.01);
      if (i && i < 9) continue;
      if (clear(pos, pos, null, radius) && clear(mid, pos, 'F.Cu', width / 2))
        return { pos, escape: i ? [p.pos, mid] : [p.pos] };
    }
  }
}

// Try a direct front-layer trace to the nearer leg and across the switch.
export function connectSwitch(board, parts, copper, net, p, q, repeat, straight) {
  if (q.pos[0] !== repeat.pos[0] && q.pos[1] !== repeat.pos[1]) return;
  const points = detour(board, parts, copper, net, p.pos, q.pos, straight);
  if (!points) return;
  points.push(repeat.pos);
  const clear = clearanceTest(
    board,
    parts.flatMap((f) => f.pads),
    copper,
    net,
  );
  const path = { net, width, points, vias: [], layers: points.slice(1).map(() => 'F.Cu') };
  if (!valid(clear, path, p, repeat)) return;
  path.length = round(segments(path).reduce((sum, s) => sum + distance(s.start, s.end), 0));
  return path;
}

export function connect(board, pads, copper, { net, p, q, repeat }, pitch, tight) {
  const clear = clearanceTest(board, pads, copper, net);
  function tryPair(start, end) {
    const grid = routingGrid(board, start.pos, end.pos, pitch, 7, 80000);
    if (!grid) return;
    obstacles(grid, board, pads, copper, net);
    const path = search(grid, start, end);
    if (!path) return;
    const route = compact(grid, path, net);
    for (const pad of [start, end])
      if (pad.escape) {
        route.vias.push({ net, pos: pad.pos, diameter: 0.55, drill: 0.25 });
        const sides = pad.escape.map(() => 'F.Cu');
        if (pad === start) {
          route.points.unshift(...pad.escape);
          route.layers.unshift(...sides);
        } else {
          route.points.push(...pad.escape.slice().reverse());
          route.layers.push(...sides);
        }
        route.length = round(
          route.length +
            pad.escape.reduce((sum, a, i) => sum + distance(a, pad.escape[i + 1] || pad.pos), 0),
        );
      }
    // A four-legged pushbutton needs a physical bridge between its two
    // signal pads. Either through-hole can terminate the incoming trace.
    if (repeat) {
      if (q.pos[0] !== repeat.pos[0] && q.pos[1] !== repeat.pos[1]) return;
      const layer = layers.find((side) => clear(q.pos, repeat.pos, side, width / 2));
      if (!layer) return;
      route.points.push(repeat.pos);
      route.layers.push(layer);
      route.length = round(route.length + distance(q.pos, repeat.pos));
    }
    if (valid(clear, route, p, repeat || q)) return route;
  }
  if (!tight) return tryPair(p, q);
  const a = escapePad(p, pads, clear);
  const first = a && tryPair(a, q);
  if (first) return first;
  const b = escapePad(q, pads, clear);
  if (b) return tryPair(p, b) || (a && tryPair(a, b));
}

export function finishLayers(board, parts, initial, front, jobs) {
  if (!jobs.length || initial.zones.some((z) => z.layer === 'B.Cu')) return [];
  const pads = parts.flatMap((f) => f.pads);
  const tracks = initial.tracks.concat(front.flatMap(segments));
  let best = [];
  const hard = new Set();
  for (const pitch of [0.18, 0.14, 0.16]) {
    const priority = jobs.slice().sort((a, b) => hard.has(b.net) - hard.has(a.net));
    for (const order of [priority, [...priority].reverse()]) {
      const copper = { ...initial, tracks: tracks.slice(), vias: initial.vias.slice() },
        routes = [];
      for (const job of order) {
        const route =
          connect(board, pads, copper, job, pitch, false) ||
          connect(board, pads, copper, job, pitch, true);
        if (!route) {
          hard.add(job.net);
          continue;
        }
        routes.push(route);
        copper.tracks.push(...segments(route));
        copper.vias.push(...route.vias);
      }
      if (routes.length > best.length) best = routes;
      if (best.length === jobs.length) return best;
    }
  }
  return best;
}

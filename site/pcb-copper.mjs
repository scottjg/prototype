// Guest code only emits requests. Resolve nets and validate geometry against
// the original worker snapshot, never against mutable guest objects.
import { connect } from './pcb-multilayer.mjs';
import { gap, polyGap } from './pcb-routing.mjs';
import { inside } from './pcb-placement.mjs';
import { parse, readCopper } from './kicad.mjs';

const check = (ok, msg) => {
  if (!ok) throw Error(msg);
};
const round = (n) => Math.round(n * 1e6) / 1e6;
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const segment = (t, a, b) => gap(a, b, t.start, t.end);
const sides = ['F.Cu', 'B.Cu'];
function point(p) {
  check(
    Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(v) && Math.abs(v) < 2000),
    'Expected [x,y] in absolute mm.',
  );
  return p.map(round);
}
function collision(board, copper, net, a, b, layer, radius) {
  const min = radius + 0.2 - 1e-6;
  if (
    !inside(a, board.ring) ||
    board.ring.some(
      (p, i) => gap(a, b, p, board.ring[(i + 1) % board.ring.length]) < radius + 0.3 - 1e-6,
    )
  )
    return 'board edge';
  for (const hole of [...board.holes, ...copper.keepouts])
    if (polyGap(a, b, hole) < min) return 'cutout or keepout';
  for (const p of board.pads) {
    if (layer && p.net === net) continue;
    for (const side of layer ? [layer[0]] : ['F', 'B'])
      for (const poly of p.polygons[side] || [])
        if (polyGap(a, b, poly.outline) < min) return p.ref + '.' + p.number + ' at ' + p.pos;
  }
  for (const t of copper.tracks)
    if (t.net !== net && (!layer || layer === t.layer) && segment(t, a, b) < min + t.width / 2)
      return t.net + ' ' + t.layer + ' track ' + t.start + ' to ' + t.end;
  for (const v of copper.vias)
    if ((!layer || v.net !== net) && gap(a, b, v.pos, v.pos) < min + v.diameter / 2)
      return v.net + ' via at ' + v.pos;
}
export function planCopper(board, ops) {
  const { pads, copper: base } = board;
  check(
    !base.arcs && !base.zones.some((z) => !z.layer || z.keepout || sides.includes(z.layer)),
    'Additive routing requires straight tracks and inner-layer planes only.',
  );
  check(Array.isArray(ops) && ops.length <= 128, 'Limit to 128 copper operations.');
  const copper = { ...base, tracks: base.tracks.slice(), vias: base.vias.slice() };
  const paths = [];
  let steps = 0,
    searches = 0;
  for (const [index, op] of ops.entries()) {
    check(Array.isArray(op), 'Invalid copper request.');
    const [kind, net, a, b, w] = op;
    const label = 'Operation ' + (index + 1) + ' (' + net + '): ';
    check(
      typeof net === 'string' &&
        net &&
        !net.startsWith('unconnected-') &&
        pads.some((p) => p.net === net),
      label + 'use an exact connected pad net name.',
    );
    const padAt = (pos) => {
      const at = point(pos);
      const pad = pads.find((p) => p.net === net && distance(p.pos, at) < 1e-5);
      check(pad, label + 'no matching pad at ' + at);
      return pad;
    };
    function add(points, layers, vias, width = 0.2) {
      let length = 0;
      for (const v of vias) {
        const conflict = collision(board, copper, net, v.pos, v.pos, null, v.diameter / 2);
        check(!conflict, label + 'via at ' + v.pos + ' too close to ' + conflict);
        copper.vias.push(v);
      }
      for (let i = 1; i < points.length; i++) {
        const start = points[i - 1],
          end = points[i],
          layer = layers[i - 1];
        const d = distance(start, end);
        check(
          ++steps <= 512 && d >= 0.049999,
          label + 'use at most 512 segments, each at least 0.05 mm.',
        );
        const conflict = collision(board, copper, net, start, end, layer, width / 2);
        check(!conflict, label + layer + ' ' + start + ' to ' + end + ' too close to ' + conflict);
        check(
          !copper.tracks.some(
            (t) =>
              t.layer === layer &&
              t.net === net &&
              segment(t, start, start) < 1e-6 &&
              segment(t, end, end) < 1e-6,
          ),
          label + 'duplicate copper ' + start + ' to ' + end,
        );
        copper.tracks.push({ net, width, layer, start, end });
        length += d;
      }
      paths.push({ net, points, layers, vias, width, length: round(length) });
    }
    if (kind === 'trace') {
      check(
        sides.includes(a) &&
          Array.isArray(b) &&
          b.length >= 2 &&
          b.length <= 129 &&
          Number.isFinite(w) &&
          w >= 0.15 &&
          w <= 2,
        label + 'trace(net,layer,points,width=.2), outer layers, widths 0.15–2 mm.',
      );
      add(
        b.map(point),
        b.slice(1).map(() => a),
        [],
        round(w),
      );
    } else if (kind === 'via') {
      const pos = point(a);
      check(b === 0.6 || b === 0.55, label + 'via diameters .6 or .55 mm.');
      add([pos], [], [{ net, pos, diameter: b, drill: b === 0.6 ? 0.3 : 0.25 }]);
    } else if (kind === 'link') {
      check(++searches <= 24, 'Limit to 24 path searches per script.');
      const p = padAt(a),
        q = padAt(b);
      check(
        p !== q && p.polygons.F?.length && q.polygons.F?.length,
        label + 'choose two different front or through-hole pads.',
      );
      // Allow touching a previous branch. Recheck holes and all copper below.
      const obstacles = { ...copper, tracks: copper.tracks.filter((t) => t.net !== net) };
      let route;
      for (const pitch of [0.18, 0.14, 0.16]) {
        route =
          connect(board, pads, obstacles, { net, p, q }, pitch, false) ||
          connect(board, pads, obstacles, { net, p, q }, pitch, true);
        if (route) break;
      }
      check(
        route,
        label +
          'no path found between ' +
          a +
          ' and ' +
          b +
          '. Change link order or specify trace and via coordinates.',
      );
      // Skip a shared trunk when the previous path already covers it.
      const { points, layers, vias } = route;
      for (let i = 1; i < points.length; i++) {
        const u = points[i - 1],
          v = points[i],
          layer = layers[i - 1];
        if (
          copper.tracks.some(
            (t) =>
              t.layer === layer &&
              t.net === net &&
              segment(t, u, u) < 1e-6 &&
              segment(t, v, v) < 1e-6,
          )
        )
          continue;
        add([u, v], [layer], vias.splice(0));
      }
    } else if (kind === 'plane') {
      const p = padAt(a);
      check(
        base.zones.some((z) => z.net === net) && p.type === 'smd',
        label + 'choose an SMD pad on an existing plane.',
      );
      const layer = p.polygons.F?.length ? 'F.Cu' : 'B.Cu';
      let pos;
      for (let r = 1; !pos && r <= 3; r += 0.25)
        for (const [x, y] of [
          [-1, 0],
          [1, 0],
          [0, 1],
          [0, -1],
          [-1, 1],
          [-1, -1],
          [1, 1],
          [1, -1],
        ]) {
          const v = point([a[0] + r * x, a[1] + r * y]);
          if (
            !collision(board, copper, net, v, v, null, 0.3) &&
            !collision(board, copper, net, a, v, layer, 0.1)
          ) {
            pos = v;
            break;
          }
        }
      check(pos, label + 'no clear via site near ' + a + '. Try an explicit trace and via.');
      add([p.pos, pos], [layer], [{ net, pos, diameter: 0.6, drill: 0.3 }]);
    } else throw Error('Keep moveBy/reroute separate from additive copper operations.');
  }
  check(paths.length, 'No new copper requested.');
  return { additive: true, paths, moves: [], blocked: [], open: [] };
}

// Electrical groups for feedback. KiCad reports the authoritative total after
// zone refill. Link pads and vias to the actual inner fill, not a net label.
export function connectivity(context, source, names) {
  const copper = source === context.board.source ? context.copper : readCopper(source);
  const zones = parse(source).filter((z) => z[0] === 'zone');
  return [...new Set(names)].map((net) => {
    const nodes = [];
    for (const p of context.pads.filter((p) => p.net === net))
      nodes.push({
        name: p.ref + '.' + p.number,
        at: p.pos,
        sides: sides.filter((s) => p.polygons[s[0]]?.length),
        through: p.type === 'tht',
        pad: p,
      });
    for (const v of copper.vias.filter((v) => v.net === net))
      nodes.push({ at: v.pos, sides, through: true });
    for (const t of copper.tracks.filter((t) => t.net === net))
      nodes.push({ track: t, sides: [t.layer] });
    const parent = nodes.map((_, i) => i);
    const root = (i) => (parent[i] === i ? i : (parent[i] = root(parent[i])));
    const join = (i, j) => {
      parent[root(i)] = root(j);
    };
    nodes.forEach(({ track, sides: layers }, i) => {
      if (!track) return;
      nodes.forEach(({ track: t, at, sides: other, pad }, j) => {
        if (!other.includes(layers[0])) return;
        if (
          t
            ? segment(t, track.start, track.end) < 1e-5
            : segment(track, at, at) < 1e-5 ||
              pad?.polygons[layers[0][0]].some(
                (poly) => polyGap(track.start, track.end, poly.outline) < 1e-6,
              )
        )
          join(i, j);
      });
    });
    for (const zone of zones.filter((z) => z.find((v) => v[0] === 'net')?.[1] === net))
      for (const poly of zone.filter((v) => v[0] === 'filled_polygon')) {
        const ring = poly
          .find((v) => v[0] === 'pts')
          .slice(1)
          .map((p) => p.slice(1).map(Number));
        let first;
        nodes.forEach((n, i) => {
          if (n.through && inside(n.at, ring)) join((first ??= i), i);
        });
      }
    const groups = new Map();
    nodes.forEach((n, i) => {
      if (!n.name) return;
      const k = root(i);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(n.name);
    });
    return { net, groups: [...groups.values()] };
  });
}

// Render numerical board geometry rather than taking screenshots of the user's desktop.
export function renderCopper(
  ctx,
  { layer = 'both', nets = [], bounds = ctx.board.report.bounds } = {},
  layout,
  canvas = document.createElement('canvas'),
) {
  const [l, t, r, b] = bounds;
  check(
    bounds.length === 4 &&
      bounds.every(Number.isFinite) &&
      r - l >= 1 &&
      b - t >= 1 &&
      r - l <= 500 &&
      b - t <= 500,
    'Expected bounds [left,top,right,bottom] in mm.',
  );
  check(
    Array.isArray(nets) && nets.length <= 32 && ['both', ...sides].includes(layer),
    'Use F.Cu, B.Cu or both and an optional array of nets.',
  );
  const big = !canvas.isConnected;
  if (big) {
    canvas.width = 1200;
    canvas.height = Math.min(1000, Math.max(400, Math.round((1200 * (b - t)) / (r - l))));
  }
  const g = canvas.getContext('2d'),
    pad = big ? 34 : 6,
    s = Math.min((canvas.width - 2 * pad) / (r - l), (canvas.height - 2 * pad) / (b - t));
  g.resetTransform();
  g.setLineDash([]);
  g.globalAlpha = 1;
  g.fillStyle = '#fffdf8';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.translate((canvas.width - s * (l + r)) / 2, (canvas.height - s * (t + b)) / 2);
  g.scale(s, s);
  function path(points, color, width = 0) {
    g.beginPath();
    g.moveTo(...points[0]);
    for (const p of points.slice(1)) g.lineTo(...p);
    if (width) {
      g.lineWidth = width;
      g.strokeStyle = color;
      g.stroke();
    } else {
      g.fillStyle = color;
      g.fill();
    }
  }
  path(ctx.board.ring, '#eceae2');
  for (const hole of ctx.board.holes) path(hole, '#ffffff');
  for (const ring of ctx.copper.keepouts) path(ring, '#f2cfc0');
  if (big) {
    g.font = 13 / s + 'px monospace';
    g.fillStyle = '#413c35';
    const step = [0.5, 1, 2, 5, 10, 20, 50].find((i) => i * s > 48) || 50;
    for (let x = Math.ceil(l / step) * step; x <= r; x += step) {
      path(
        [
          [x, t],
          [x, b],
        ],
        '#d9d6ce',
        1 / s,
      );
      g.fillText(x, x - 7 / s, t - 8 / s);
    }
    for (let y = Math.ceil(t / step) * step; y <= b; y += step) {
      path(
        [
          [l, y],
          [r, y],
        ],
        '#d9d6ce',
        1 / s,
      );
      g.fillText(y, l - 31 / s, y + 4 / s);
    }
  }
  const color = (side) => (side === 'F.Cu' ? '#ba4725' : '#1668ac');
  const visible = (side) => layer === 'both' || side === layer;
  const alpha = (n) => (nets.length && !nets.includes(n) ? 0.28 : 1);
  g.lineCap = g.lineJoin = 'round';
  for (const side of ['B.Cu', 'F.Cu'])
    if (visible(side)) {
      for (const tr of ctx.copper.tracks)
        if (tr.layer === side) {
          g.globalAlpha = alpha(tr.net);
          path([tr.start, tr.end], color(side), tr.width);
        }
      for (const p of ctx.pads) {
        g.globalAlpha = alpha(p.net);
        for (const shape of p.polygons[side[0]] || [])
          path(
            shape.outline,
            p.type === 'npth' ? '#fff' : p.type === 'tht' ? '#876126' : color(side),
          );
      }
    }
  g.globalAlpha = 1;
  for (const p of layout?.paths || [])
    p.layers.forEach((side, i) => {
      if (!visible(side)) return;
      const v = p.points.slice(i, i + 2);
      path(v, '#fff', p.width + 2 / s);
      path(v, color(side), Math.max(p.width, 1.6 / s));
    });
  for (const v of [...ctx.copper.vias, ...(layout?.paths.flatMap((p) => p.vias) || [])]) {
    g.globalAlpha = alpha(v.net);
    g.beginPath();
    g.arc(...v.pos, Math.max(v.diameter / 2, 2 / s), 0, Math.PI * 2);
    g.fillStyle = '#fff';
    g.fill();
    g.strokeStyle = '#463629';
    g.lineWidth = 1.5 / s;
    g.stroke();
  }
  if (big) {
    g.globalAlpha = 1;
    g.textAlign = 'center';
    g.font = 'bold ' + 13 / s + 'px monospace';
    g.lineWidth = 3 / s;
    g.strokeStyle = 'white';
    g.fillStyle = '#272720';
    function label(text, x, y) {
      g.strokeText(text, x, y);
      g.fillText(text, x, y);
    }
    for (const fp of ctx.board.report.footprints)
      label(fp.ref, (fp.bbox[0] + fp.bbox[2]) / 2, fp.bbox[1] - 3 / s);
    for (const p of ctx.pads)
      if (nets.includes(p.net) && p.number) label(p.number, p.pos[0], p.pos[1] + 4 / s);
    return { type: 'image', data: canvas.toDataURL().split(',')[1], mimeType: 'image/png' };
  }
}

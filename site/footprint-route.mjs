import { polyGap, gap } from './pcb-routing.mjs';
import { inside } from './pcb-placement.mjs';

const check = (ok, message) => {
  if (!ok) throw Error(message);
};
const round = (v) => Math.round(v * 1e6) / 1e6;
const edges = (ring) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]]);

// Use a conservative enclosing box even for rounded lands in the placement check.
export function partGeometry(spec, center) {
  const pads = spec.pads.map(({ number, x, y, w, h, drill }) => {
    const a = x - w / 2,
      b = y - h / 2;
    return {
      number,
      pos: [x, y],
      type: drill ? 'tht' : 'smd',
      polygons: {
        F: [
          {
            outline: [
              [a, b],
              [a + w, b],
              [a + w, b + h],
              [a, b + h],
            ],
          },
        ],
      },
    };
  });
  return {
    pos: [0, 0],
    bbox: spec.courtyard,
    pads,
    side: 'F',
    angle: 0,
    footprint: spec.name,
    center,
  };
}

export function resolveTargets(fps, spec, connections) {
  check(
    Array.isArray(connections) && connections.length && connections.length <= 16,
    'Specify 1–16 pad connections.',
  );
  const seen = new Set();
  return connections.map(({ pad, ref, target_pad }) => {
    const target = fps
      .find((f) => f.ref === ref)
      ?.pads.filter((p) => p.number === target_pad && p.polygons.F?.length);
    check(
      pad && spec.pads.some((p) => p.number === pad) && !seen.has(pad),
      'Each connected pad number must exist and be assigned once.',
    );
    seen.add(pad);
    check(
      target?.length &&
        target[0].net &&
        target.every((p) => p.net === target[0].net) &&
        /^[a-zA-Z0-9_+./-]{1,100}$/.test(target[0].net),
      'Choose a connected front-side target pad for ' + ref + '.' + target_pad,
    );
    return { pad, ref, target_pad, net: target[0].net, ends: target.map((p) => p.pos) };
  });
}

// Short, single-layer escape routes. Try both 45-degree bends and both
// Manhattan paths, then fail closed rather than leaving a partial connection.
export function connectPads(board, copper, fps, fp, targets, shift) {
  const routes = [];
  function clear(a, b, net) {
    if (!inside(a, board.ring) || edges(board.ring).some(([p, q]) => gap(a, b, p, q) < 0.4))
      return false;
    if ([...board.holes, ...copper.keepouts].some((h) => polyGap(a, b, h) < 0.4)) return false;
    if (
      copper.tracks.some(
        (t) => t.layer === 'F.Cu' && t.net !== net && gap(a, b, t.start, t.end) < 0.3 + t.width / 2,
      )
    )
      return false;
    if (copper.vias.some((v) => gap(a, b, v.pos, v.pos) < 0.3 + v.diameter / 2)) return false;
    for (const f of fps)
      for (const p of f.pads)
        if (p.net !== net)
          for (const poly of p.polygons.F || [])
            if (polyGap(a, b, poly.outline) < 0.3) return false;
    for (const p of fp.pads)
      if (!targets.some((t) => t.pad === p.number && t.net === net))
        if (polyGap(a, b, p.polygons.F[0].outline.map(shift)) < 0.3) return false;
    return !routes.some((r) => r.net !== net && gap(a, b, r.start, r.end) < 0.4);
  }
  for (const { pad, ends, net } of targets) {
    for (const p of fp.pads.filter((p) => p.number === pad)) {
      if (p.type === 'tht' && copper.zones.some((z) => z.net === net)) continue;
      const start = shift(p.pos),
        [x, y] = start;
      let found = false;
      for (const end of ends) {
        const [u, v] = end,
          dx = u - x,
          dy = v - y,
          s = Math.min(Math.abs(dx), Math.abs(dy));
        const sx = s * Math.sign(dx),
          sy = s * Math.sign(dy);
        const bends =
          dx && dy && Math.abs(dx) !== Math.abs(dy)
            ? [
                [x + sx, y + sy],
                [u - sx, v - sy],
                [x, v],
                [u, y],
              ]
            : [null];
        for (const bend of bends) {
          const points = bend ? [start, bend.map(round), end] : [start, end];
          const segments = points.slice(1).map((q, i) => ({ start: points[i], end: q, net }));
          if (
            !segments.every(
              (t) =>
                Math.hypot(t.start[0] - t.end[0], t.start[1] - t.end[1]) >= 0.05 &&
                clear(t.start, t.end, net),
            )
          )
            continue;
          routes.push(...segments);
          found = true;
          break;
        }
        if (found) break;
      }
      check(found, 'No clear front-copper path for pad ' + pad + '. Try a different position.');
    }
  }
  return routes;
}

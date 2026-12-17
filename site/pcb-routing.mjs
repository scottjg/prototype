import { readCopper } from './kicad.mjs';
import { proposeMove, inside } from './pcb-placement.mjs';
import { runPCB } from './cad-runner.mjs';

const round = (n) => Math.round(n * 1e6) / 1e6;
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const same = (a, b) => distance(a, b) < 1e-6;
const check = (ok, msg) => {
  if (!ok) throw Error(msg);
};
const lines = (points) => points.slice(1).map((end, i) => [points[i], end]);
const close = (ring) => lines([...ring, ring[0]]);
function pointGap(p, a, b) {
  const x = b[0] - a[0],
    y = b[1] - a[1];
  const t = Math.max(
    0,
    Math.min(1, ((p[0] - a[0]) * x + (p[1] - a[1]) * y) / (x * x + y * y || 1)),
  );
  return distance(p, [a[0] + x * t, a[1] + y * t]);
}
export function gap(a, b, c, d) {
  const cross = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return 0;
  return Math.min(pointGap(a, c, d), pointGap(b, c, d), pointGap(c, a, b), pointGap(d, a, b));
}
export function polyGap(a, b, ring) {
  if (inside(a, ring) || inside(b, ring)) return 0;
  return Math.min(...close(ring).map(([p, q]) => gap(a, b, p, q)));
}

const api = [
  'Write a JavaScript function body. Absolute KiCad mm. X right, Y down. No imports or return needed.',
  'board.footprints is an array of {ref,pos,pads:[{number,net,pos}]}. board.tracks, board.vias and board.bounds are also readable.',
  'moveBy(ref,dx,dy) optional, once before routing. Updates positions. Omit if already moved.',
  'pad(ref,number) returns [x,y] at the current pad center, including the proposed move.',
  'reroute(net,points) once. Supply an array of 2-33 [x,y] points from one pad center to the other, using horizontal, vertical or 45 degree segments. Compute bends from pad positions.',
  'Use reroute only for editable two-pad nets on F.Cu, separately from the additive API below.',
  'ADDITIVE API for ANY existing pad nets, including multi-pad buses, plane taps and branches. Mix the following calls in one script. Leave out reroute and moveBy. Use exact net names including /.',
  'trace(net,"F.Cu" or "B.Cu",[point,...],width=.2) adds a polyline. via(net,[x,y],diameter=.6) adds a through via and returns its center. Allowed diameters .55 or .6 mm. Keep .2 mm clearance, .3 to edge. Join at pad centers, via centers, or points on same-net copper.',
  'Optional helpers: link(net,pad(ref,n),pad(ref,n)) finds a multilayer path between the two chosen pads. Repeat to form a tree through ALL pads on a net. toPlane(net,pad(ref,n)) adds a short stub and through via to an inner plane from an SMD pad. Through-hole pads on a filled plane need no tap. Include supply connections for pull-ups.',
  'check_pcb_routing({script}) tests a complete additive script on an isolated copy and returns connectivity, clearances and image. Revise and repeat from the unchanged live PCB. execute_pcb_script({script}) stages the final script for approval.',
].join(' ');

// Only rip up a single chain. One end can be disconnected by a previous
// move, so use segment adjacency instead of matching both current pads.
function singleChain(tracks) {
  if (!tracks.length || tracks.length > 16) return false;
  const neighbors = new Map();
  for (const { start, end } of tracks) {
    for (const [a, b] of [
      [start, end],
      [end, start],
    ]) {
      const key = a.join(',');
      if (!neighbors.has(key)) neighbors.set(key, []);
      neighbors.get(key).push(b.join(','));
    }
  }
  const ends = [...neighbors.keys()].filter((k) => neighbors.get(k).length === 1);
  if (ends.length !== 2 || [...neighbors.values()].some((list) => list.length > 2)) return false;
  const visited = new Set();
  let key = ends[0];
  while (key !== undefined) {
    visited.add(key);
    key = neighbors.get(key).find((k) => !visited.has(k));
  }
  return visited.size === neighbors.size;
}

export function readRouting(board, ref, copper = readCopper(board.source)) {
  const pads = board.geometry
    .filter((f) => f.$ === 'footprint')
    .flatMap((f) =>
      f.pads.map((p) => ({
        ref: f.ref,
        number: p.number,
        net: p.net,
        pos: p.pos,
        type: p.type,
        polygons: p.polygons,
      })),
    );
  const target = pads.filter((p) => p.ref === ref);
  check(
    target.length && board.report.footprints.filter((f) => f.ref === ref).length === 1,
    'Expected one footprint with pads.',
  );
  const connected = (net) => pads.filter((p) => p.net === net);
  const segments = (net) => copper.tracks.filter((t) => t.net === net);
  const plane = (net) => copper.zones.some((z) => z.net === net);
  const nets = [...new Set(target.map((p) => p.net).filter(Boolean))].map((net) => {
    const ends = connected(net),
      tracks = segments(net);
    const editable =
      ends.length === 2 &&
      ends.every((p) => p.polygons.F?.length) &&
      !plane(net) &&
      !copper.vias.some((v) => v.net === net) &&
      (!tracks.length || singleChain(tracks)) &&
      tracks.every((t) => t.layer === 'F.Cu' && !t.locked && t.width === tracks[0].width);
    return {
      net,
      plane: plane(net),
      editable,
      additive: !!net,
      pads: ends.map(({ ref, number, pos, type }) => ({ ref, number, pos, type })),
      segments: editable
        ? tracks.map(({ start, end, width }) => ({ start, end, width }))
        : undefined,
    };
  });
  const input = {
    outline: board.ring,
    holes: board.holes,
    keepouts: copper.keepouts,
    zones: copper.zones,
    bounds: board.report.bounds,
    tracks: copper.tracks,
    vias: copper.vias,
    footprints: board.report.footprints.map(({ ref, pos }) => ({
      ref,
      pos,
      pads: pads
        .filter((p) => p.ref === ref)
        .map(({ number, net, pos, type, polygons }) => ({ number, net, pos, type, polygons })),
    })),
  };
  return {
    ref,
    board,
    pads,
    copper,
    input,
    report: { ref, nets, api, unrouted: board.report.unrouted, bounds: input.bounds },
  };
}

export async function scriptRoute(context, script, signal) {
  check(
    typeof script === 'string' && script.trim() && script.length <= 16000,
    'Provide a PCB script of at most 16,000 characters.',
  );
  const {
    board: { ring, holes, report },
    pads,
    copper,
  } = context;
  const { ops, layout } = await runPCB(
    { board: context.input, script, context: { ring, holes, report, pads, copper } },
    signal,
  );
  if (layout) return { board: context.board, layout, script };
  return { ...validateRoute(context, ops), script };
}

export function validateRoute({ board, ref, report, copper, pads }, ops) {
  // Disregard any mutations of the guest's input. Resolve the net, track UUIDs,
  // width and allowed footprint again from the trusted, pre-script snapshot.
  check(
    Array.isArray(ops) && [1, 2].includes(ops.length) && ops.every(Array.isArray),
    'Expected an optional moveBy and one reroute.',
  );
  const move = ops.length === 2;
  if (move)
    check(
      ops[0].length === 4 && ops[0][0] === 'moveBy' && ops[0][1] === ref,
      'Move only the inspected footprint.',
    );
  const proposal = move
    ? proposeMove(board, { ref, dx_mm: ops[0][2], dy_mm: ops[0][3] })
    : { board, ref, delta: [0, 0] };
  const [action, net, raw] = ops.at(-1);
  check(
    action === 'reroute' &&
      ops.at(-1).length === 3 &&
      report.nets.some((n) => n.editable && n.net === net),
    'Choose one editable two-pad signal from read_pcb_routing.',
  );
  check(
    !copper.arcs && !copper.zones.some((z) => z.keepout || !z.layer || z.layer === 'F.Cu'),
    'Routing needs straight tracks and no front copper zones or board keepouts.',
  );
  const old = copper.tracks.filter((t) => t.net === net),
    width = old[0]?.width ?? 0.2;
  check(
    old.length <= 16 && old.every((t) => t.id) && Number.isFinite(width) && width >= 0.15,
    'Unsupported trace width or segment count.',
  );
  check(
    Array.isArray(raw) && raw.length >= 2 && raw.length <= 33,
    'Use between 2 and 33 vertices.',
  );
  const points = raw.map((p) => {
    check(
      Array.isArray(p) &&
        p.length === 2 &&
        p.every((v) => Number.isFinite(v) && Math.abs(v) < 2000),
      'Expected finite [x,y] in mm.',
    );
    return p.map(round);
  });
  const moved = ([x, y]) => [round(x + proposal.delta[0]), round(y + proposal.delta[1])];
  const shift = (p) => (p.ref === ref ? moved(p.pos) : p.pos);
  const ends = pads.filter((p) => p.net === net).map(shift);
  check(
    ends.some((p, i) => same(points[0], p) && same(points.at(-1), ends[1 - i])),
    'Route must join pad centers ' + JSON.stringify(ends) + ' after the move.',
  );
  const other = copper.tracks.filter((t) => t.net !== net);
  const barriers = close(board.ring);
  const parts = pads.map((p) => {
    const polygons = Object.values(p.polygons)
      .flat()
      .map((poly) => (p.ref === ref ? poly.outline.map(moved) : poly.outline));
    return { ...p, original: p.pos, pos: shift(p), polygons };
  });
  // Bench has a 0.15 mm default clearance. Use 0.20 mm for this conservative
  // local check. The native preview refills planes but does not run full DRC.
  const clearance = 0.2;
  if (move)
    for (const p of parts.filter((p) => p.ref === ref)) {
      if (p.net && p.net !== net)
        check(
          copper.zones.some((z) => z.net === p.net) &&
            !other.some((t) => t.net === p.net && pointGap(p.original, t.start, t.end) < 0.01),
          'An additional pad has routed copper. Choose a simpler footprint.',
        );
      for (const polygon of p.polygons) {
        for (const track of other)
          check(
            polyGap(track.start, track.end, polygon) >= track.width / 2 + clearance,
            'Moved pad too near ' + track.net + ' track.',
          );
        for (const via of copper.vias)
          check(
            polyGap(via.pos, via.pos, polygon) >= via.diameter / 2 + clearance,
            'Moved pad too near a via.',
          );
      }
    }
  const segments = lines(points);
  for (const [i, [a, b]] of segments.entries()) {
    const dx = Math.abs(b[0] - a[0]),
      dy = Math.abs(b[1] - a[1]);
    check(
      distance(a, b) >= 0.05 && (!dx || !dy || Math.abs(dx - dy) < 1e-6),
      'Segment ' + (i + 1) + ' must be at least 0.05 mm and horizontal, vertical or 45 degrees.',
    );
    if (i) {
      const p = points[i - 1];
      check(
        (a[0] - p[0]) * (b[0] - a[0]) + (a[1] - p[1]) * (b[1] - a[1]) >= -1e-7,
        'Avoid reversing or acute turns.',
      );
    }
    for (const [p, q] of segments.slice(0, Math.max(0, i - 1)))
      check(gap(a, b, p, q) > 1e-6, 'Route crosses itself.');
    check(
      inside(a, board.ring) && barriers.every(([p, q]) => gap(a, b, p, q) >= 0.3 + width / 2),
      'Route leaves the board or is too close to the edge.',
    );
    for (const ring of [...board.holes, ...copper.keepouts])
      check(polyGap(a, b, ring) >= width / 2 + clearance, 'Route crosses a cutout or keepout.');
    for (const p of parts)
      if (p.net !== net)
        for (const poly of p.polygons)
          check(
            polyGap(a, b, poly) >= width / 2 + clearance,
            'Segment ' + (i + 1) + ' too close to ' + p.ref + '.' + p.number + ' at ' + p.pos,
          );
    for (const t of other)
      if (t.layer === 'F.Cu')
        check(
          gap(a, b, t.start, t.end) >= (width + t.width) / 2 + clearance,
          'Segment ' + (i + 1) + ' too near ' + t.net + ' trace at ' + t.start,
        );
    for (const v of copper.vias)
      check(
        pointGap(v.pos, a, b) >= (width + v.diameter) / 2 + clearance,
        'Route too near via at ' + v.pos,
      );
  }
  const route = {
    net,
    width,
    points,
    remove: old.map((t) => t.id),
    length: round(segments.reduce((s, [a, b]) => s + distance(a, b), 0)),
  };
  return { ...proposal, route, old, parts };
}

// Zoom the review map to the replaced tracks. Draw real pad polygons, with
// the old centerlines dashed and the proposed copper in solid orange.
export function drawRoute(canvas, { route, parts, old }) {
  const ctx = canvas.getContext('2d');
  const points = [...route.points, ...old.flatMap((t) => [t.start, t.end])];
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  const l = Math.min(...xs),
    t = Math.min(...ys),
    r = Math.max(...xs),
    b = Math.max(...ys);
  const scale = Math.min(canvas.width / (r - l + 5), canvas.height / (b - t + 4));
  ctx.resetTransform();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(scale, scale);
  ctx.translate(-(l + r) / 2, -(b + t) / 2);
  function path(points) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const p of points.slice(1)) ctx.lineTo(...p);
  }
  for (const pad of parts) {
    ctx.fillStyle = pad.net === route.net ? '#e6b399' : '#d4d0c4';
    for (const poly of pad.polygons) {
      path(poly);
      ctx.fill();
    }
  }
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 0.11;
  ctx.strokeStyle = '#777368';
  ctx.setLineDash([0.23, 0.21]);
  for (const s of old) {
    path([s.start, s.end]);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.lineWidth = route.width;
  ctx.strokeStyle = '#ad4223';
  path(route.points);
  ctx.stroke();
  ctx.font = '500 ' + 21 / scale + 'px sans-serif';
  ctx.fillStyle = '#4a473f';
  for (const pad of parts.filter((p) => p.net === route.net)) {
    const [x, y] = pad.pos;
    const offset = parts.some(
      (q) => q !== pad && q.pos[0] > x && q.pos[0] - x < 4 && Math.abs(q.pos[1] - y) < 1.2,
    )
      ? -1.35
      : 1.35;
    ctx.textAlign = offset < 0 ? 'right' : 'left';
    ctx.fillText(pad.ref + '.' + pad.number, x + offset, y + 0.25);
  }
}

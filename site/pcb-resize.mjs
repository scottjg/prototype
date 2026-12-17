// Resizing translates edges and their corner arcs. Never stretch a footprint,
// pad or track. All inputs are dimensions, not model-supplied KiCad text.
import { parse, readCopper } from './kicad.mjs';
import { inside } from './pcb-placement.mjs';
import { gap, polyGap } from './pcb-routing.mjs';

const all = (a, k) => a.filter((x) => Array.isArray(x) && x[0] === k);
const get = (a, k) => all(a, k)[0];
const mm = (n) => Math.round(n * 1e6) / 1e6;
const check = (v, m) => {
  if (!v) throw Error(m);
};
const close = (a, b) => Math.abs(a - b) < 0.00001;
const locked = (n) => get(n, 'locked') && get(n, 'locked')[1] !== 'no';
const xy = (p) => p.slice(1, 3).map(Number);
const corners = ([l, t, r, b]) => [
  [l, t],
  [r, t],
  [r, b],
  [l, b],
];
export const dimensions = ([l, t, r, b]) => [mm(r - l), mm(b - t)];
const translate = (p, d) => p.map((v, i) => mm(v + d[i % 2]));

// Cheap conservative space estimate for Claude before creating a proposal.
// Ignore staged packages, which belong to the next layout operation.
export function freeSpace({ report: { bounds, footprints }, ring }) {
  const [l, t, r, b] = bounds;
  const boxes = footprints.filter((f) => inside(f.pos, ring)).map((f) => f.bbox);
  const xs = [l, ...boxes.map((p) => p[2]).filter((x) => x > l && x < r)];
  const ys = [t, ...boxes.map((p) => p[3]).filter((y) => y > t && y < b)];
  const fits = (w) =>
    xs.some(
      (x) =>
        x + w <= r &&
        ys.some(
          (y) =>
            y + w <= b && !boxes.some(([a, h, c, d]) => x < c && x + w > a && y < d && y + w > h),
        ),
    );
  let low = 0,
    high = Math.min(r - l, b - t);
  for (let i = 0; i < 12; i++) {
    const mid = (low + high) / 2;
    if (fits(mid)) low = mid;
    else high = mid;
  }
  return {
    size_mm: dimensions(bounds),
    estimated_free_square_mm: Math.max(0, Math.floor((low - 0.5) * 10) / 10),
    note: 'Bounding boxes only. Check the actual courtyard, holes, copper and edge clearance during placement.',
  };
}

export function planResize(board, args, draft) {
  const { bounds: before, footprints } = board.report;
  const [w, h] = dimensions(before);
  const sides = ['left_mm', 'top_mm', 'right_mm', 'bottom_mm'];
  const offsets = sides.map((k) => (args[k] === undefined ? 0 : args[k]));
  check(offsets.every(Number.isFinite), 'Specify finite edge offsets in mm.');
  if (args.fit_draft) {
    check(
      draft && offsets.every((n) => n === 0),
      'Use fit_draft alone with a generated footprint.',
    );
    const [l, t, r, b] = draft.courtyard;
    check(b - t + 1 < h, 'This package needs more board height. Specify explicit offsets.');
    // Reserve a clear strip plus the corner mounting holes on the right.
    offsets[2] = Math.ceil(r - l + 8);
  }
  const delta = offsets.map((v, i) => mm(i < 2 ? -v : v));
  check(delta.some(Boolean), 'Specify how far to move at least one edge.');
  const after = before.map((v, i) => mm(v + delta[i]));
  const [width, height] = dimensions(after);
  check(
    width >= 10 && height >= 10 && width <= 250 && height <= 250 && width * height <= 10000,
    'Keep both dimensions between 10 and 250 mm and board area within 10,000 mm² for the layout engine.',
  );
  const moves = [],
    copper = readCopper(board.source);
  const shrinking = offsets.some((v) => v < 0);
  const within = ([x, y], margin) =>
    x >= after[0] + margin &&
    x <= after[2] - margin &&
    y >= after[1] + margin &&
    y <= after[3] - margin;
  for (const f of footprints) {
    const [x, y] = f.pos;
    let d;
    if (!inside(f.pos, board.ring)) {
      // Do not swallow off-board parts when extending the right edge.
      check(f.bbox[0] > before[2], 'Finish placing off-board part ' + f.ref + ' before resizing.');
      d = [delta[2], 0];
    } else if (f.footprint.startsWith('MountingHole:')) {
      const i = x < (before[0] + before[2]) / 2 ? 0 : 2,
        j = y < (before[1] + before[3]) / 2 ? 1 : 3;
      if (Math.abs(x - before[i]) <= 7 && Math.abs(y - before[j]) <= 7) d = [delta[i], delta[j]];
    }
    if (d?.some(Boolean)) {
      const fp = board.geometry.find((g) => g.$ === 'footprint' && g.id === f.id);
      // Staged pads can share supply nets with existing tracks. Only
      // reject actual copper on the staged footprint, not a remote rail.
      const box = corners(f.bbox);
      check(
        !f.locked &&
          (f.footprint.startsWith('MountingHole:')
            ? !fp.pads.some((p) => p.net)
            : !copper.arcs &&
              !copper.tracks.some((t) => polyGap(t.start, t.end, box) <= t.width / 2) &&
              !copper.vias.some((v) => polyGap(v.pos, v.pos, box) <= v.diameter / 2)),
        'Cannot move locked or wired ' + f.ref + '.',
      );
      moves.push({
        ref: f.ref,
        id: f.id,
        from: f.pos,
        to: translate(f.pos, d),
        box: translate(f.bbox, d),
      });
    } else if (shrinking) {
      // Original USB and antenna overhangs may remain on unchanged edges.
      check(
        f.bbox.every(
          (v, i) => offsets[i] >= 0 || (i < 2 ? v > after[i] + 0.25 : v < after[i] - 0.25),
        ),
        'The new edge would cut into ' + f.ref + '.',
      );
    }
  }
  if (shrinking) {
    check(!copper.arcs, 'Shrink requires straight copper tracks.');
    for (const t of copper.tracks)
      for (const p of [t.start, t.end])
        check(
          within(p, t.width / 2 + 0.25),
          'The smaller outline would clip a track on ' + t.net + '.',
        );
    for (const v of copper.vias)
      check(within(v.pos, v.diameter / 2 + 0.25), 'The smaller outline would clip a via.');
  }
  for (const m of moves) {
    if (m.box[0] > after[2]) continue;
    const [l, t, r, b] = m.box;
    check(
      corners(m.box).every((p) => within(p, 0.2)),
      'Mounting hole outside the new board.',
    );
    for (const f of footprints) {
      if (f.id === m.id) continue;
      const [x, y, u, v] = moves.find((move) => move.id === f.id)?.box ?? f.bbox;
      check(
        x >= r + 0.25 || u <= l - 0.25 || y >= b + 0.25 || v <= t - 0.25,
        m.ref + ' would overlap ' + f.ref + '.',
      );
    }
    const radius = Math.max(r - l, b - t) / 2;
    for (const tr of copper.tracks)
      check(
        gap(m.to, m.to, tr.start, tr.end) > radius + tr.width / 2 + 0.2,
        m.ref + ' would hit a trace.',
      );
    for (const v of copper.vias)
      check(
        gap(m.to, m.to, v.pos, v.pos) > radius + v.diameter / 2 + 0.2,
        m.ref + ' would hit a via.',
      );
  }
  const resize = { before, after, moves };
  resizeItems(board.source, resize);
  return resize;
}

// Recompute the edit from the exact snapshot inside each KiCad instance.
// Translate a rounded corner as one unit, retaining its radius and UUID.
export function resizeItems(source, { before, after }) {
  const root = parse(source, 'kicad_pcb', true),
    items = [];
  const edges = root.filter((n) => Array.isArray(n) && get(n, 'layer')?.[1] === 'Edge.Cuts');
  const fail =
    'Resize requires a closed rectangular board with four rounded corners and no cutouts.';
  check(
    edges.length === 8 &&
      edges.filter((n) => n[0] === 'gr_arc').length === 4 &&
      edges.filter((n) => n[0] === 'gr_line').length === 4,
    fail,
  );
  const delta = after.map((v, i) => mm(v - before[i]));
  function update(item, edits) {
    const id = get(item, 'uuid')?.[1];
    check(id && !locked(item), 'Cannot resize a locked or unidentified outline or zone.');
    let sexpr = source.slice(item.start, item.end);
    for (const [node, replacement] of edits.sort(([a], [b]) => b.start - a.start))
      sexpr =
        sexpr.slice(0, node.start - item.start) + replacement + sexpr.slice(node.end - item.start);
    items.push({ id, sexpr });
  }
  const move = (node, d) => [node, '(' + node[0] + ' ' + translate(xy(node), d).join(' ') + ')'];
  const shifts = new Map(),
    seen = new Set();
  for (const arc of edges.filter((n) => n[0] === 'gr_arc')) {
    const points = ['start', 'mid', 'end'].map((k) => get(arc, k));
    const [a, mid, b] = points.map(xy);
    const i = [0, 2].find((i) => close(a[0], before[i]) || close(b[0], before[i]));
    const j = [1, 3].find((j) => close(a[1], before[j]) || close(b[1], before[j]));
    const radius = Math.abs(a[0] - b[0]);
    check(
      i != null &&
        j != null &&
        !seen.has(i + ',' + j) &&
        radius > 0 &&
        close(radius, Math.abs(a[1] - b[1])) &&
        mid.every(
          (v, k) => Math.abs(Math.abs(v - before[k ? j : i]) - radius * (1 - Math.SQRT1_2)) < 0.001,
        ) &&
        dimensions(after).every((v) => v > 2 * radius),
      fail,
    );
    seen.add(i + ',' + j);
    const d = [delta[i], delta[j]];
    shifts.set(a.join(), d);
    shifts.set(b.join(), d);
    if (d.some(Boolean))
      update(
        arc,
        points.map((p) => move(p, d)),
      );
  }
  for (const edge of edges.filter((n) => n[0] === 'gr_line')) {
    const nodes = ['start', 'end'].map((k) => get(edge, k)),
      [a, b] = nodes.map(xy);
    const d = nodes.map((p) => shifts.get(xy(p).join()));
    check(d.every(Boolean) && (a[0] === b[0] || a[1] === b[1]), fail);
    if (d.some((v) => v.some(Boolean)))
      update(
        edge,
        nodes.map((p, i) => move(p, d[i])),
      );
  }
  for (const zone of all(root, 'zone')) {
    const polygons = all(zone, 'polygon');
    const pts = all(get(polygons[0] ?? [], 'pts') ?? [], 'xy');
    check(
      !get(zone, 'keepout') &&
        polygons.length === 1 &&
        pts.length === 4 &&
        corners(before).every((c) => pts.some((p) => xy(p).every((v, i) => close(v, c[i])))),
      'Only full-board rectangular copper zones can be resized automatically.',
    );
    const edits = pts.map((p) =>
      move(
        p,
        xy(p).map((v, i) => delta[close(v, before[i]) ? i : i + 2]),
      ),
    );
    for (const fill of all(zone, 'filled_polygon')) edits.push([fill, '']);
    update(zone, edits);
  }
  return items;
}

export function verifyResize(snapshot, { after, moves }) {
  const { source, outlineClosed } = snapshot;
  check(outlineClosed, 'KiCad reported an open outline after resizing.');
  const root = parse(source),
    fp = all(root, 'footprint');
  // Confirm the resulting corners and plane dimensions with the same parser.
  resizeItems(source, { before: after, after });
  for (const move of moves) {
    const f = fp.find((n) => get(n, 'uuid')?.[1] === move.id);
    check(
      f && xy(get(f, 'at')).every((v, i) => close(v, move.to[i])),
      'KiCad did not move ' + move.ref + ' as expected.',
    );
  }
}

export function drawResize(canvas, original, preview, box) {
  const ctx = canvas.getContext('2d'),
    from = original.report.bounds,
    to = preview.report.bounds;
  const [l, t, r, b] = from.map((v, i) => (i < 2 ? Math.min : Math.max)(v, to[i]));
  const scale = Math.min((canvas.width - 22) / (r - l), (canvas.height - 22) / (b - t));
  ctx.resetTransform();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(scale, scale);
  ctx.translate(-(l + r) / 2, -(t + b) / 2);
  const path = (ring) => {
    ctx.beginPath();
    for (const p of ring) ctx.lineTo(...p);
    ctx.closePath();
  };
  path(preview.ring);
  ctx.fillStyle = '#f0ede5';
  ctx.fill();
  ctx.lineWidth = 3 / scale;
  ctx.strokeStyle = '#c15f3c';
  ctx.stroke();
  ctx.save();
  ctx.clip();
  for (const {
    bbox: [x, y, u, v],
    footprint,
  } of preview.report.footprints) {
    ctx.fillStyle = '#b9b6ab';
    if (footprint.startsWith('MountingHole:')) {
      ctx.beginPath();
      ctx.arc((x + u) / 2, (y + v) / 2, (u - x) / 3, 0, Math.PI * 2);
      ctx.fill();
    } else ctx.fillRect(x, y, u - x, v - y);
  }
  if (box) {
    const [x, y, u, v] = box;
    ctx.fillStyle = '#cc6a4040';
    ctx.fillRect(x, y, u - x, v - y);
    ctx.lineWidth = 1.5 / scale;
    ctx.strokeRect(x, y, u - x, v - y);
  }
  ctx.restore();
  path(original.ring);
  ctx.setLineDash([6 / scale, 5 / scale]);
  ctx.strokeStyle = '#545247';
  ctx.lineWidth = 1.8 / scale;
  ctx.stroke();
  ctx.restore();
}

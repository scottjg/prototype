import { nativePackages } from './controls.mjs';
// Plan against a copy of the live geometry. Moving a staged part must keep
// its UUID, schematic link, rotation and pad nets intact.
import { parse, readCopper } from './kicad.mjs';
import { inside, proposeMove } from './pcb-placement.mjs';
import { checkLanding } from './pcb-add.mjs';
import { connectPads } from './footprint-route.mjs';
import { finishLayers, connectSwitch } from './pcb-multilayer.mjs';
import { detour } from './pcb-detour.mjs';
import { readRouting, validateRoute } from './pcb-routing.mjs';

const check = (ok, reason) => {
  if (!ok) throw Error(reason);
};
const round = (v) => Math.round(v * 1e6) / 1e6;
const distance = ([x, y], [u, v]) => Math.hypot(x - u, y - v);
const area = ({ bbox: [x, y, u, v] }) => (u - x) * (v - y);
const intersects = ([x, y, u, v], [l, t, r, b], gap) =>
  x < r + gap && u > l - gap && y < b + gap && v > t - gap;
const bounds = (points) => {
  const xs = points.map((p) => p[0]),
    ys = points.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
export function syncedParts(board) {
  const linked = new Map();
  for (const fp of parse(board.source)) {
    if (fp[0] !== 'footprint' || !fp.some((p) => p[0] === 'path')) continue;
    const template = fp.find((p) => p[0] === 'property' && p[1] === 'Bench source')?.[2];
    if (template || fp.some((p) => p[0] === 'property' && p[1] === 'Bench body'))
      linked.set(fp.find((p) => p[0] === 'uuid')?.[1], template);
  }
  return board.report.footprints
    .filter((f) => linked.has(f.id))
    .map((f) => ({ ref: f.ref, staged: !inside(f.pos, board.ring), template: linked.get(f.id) }));
}

function place(board, parts, copper, anchors, order, bias) {
  const fixed = parts.filter((p) => !p.staged),
    moves = [];
  const silk = Object.fromEntries(
    ['F', 'B'].map((side) => [
      side,
      board.geometry
        .filter((g) => g.item?.layer === side + '.SilkS')
        .flatMap((g) => g.item.polygons.map((p) => bounds(p.outline))),
    ]),
  );
  const [l, t, r, b] = board.report.bounds;
  check(
    (r - l) * (b - t) <= 10000 && r - l <= 250 && b - t <= 250,
    'Layout search requires a compact board.',
  );
  const occupied = (n) =>
    copper.tracks.some((p) => p.net === n) || copper.vias.some((v) => v.net === n);
  const plane = (n) => copper.zones.some((z) => z.net === n);
  const todo = parts
    .filter((p) => p.staged)
    .sort(
      (a, b) =>
        Number(anchors.has(b.ref)) - Number(anchors.has(a.ref)) ||
        Math.round(1000 * (area(b) - area(a))) ||
        a.ref.localeCompare(b.ref, 'en', { numeric: true }),
    );
  // Order equally sized parts by their physical neighbors, independent of
  // KiCad UUID ordering. Try both directions along the pin row.
  const pinX = (f) =>
    f.pads.flatMap((p) =>
      fixed.flatMap((q) => q.pads.filter((v) => v.net && v.net === p.net).map((v) => v.pos[0])),
    )[0] ?? 0;
  if (order)
    todo.sort(
      (a, b) =>
        Number(anchors.has(b.ref)) - Number(anchors.has(a.ref)) ||
        (Math.abs(area(b) - area(a)) > 0.001 ? area(b) - area(a) : order * (pinX(a) - pinX(b))),
    );
  for (const fp of todo) {
    check(
      !fp.locked && fp.side === 'F',
      'Cannot place a locked or back-side part (' + fp.ref + ').',
    );
    check(
      fp.pads.every((p) => !p.net || plane(p.net) || !occupied(p.net)),
      'Existing tracks touch a signal on ' + fp.ref + '. Finish this move manually.',
    );
    const targets = fp.pads.flatMap((p) =>
      p.net && !plane(p.net)
        ? fixed.flatMap((f) => f.pads.filter((q) => q.net === p.net).map((q) => q.pos))
        : [],
    );
    if (!targets.length) {
      const xs = todo.map(pinX).filter((x) => x);
      const mid = xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : (l + r) / 2;
      targets.push(
        bias == null ? [(l + r) / 2, (t + b) / 2] : [mid + bias * (fp.bbox[2] - fp.bbox[0]), b],
      );
    }
    // Place controls near their peers. Prefer a symmetric row/column
    // beside the existing group over clustering them at the MCU pins.
    const kind =
      fp.footprint === 'Bench:LED_3mm'
        ? 'led'
        : fp.footprint === 'Bench:SW_Push_2Pin'
          ? 'button'
          : null;
    const peer = fp.template
      ? fixed.find((f) => f.ref === fp.template)
      : kind &&
        fixed.find((f) =>
          kind === 'led'
            ? f.footprint.startsWith('LED_')
            : f.footprint.startsWith('Button_Switch_THT:') && f.value === 'USER',
        );
    const group = todo.filter((f) => f.footprint === fp.footprint);
    const index = group.indexOf(fp) - (group.length - 1) / 2;
    const targetsUI = [];
    if (peer) {
      const [x, y, u, v] = peer.bbox,
        cx = (x + u) / 2,
        cy = (y + v) / 2,
        w = fp.bbox[2] - fp.bbox[0],
        h = fp.bbox[3] - fp.bbox[1];
      for (const sign of [1, -1]) {
        targetsUI.push([cx + sign * ((u - x + w) / 2 + 1), cy + index * (h + 2)]);
        targetsUI.push([cx + index * (w + 2), cy + sign * ((v - y + h) / 2 + 1)]);
      }
    }
    // KiCad locates THT parts by pin 1. Align their bodies, not those origins.
    const offsetX = (fp.bbox[0] + fp.bbox[2]) / 2 - fp.pos[0],
      offsetY = (fp.bbox[1] + fp.bbox[3]) / 2 - fp.pos[1];
    const candidates = [];
    const add = ([x, y]) => {
      const offset = [x - fp.pos[0], y - fp.pos[1]],
        shift = (p) => p.map((v, i) => round(v + offset[i % 2]));
      const box = shift(fp.bbox);
      if (
        !anchors.has(fp.ref) &&
        (box[0] < l + 0.26 ||
          box[1] < t + 0.26 ||
          box[2] > r - 0.26 ||
          box[3] > b - 0.26 ||
          fixed.some((f) => intersects(box, f.bbox, 0.25)))
      )
        return;
      const wiring = targets.reduce((n, p) => n + distance([x, y], p), 0);
      const score = targetsUI.length
        ? Math.min(...targetsUI.map((p) => distance([x + offsetX, y + offsetY], p))) + wiring * 0.02
        : wiring;
      candidates.push({ x, y, shift, score });
    };
    if (anchors.has(fp.ref)) add(anchors.get(fp.ref));
    else {
      // Match the peer's center line even if pin 1 is off the 0.5 mm grid.
      const x0 = peer ? (peer.bbox[0] + peer.bbox[2]) / 2 - offsetX : l;
      const y0 = peer ? (peer.bbox[1] + peer.bbox[3]) / 2 - offsetY : t;
      for (let x = x0 - Math.floor((x0 - l) * 2) / 2; x < r; x += 0.5)
        for (let y = y0 - Math.floor((y0 - t) * 2) / 2; y < b; y += 0.5) add([round(x), round(y)]);
    }
    let reason;
    for (const { x, y, shift } of candidates.sort((a, b) => a.score - b.score)) {
      try {
        const box = checkLanding(board, copper, fixed, fp, shift);
        for (const p of fp.pads)
          for (const side of ['F', 'B'])
            for (const poly of p.polygons[side] || []) {
              const padBox = shift(bounds(poly.outline));
              check(
                !silk[side].some((rect) => intersects(rect, padBox, 0.18)),
                'Pad would obscure silkscreen.',
              );
            }
        const { id, from, to } = proposeMove(board, {
          ref: fp.ref,
          dx_mm: x - fp.pos[0],
          dy_mm: y - fp.pos[1],
        });
        moves.push({ id, ref: fp.ref, from, to, box });
        fp.pos = to;
        fp.bbox = box;
        Object.assign(
          board.report.footprints.find((f) => f.id === id),
          { pos: to, bbox: box },
        );
        for (const pad of fp.pads) {
          pad.pos = shift(pad.pos);
          for (const poly of Object.values(pad.polygons).flat())
            poly.outline = poly.outline.map(shift);
        }
        fixed.push(fp);
        break;
      } catch (e) {
        reason = e.message;
      }
    }
    check(
      fixed.includes(fp),
      'No clear placement for ' + fp.ref + '. ' + (reason || 'Choose a different anchor.'),
    );
  }
  return moves;
}

function attempt(board, linked, { anchors = [], route = true }, order, bias) {
  check(
    Array.isArray(anchors) && typeof route === 'boolean',
    'Provide an optional list of anchors and a routing flag.',
  );

  check(
    linked.length && linked.length <= 32,
    'Use Update PCB in Schematic first. Expected up to 32 synced parts.',
  );
  const points = new Map();
  for (const { ref, at_mm } of anchors) {
    check(
      linked.some((p) => p.staged && p.ref === ref) &&
        !points.has(ref) &&
        Array.isArray(at_mm) &&
        at_mm.length === 2 &&
        at_mm.every(Number.isFinite),
      'Specify one [x,y] anchor per staged reference.',
    );
    points.set(ref, at_mm);
  }
  const copper = readCopper(board.source);
  check(
    !copper.arcs && !copper.zones.some((z) => z.keepout || !z.layer || z.layer === 'F.Cu'),
    'Unsupported front copper zone, arc or keepout.',
  );
  const parts = board.geometry
    .filter((f) => f.$ === 'footprint')
    .sort((a, b) => a.ref.localeCompare(b.ref, 'en', { numeric: true }));
  for (const { ref, staged, template } of linked)
    Object.assign(
      parts.find((f) => f.ref === ref),
      { staged, template },
    );
  const moves = place(board, parts, copper, points, order, bias);
  const selected = parts.filter((f) => linked.some((p) => p.ref === f.ref));
  const nets = new Set(selected.flatMap((f) => f.pads.map((p) => p.net).filter(Boolean)));
  const blocked = [],
    jobs = [];
  const pads = parts.flatMap((fp) => fp.pads.map((p) => ({ fp, p })));
  for (const net of nets) {
    const ends = pads.filter(({ p }) => p.net === net);
    if (
      copper.zones.some((z) => z.net === net) &&
      ends.every(({ p, fp }) => !selected.includes(fp) || p.type === 'tht')
    )
      continue;
    if (copper.tracks.some((t) => t.net === net) || copper.vias.some((v) => v.net === net))
      continue;
    if (route && ends.length === 3) {
      const contacts = ends.filter(
        (e) => e.fp.footprint === nativePackages.button && e.p.number === '1' && e.p.type === 'tht',
      );
      const other = ends.find((e) => !contacts.includes(e));
      if (
        contacts.length === 2 &&
        contacts[0].fp === contacts[1].fp &&
        ends.every((e) => inside(e.p.pos, board.ring))
      ) {
        const p = other.p;
        const [q, repeat] = contacts
          .map((e) => e.p)
          .sort((a, b) => distance(a.pos, p.pos) - distance(b.pos, p.pos));
        jobs.push({
          net,
          fp: other.fp,
          p,
          q,
          repeat,
          external: true,
          length: distance(p.pos, q.pos),
        });
        continue;
      }
    }
    if (
      !route ||
      ends.length !== 2 ||
      !ends.every(({ p }) => p.polygons.F?.length && inside(p.pos, board.ring))
    ) {
      blocked.push(net);
      continue;
    }
    const [{ fp, p }, { p: q }] = ends;
    jobs.push({
      net,
      fp,
      p,
      q,
      external: ends.some((e) => !selected.includes(e.fp)),
      length: distance(p.pos, q.pos),
    });
  }
  jobs.sort((a, b) => a.length - b.length);
  const candidates = [jobs, [...jobs].reverse()];
  if (jobs.some((j) => j.external) && jobs.some((j) => !j.external)) {
    candidates.push([...jobs].sort((a, b) => b.external - a.external));
    candidates.push([...jobs].sort((a, b) => b.external - a.external || a.q.pos[0] - b.q.pos[0]));
  }
  const plans = candidates.map((list, i) =>
    trace(board, parts, copper, list, moves, blocked, i >= 2),
  );
  const plan = plans.sort(compare)[0];
  const pending = jobs.filter(
    (j) => plan.blocked.includes(j.net) && !copper.zones.some((z) => z.net === j.net),
  );
  const onlyRepeated =
    pending.length > 0 && pending.every((j) => j.repeat) && pending.length === plan.blocked.length;
  return {
    ...plan,
    onlyRepeated,
    finish: () => finishLayers(board, parts, copper, plan.paths, pending),
  };
}

function trace(board, parts, initial, jobs, moves, skipped, straight) {
  const copper = { ...initial, tracks: initial.tracks.slice() },
    blocked = skipped.slice(),
    paths = [];
  for (const { net, fp, p, q, repeat } of jobs) {
    try {
      const route = repeat
        ? (connectSwitch(board, parts, copper, net, p, q, repeat, straight) ??
          // Nearly aligned pins can be closer than the routing grid's minimum step.
          // Either leg is a valid entry if the bridge clears both contacts.
          connectSwitch(board, parts, copper, net, p, repeat, q, straight))
        : tracePair(fp, p, q, net);
      if (!route) {
        blocked.push(net);
        continue;
      }
      paths.push(route);
      route.points.slice(1).forEach((end, i) =>
        copper.tracks.push({
          start: route.points[i],
          end,
          net,
          width: route.width,
          layer: 'F.Cu',
        }),
      );
    } catch (e) {
      blocked.push(net);
    }
  }
  function tracePair(fp, p, q, net) {
    let points;
    try {
      const seg = connectPads(
        board,
        copper,
        parts,
        fp,
        [{ pad: p.number, net, ends: [q.pos] }],
        (pt) => pt,
      );
      points = [p.pos, ...seg.map((s) => s.end)];
    } catch {
      points = detour(board, parts, copper, net, p.pos, q.pos, straight);
    }
    if (!points) return;
    const context = readRouting(board, fp.ref, copper);
    return validateRoute(context, [['reroute', net, points]]).route;
  }

  const open = jobs.filter((j) => blocked.includes(j.net));
  return { moves, paths, blocked, open };
}
const length = (plan) => plan.paths.reduce((s, r) => s + r.length, 0);
const compare = (a, b) => b.paths.length - a.paths.length || length(a) - length(b);
export function planLayout(board, args = {}) {
  check(
    args.multilayer === undefined || typeof args.multilayer === 'boolean',
    'Expected a boolean multilayer flag.',
  );
  const linked = syncedParts(board);
  const plans = [];
  let error;
  for (const [order, bias] of [
    [-1, 0.2],
    [1, 0],
    [-1, null],
    [0, 0.5],
    [-1, 0.05],
  ]) {
    try {
      const copy = {
        ...board,
        geometry: structuredClone(
          board.geometry.filter((f) => f.$ === 'footprint' || f.$ === 'drawing'),
        ),
        report: structuredClone(board.report),
      };
      const plan = attempt(copy, linked, args, order, bias);
      plans.push(plan);
      if (
        !plan.blocked.length ||
        plan.onlyRepeated ||
        plan.moves.length < 2 ||
        args.route === false
      )
        break;
    } catch (e) {
      error = e;
    }
  }
  if (!plans.length) throw error;
  const ranked = plans.sort(compare);
  // The best front-only placement may trap a pad. Score again after
  // trying the back layer, before committing to a placement.
  let best;
  for (const { finish, onlyRepeated, ...plan } of ranked) {
    if (args.multilayer !== false && plan.blocked.length) {
      const routes = finish(),
        done = new Set(routes.map((r) => r.net));
      plan.paths.push(...routes);
      plan.blocked = plan.blocked.filter((net) => !done.has(net));
      plan.open = plan.open.filter((j) => !done.has(j.net));
    }
    if (!best || compare(plan, best) < 0) best = plan;
    if (!best.blocked.length || args.multilayer === false || args.route === false) break;
  }
  best.open = best.open.map((j) => [j.p.pos, j.q.pos]);
  check(
    best.moves.length || best.paths.length,
    'No new automatic routes. The placement helper skips multi-pad nets and existing copper. Use read_pcb_routing and an additive script (link, trace, via, toPlane) for remaining connections: ' +
      best.blocked.join(', '),
  );
  return best;
}

// Focus on the proposed parts. Dashed lines are unconnected airwires.
export function drawLayout(canvas, { moves, paths, open }) {
  const points = [
    ...paths.flatMap((p) => p.points),
    ...moves.flatMap(({ box }) => [box.slice(0, 2), box.slice(2)]),
    ...open.flat(),
  ];
  const [l, t, r, b] = bounds(points),
    ctx = canvas.getContext('2d');
  const scale = Math.min((canvas.width - 24) / (r - l || 1), (canvas.height - 24) / (b - t || 1));
  ctx.resetTransform();
  ctx.setLineDash([]);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(scale, scale);
  ctx.translate(-(l + r) / 2, -(t + b) / 2);
  for (const {
    box: [x, y, u, v],
  } of moves) {
    ctx.fillStyle = '#e8e3d9';
    ctx.fillRect(x, y, u - x, v - y);
    ctx.strokeStyle = '#857f73';
    ctx.lineWidth = 1.5 / scale;
    ctx.strokeRect(x, y, u - x, v - y);
  }
  function line(points) {
    ctx.beginPath();
    ctx.moveTo(...points[0]);
    for (const p of points.slice(1)) ctx.lineTo(...p);
    ctx.stroke();
  }
  ctx.lineWidth = 2.3 / scale;
  ctx.lineCap = 'round';
  for (const layer of ['B.Cu', 'F.Cu']) {
    ctx.strokeStyle = layer === 'B.Cu' ? '#2368a2' : '#b34925';
    for (const path of paths)
      for (let i = 1; i < path.points.length; i++)
        if ((path.layers?.[i - 1] ?? 'F.Cu') === layer) line([path.points[i - 1], path.points[i]]);
  }
  for (const path of paths)
    for (const via of path.vias || []) {
      ctx.beginPath();
      ctx.arc(...via.pos, Math.max(3.4 / scale, via.diameter / 2), 0, Math.PI * 2);
      ctx.fillStyle = '#fff7da';
      ctx.fill();
      ctx.strokeStyle = '#785311';
      ctx.lineWidth = 2 / scale;
      ctx.stroke();
    }
  ctx.setLineDash([5 / scale, 4 / scale]);
  ctx.lineWidth = 1.6 / scale;
  ctx.strokeStyle = '#585754';
  for (const pts of open) line(pts);
  ctx.setLineDash([]);
}

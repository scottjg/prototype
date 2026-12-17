// Accept a validated footprint spec or a template from the live board.
// Neither raw KiCad text nor arbitrary model-provided nets enter the editor.
import { parse, readCopper, inferBoard } from './kicad.mjs';
import { gap, polyGap } from './pcb-routing.mjs';
import { partGeometry, resolveTargets, connectPads } from './footprint-route.mjs';
import { inside } from './pcb-placement.mjs';

const round = (n) => Math.round(n * 1e6) / 1e6;
const check = (ok, why) => {
  if (!ok) throw Error(why);
};
const parts = (board) => board.geometry.filter((f) => f.$ === 'footprint');
const polygons = (p) =>
  Object.values(p.polygons)
    .flat()
    .map((poly) => poly.outline);
const edges = (ring) => ring.map((a, i) => [a, ring[(i + 1) % ring.length]]);

// Direct additions have no symbol to remove. Only rip up a private
// GPIO route when its two endpoints are this part and the MCU.
export function boardOnlyParts(board) {
  return parse(board.source)
    .filter(
      (f) =>
        f[0] === 'footprint' &&
        !f.some((p) => p[0] === 'path') &&
        f.some((p) => p[0] === 'attr' && p.includes('board_only')) &&
        f.some((p) => p[0] === 'property' && ['Bench source', 'Bench body'].includes(p[1])),
    )
    .map((f) => f.find((p) => p[0] === 'property' && p[1] === 'Reference')?.[2]);
}
export function proposeRemoval(board, { ref }) {
  check(
    boardOnlyParts(board).includes(ref),
    'Choose a board-only addition. Use get_schematic and removePart for linked parts.',
  );
  const fps = parts(board),
    fp = fps.find((f) => f.ref === ref);
  check(
    fp && !fp.locked && fps.filter((f) => f.ref === ref).length === 1,
    'Select one unlocked part.',
  );
  const root = parse(board.source),
    copper = readCopper(board.source),
    remove = [fp.id],
    pins = [];
  for (const net of new Set(fp.pads.map((p) => p.net).filter(Boolean))) {
    if (['/+3V3', '/GND'].includes(net)) {
      check(
        copper.zones.some((z) => z.net === net) &&
          fp.pads.filter((p) => p.net === net).every((p) => p.type === 'tht'),
        'Cannot isolate a shared supply trace.',
      );
      continue;
    }
    const match = /^unconnected-\((U\d+)-IO\d+-Pad(\d+)\)$/.exec(net);
    const others = fps
      .filter((p) => p !== fp)
      .flatMap((f) => f.pads.filter((p) => p.net === net).map((p) => ({ f, p })));
    const [{ f, p } = {}] = others;
    check(
      match &&
        others.length === 1 &&
        !f.locked &&
        f.ref === match[1] &&
        p.number === match[2] &&
        !copper.arcs &&
        !copper.zones.some((z) => z.net === net),
      'Cannot isolate shared or unsupported signal ' + net,
    );
    pins.push({ moduleId: f.id, pad: p.number, net });
    for (const n of root.filter(
      (n) => ['segment', 'via'].includes(n[0]) && n.some((p) => p[0] === 'net' && p[1] === net),
    )) {
      const id = n.find((p) => p[0] === 'uuid')?.[1];
      check(
        id && !n.some((p) => p[0] === 'locked' && p[1] !== 'no'),
        'Locked or missing copper on ' + ref,
      );
      remove.push(id);
    }
  }
  return { board, ref, removal: { remove, pins } };
}

export function inputPins(board) {
  const fps = parts(board),
    pads = fps.flatMap((f) => f.pads);
  const mcu = fps.find((f) => /:ESP32-S3-WROOM-1U?$/.test(f.footprint));
  if (!mcu || mcu.locked) return [];
  // Supported general-purpose pins on the module's accessible lower edge.
  return mcu.pads
    .flatMap((p) => {
      const gpio = Number(/^IO(9|10|11|12|13|14|21|47|48)_/.exec(p.pinFunction)?.[1]);
      if (
        !gpio ||
        p.net !== 'unconnected-(' + mcu.ref + '-IO' + gpio + '-Pad' + p.number + ')' ||
        pads.some((q) => q !== p && q.net === p.net)
      )
        return [];
      return [{ gpio, pad: p.number, pos: p.pos, module: mcu.ref, moduleId: mcu.id, net: p.net }];
    })
    .sort((a, b) => Math.abs(a.pos[0] - mcu.pos[0]) - Math.abs(b.pos[0] - mcu.pos[0]));
}

export function proposeAddition(board, { copy_from, at_mm, mode, gpio, connections }, spec = null) {
  const fps = parts(board),
    matches = fps.filter((f) => f.ref === copy_from);
  const [l, t, r, b] = board.report.bounds;
  const fp = spec ? partGeometry(spec, [(l + r) / 2, (t + b) / 2]) : matches[0];
  const prefix = spec?.prefix || /^([A-Z]+)\d+$/.exec(fp?.ref)?.[1];
  if (!spec) {
    check(matches.length === 1, 'Choose one existing footprint by reference.');
    const original = inferBoard(board.source).placements[copy_from];
    check(!original.template && !original.body, 'Copy an original footprint.');
    check(
      prefix &&
        fp.side === 'F' &&
        !fp.locked &&
        fp.pads.length &&
        fp.pads.length <= 8 &&
        !fp.footprint.startsWith('MountingHole:'),
      'Choose an unlocked front-side part with 1 to 8 pads.',
    );
  }
  let n = 1;
  while (fps.some((f) => f.ref === prefix + n)) n++;
  const ref = prefix + n;
  check(
    ['gpio_input', 'unwired'].includes(mode) || (spec && mode === 'connect'),
    'Choose a supported connection mode.',
  );
  check(!connections || mode === 'connect', 'Use connect mode for named pad connections.');
  const targets = mode === 'connect' ? resolveTargets(fps, spec, connections) : null;
  const wired = mode === 'gpio_input';
  check(wired || gpio === undefined, 'Do not specify a GPIO for an unwired part.');
  const copper = readCopper(board.source);
  check(
    !copper.arcs && !copper.zones.some((z) => z.keepout || !z.layer || z.layer === 'F.Cu'),
    'Unsupported copper zones, arcs or keepouts.',
  );
  const pins = wired
    ? inputPins(board).filter((p) => gpio === undefined || gpio === p.gpio)
    : [null];
  if (wired) {
    if (spec)
      check(
        prefix === 'SW' &&
          [2, 4].includes(fp.pads.length) &&
          ['1', '2'].every(
            (num) =>
              fp.pads.filter((p) => p.number === num && p.type === 'tht').length ===
              fp.pads.length / 2,
          ),
        'GPIO input needs a normally open through-hole switch with contacts numbered 1 and 2.',
      );
    else
      check(
        fp.footprint === 'Button_Switch_THT:SW_PUSH_6mm' &&
          fp.angle === 0 &&
          fp.pads.length === 4 &&
          ['1', '2'].every(
            (num) => fp.pads.filter((p) => p.number === num && p.type === 'tht').length === 2,
          ),
        'Automatic GPIO routing needs a 6 mm through-hole button in its original orientation.',
      );
    check(
      pins.length,
      'GPIO unavailable or already in use. Pick an unused input from get_pcb_placement.',
    );
  }
  const ground =
    wired &&
    fps.find((f) => f.id === pins[0].moduleId).pads.find((p) => /^GND(?:_|$)/.test(p.pinFunction))
      ?.net;
  if (wired) check(ground && copper.zones.some((z) => z.net === ground), 'Missing ground plane.');
  const candidates = [];
  if (at_mm !== undefined)
    check(
      Array.isArray(at_mm) && at_mm.length === 2 && at_mm.every(Number.isFinite),
      'Use an absolute [x,y] anchor in mm.',
    );
  for (const pin of pins) {
    if (at_mm) candidates.push({ pin, at: at_mm });
    else if (pin) {
      const mcu = fps.find((f) => f.id === pin.moduleId);
      const y = Math.ceil((mcu.bbox[3] + fp.pos[1] - fp.bbox[1] + 0.75) * 2) / 2;
      for (const pad of fp.pads.filter((p) => p.number === '1'))
        candidates.push({ pin, at: [pin.pos[0] - pad.pos[0] + fp.pos[0], y] });
    } else {
      // Prefer open space close to the template, with a short bounded search.
      for (let x = l + 2; x < r && candidates.length < 3000; x += 1.5)
        for (let y = t + 2; y < b && candidates.length < 3000; y += 1.5)
          candidates.push({ pin, at: [x, y] });
      const target = targets?.[0].ends[0] || fp.center || fp.pos;
      const dist = ({ at }) => Math.hypot(at[0] - target[0], at[1] - target[1]);
      candidates.sort((a, b) => dist(a) - dist(b));
    }
  }
  function plan({ pin, at }) {
    const to = at.map(round),
      delta = to.map((v, i) => v - fp.pos[i]);
    const shift = (p) => p.map((v, i) => round(v + delta[i % 2]));
    const box = checkLanding(board, copper, fps, fp, shift);
    const addition = { templateId: fp.id, copy_from, ref, to };
    if (spec) addition.spec = spec;
    if (targets) {
      addition.routes = connectPads(board, copper, fps, fp, targets, shift);
      addition.connections = targets.map(({ ends, ...target }) => target);
    }
    if (pin) {
      const ends = fp.pads
        .filter((p) => p.number === '1')
        .map((p) => shift(p.pos))
        .sort((a, b) => Math.abs(a[0] - pin.pos[0]) - Math.abs(b[0] - pin.pos[0]));
      const [a, b] = ends,
        dx = Math.abs(a[0] - pin.pos[0]);
      check(
        !b || Math.abs(a[1] - b[1]) < 1e-6 || Math.abs(a[0] - b[0]) < 1e-6,
        'Repeated switch contacts must share an axis.',
      );
      check(
        a[1] - pin.pos[1] - dx > 1.1,
        'Choose a position closer to the selected GPIO or omit at_mm.',
      );
      const points = [
        pin.pos,
        ...(dx > 0.000001 ? [[pin.pos[0], round(a[1] - dx)]] : []),
        a,
        ...(b ? [b] : []),
      ];
      check(
        !copper.tracks.some((t) => t.net === pin.net) &&
          !copper.vias.some((v) => v.net === pin.net),
        'GPIO already routed.',
      );
      for (let i = 1; i < points.length; i++) {
        const u = points[i - 1],
          v = points[i];
        for (const f of fps)
          for (const p of f.pads)
            if (p.net !== pin.net)
              for (const poly of polygons(p))
                check(polyGap(u, v, poly) >= 0.3, 'Trace conflicts with ' + f.ref + '.' + p.number);
        for (const p of fp.pads.filter((p) => p.number === '2'))
          for (const poly of polygons(p))
            check(polyGap(u, v, poly.map(shift)) >= 0.3, 'Trace conflicts with new ground pad.');
        for (const tr of copper.tracks)
          if (tr.layer === 'F.Cu')
            check(gap(u, v, tr.start, tr.end) >= tr.width / 2 + 0.3, 'Trace crosses ' + tr.net);
        for (const via of copper.vias)
          check(
            gap(u, v, via.pos, via.pos) >= via.diameter / 2 + 0.3,
            'Trace conflicts with a via.',
          );
        for (const ring of [...board.holes, ...copper.keepouts])
          check(polyGap(u, v, ring) > 0.3, 'Trace crosses a cutout or keepout.');
      }
      Object.assign(addition, { pin, ground, points });
    }
    return { board, ref, to, box, addition };
  }
  let reason;
  for (const candidate of candidates) {
    try {
      return plan(candidate);
    } catch (err) {
      reason = err.message;
    }
  }
  throw Error('No clear placement. ' + (reason || 'Specify a different anchor.'));
}

// Shared by new footprints and parts already staged by schematic sync.
export function checkLanding(board, copper, fps, fp, shift) {
  const box = shift(fp.bbox),
    [x, y, x2, y2] = box;
  const corners = [
    [x, y],
    [x2, y],
    [x2, y2],
    [x, y2],
  ];
  check(
    corners.every((p) => inside(p, board.ring)) &&
      edges(corners).every(
        ([a, b]) =>
          edges(board.ring).every(([c, d]) => gap(a, b, c, d) > 0.25) &&
          [...board.holes, ...copper.keepouts].every((h) => polyGap(a, b, h) > 0.25),
      ),
    'Footprint crosses the board edge or a cutout.',
  );
  const overlap = fps.find(
    (f) =>
      f.bbox[0] < x2 + 0.25 &&
      f.bbox[2] > x - 0.25 &&
      f.bbox[1] < y2 + 0.25 &&
      f.bbox[3] > y - 0.25,
  );
  check(!overlap, 'Footprint overlaps ' + overlap?.ref + '.');
  for (const p of fp.pads)
    for (const poly of polygons(p)) {
      const ring = poly.map(shift);
      for (const tr of copper.tracks)
        check(
          polyGap(tr.start, tr.end, ring) >= tr.width / 2 + 0.2,
          'Pad conflicts with ' + tr.net + ' copper.',
        );
      for (const v of copper.vias)
        check(polyGap(v.pos, v.pos, ring) >= v.diameter / 2 + 0.2, 'Pad too close to a via.');
    }
  return box;
}

import { modelProperty, encodeModel } from './component.mjs';
// A data-only footprint builder. Coordinates are millimetres, viewed from
// above, with the package body centred at the origin and +Y pointing down.
const check = (ok, message) => {
  if (!ok) throw Error(message);
};
const round = (v) => Math.round(v * 1e5) / 1e5;
function dimension(value, min, max, label) {
  check(
    Number.isFinite(value) && value >= min && value <= max,
    'Invalid ' + label + ' (' + min + ' to ' + max + ' mm).',
  );
  return round(value);
}
function tuple(values, n, label) {
  check(
    Array.isArray(values) && values.length === n,
    'Expected ' + n + ' dimensions for ' + label + '.',
  );
  return values.map((v) => dimension(v, -250, 250, label));
}
function identifier(v, re, label) {
  check(typeof v === 'string' && re.test(v), 'Invalid ' + label + '.');
  return v;
}
export function footprintSpec(raw) {
  const name = identifier(
    raw.name,
    /^[a-zA-Z0-9][a-zA-Z0-9_.+-]{0,69}$/,
    'part name. Use a short ASCII identifier',
  );
  const prefix = identifier(raw.prefix, /^[A-Z]{1,4}$/, 'reference prefix');
  const body = tuple(raw.body_mm, 3, 'body width, depth, height');
  check(
    body[0] > 0 && body[1] > 0 && body[2] >= 0,
    'Body needs positive width and depth. Use zero if height is unknown.',
  );
  const courtyard = tuple(raw.courtyard_mm, 4, 'courtyard');
  const [l, t, r, b] = courtyard;
  check(
    l <= -body[0] / 2 && r >= body[0] / 2 && t <= -body[1] / 2 && b >= body[1] / 2,
    'Courtyard must enclose the centered body.',
  );
  check(
    Number.isInteger(raw.page) && raw.page >= 1 && raw.page <= 10000,
    'Supply the PDF page with the package drawing.',
  );
  check(
    typeof raw.evidence === 'string' && raw.evidence.trim() && raw.evidence.length <= 900,
    'Identify the drawing, orientation and assumptions in up to 900 characters.',
  );
  check(
    Array.isArray(raw.pads) && raw.pads.length > 0 && raw.pads.length <= 128,
    'Use 1 to 128 pads.',
  );
  const pads = raw.pads.map((p, i) => {
    const number = identifier(p.number, /^[a-zA-Z0-9_+-]{0,12}$/, 'pad number at index ' + i);
    const [x, y] = tuple(p.at_mm, 2, 'pad center');
    const [w, h] = tuple(p.size_mm, 2, 'pad size');
    const shape = identifier(p.shape, /^(rect|circle|oval|roundrect)$/, 'pad shape');
    const drill = dimension(p.drill_mm ?? 0, 0, 30, 'drill');
    check(w >= 0.1 && h >= 0.1 && w <= 80 && h <= 80, 'Invalid pad size on ' + number);
    check(shape !== 'circle' || w === h, 'Circle needs equal dimensions on ' + number);
    check(!drill || drill >= 0.15, 'Drill too small.');
    if (!number)
      check(
        shape === 'circle' && drill === w,
        'Unnumbered holes require a circular NPTH pad the size of its drill.',
      );
    else if (drill)
      check(Math.min(w, h) - drill >= 0.299999, 'Allow at least 0.15 mm annular ring on ' + number);
    check(
      x - w / 2 >= l - 1e-6 &&
        x + w / 2 <= r + 1e-6 &&
        y - h / 2 >= t - 1e-6 &&
        y + h / 2 <= b + 1e-6,
      'Courtyard misses pad ' + number,
    );
    return { number, x, y, w, h, shape, drill };
  });
  for (const [i, p] of pads.entries())
    for (const q of pads.slice(0, i)) {
      const radius = (a) =>
        a.shape === 'rect' ? 0 : Math.min(a.w, a.h) * (a.shape === 'roundrect' ? 0.25 : 0.5);
      const rad = radius(p) + radius(q);
      const dx = Math.max(0, Math.abs(p.x - q.x) - (p.w + q.w) / 2 + rad);
      const dy = Math.max(0, Math.abs(p.y - q.y) - (p.h + q.h) / 2 + rad);
      check(
        Math.hypot(dx, dy) - rad >= 0.149999,
        'Pads ' + p.number + ' and ' + q.number + ' overlap or have less than 0.15 mm clearance.',
      );
    }
  check(
    pads.some((p) => p.number),
    'Include at least one electrical pad.',
  );
  return { name, prefix, page: raw.page, evidence: raw.evidence.trim(), body, courtyard, pads };
}

export function serializeFootprint(spec, placement) {
  const {
    name,
    body: [w, d, height],
    courtyard,
    pads,
  } = spec;
  const id = () => '(uuid "' + crypto.randomUUID() + '")';
  const placed = !!placement,
    ref = placement?.ref || 'REF**';
  const property = (k, v, y, layer = 'F.Fab') =>
    '  (property "' +
    k +
    '" "' +
    v +
    '" (at 0 ' +
    y +
    ') (layer "' +
    layer +
    '") (hide yes) ' +
    id() +
    ' (effects (font (size 0.8 0.8) (thickness 0.12))))';
  const rect = ([l, t, r, b], layer, width) =>
    '  (fp_rect (start ' +
    l +
    ' ' +
    t +
    ') (end ' +
    r +
    ' ' +
    b +
    ') (stroke (width ' +
    width +
    ') (type solid)) (fill no) (layer "' +
    layer +
    '") ' +
    id() +
    ')';
  const lines = [
    '(footprint "' + (placed ? 'Bench:' : '') + name + '"',
    ...(!placed ? ['  (version 20241229)', '  (generator "bench")'] : []),
    '  (layer "F.Cu")',
    ...(placed ? ['  (uuid "' + placement.id + '")', '  (at ' + placement.to.join(' ') + ')'] : []),
    property('Reference', ref, round(courtyard[1] - 1), 'F.SilkS'),
    property('Value', placement?.value || name, round(courtyard[3] + 1)),
    ...(placed
      ? [property('Bench body', [w, d, height, placement.pin ? 'switch' : 'package'].join(' '), 0)]
      : []),
    ...(spec.model ? [modelProperty(encodeModel(spec))] : []),
    ...(placement?.path
      ? [
          '  (path "' + placement.path + '")',
          '  (sheetname "/")',
          '  (sheetfile "Bench-01.kicad_sch")',
        ]
      : []),
    '  (attr ' +
      (pads.some((p) => p.drill && p.number) ? 'through_hole' : 'smd') +
      (placed && !placement.path ? ' board_only' : '') +
      ')',
    rect([-w / 2, -d / 2, w / 2, d / 2], 'F.Fab', 0.1),
    rect(courtyard, 'F.CrtYd', 0.05),
  ];
  for (const p of pads) {
    const type = !p.number ? 'np_thru_hole' : p.drill ? 'thru_hole' : 'smd';
    const layers = p.drill ? '"*.Cu" "*.Mask"' : '"F.Cu" "F.Paste" "F.Mask"';
    const net = p.number && placement?.nets?.get(p.number);
    lines.push(
      '  (pad "' +
        p.number +
        '" ' +
        type +
        ' ' +
        p.shape +
        ' (at ' +
        p.x +
        ' ' +
        p.y +
        ') (size ' +
        p.w +
        ' ' +
        p.h +
        ')' +
        (p.drill ? ' (drill ' + p.drill + ')' : '') +
        ' (layers ' +
        layers +
        ')' +
        (p.shape === 'roundrect' ? ' (roundrect_rratio 0.25)' : '') +
        (net ? ' (net ' + JSON.stringify(net) + ')' : '') +
        ' ' +
        id() +
        ')',
    );
  }
  return [...lines, ')', ''].join('\n');
}

import { controlKind, nativePackages } from './controls.mjs';
import ledProgram from './model/led.json' with { type: 'json' };
import { decodeModel, resolveDevices } from './component.mjs';
// KiCad S-expressions. Parse only data, never evaluate strings from a board.
export function parse(source, kind = 'kicad_pcb', spans = false) {
  if (source.length > 8 * 1024 * 1024) throw Error('Board exceeds 8 MiB.');
  const root = [],
    stack = [root];
  const tokens = /\s+|;[^\n]*|[()]|"(?:\\.|[^"\\])*"|[^\s()";]+/gy;
  let end = 0,
    token;
  while ((token = tokens.exec(source))) {
    end = tokens.lastIndex;
    const t = token[0],
      list = stack.at(-1);
    if (t === '(') {
      if (stack.length > 128) throw Error('Too many nested lists.');
      const child = [];
      if (spans) child.start = end - 1;
      list.push(child);
      stack.push(child);
    } else if (t === ')') {
      if (stack.length === 1) throw Error('Unexpected closing parenthesis.');
      if (spans) list.end = end;
      stack.pop();
    } else if (t[0] === '"') list.push(t.slice(1, -1).replace(/\\(["\\])/g, '$1'));
    else if (!/^[\s;]/.test(t)) list.push(t);
  }
  if (end !== source.length || stack.length !== 1 || root.length !== 1 || root[0]?.[0] !== kind)
    throw Error('Expected a complete KiCad .' + kind + ' file.');
  return root[0];
}

const all = (obj, tag) => obj.filter((v) => Array.isArray(v) && v[0] === tag);
const field = (obj, tag) => all(obj, tag)[0]?.[1];
const property = (fp, key) => all(fp, 'property').find((p) => p[1] === key)?.[2];
const unique = (values) => [...new Set(values)];
const mm = (x) => Math.round(x * 1e5) / 1e5;
function one(items, description) {
  if (items.length !== 1)
    throw Error(description + ' — expected one match, found ' + items.length + '.');
  return items[0];
}

function readBoard(source) {
  const board = parse(source);
  // Rounded rectangular Bench outline. KiCad stores footprint-relative pad positions.
  const outline = board.filter(
    (g) => ['gr_line', 'gr_arc', 'gr_rect'].includes(g[0]) && field(g, 'layer') === 'Edge.Cuts',
  );
  const points = outline.flatMap((g) => [...all(g, 'start'), ...all(g, 'end')]);
  const bounds = (i) => {
    const axis = points.map((p) => Number(p[i]));
    return [Math.min(...axis), Math.max(...axis)];
  };
  const [x0, x1] = bounds(1),
    [y0, y1] = bounds(2);
  if (!(x1 > x0 && y1 > y0)) throw Error('Could not locate the board outline on Edge.Cuts.');
  const netNames = new Map(all(board, 'net').map((n) => [n[1], n[2]]));
  const parts = all(board, 'footprint').map((fp) => {
    const ref = property(fp, 'Reference'),
      value = property(fp, 'Value');
    const [, x, y, angle = 0] = one(all(fp, 'at'), 'Location of ' + ref);
    const a = (Number(angle) * Math.PI) / 180,
      c = Math.cos(a),
      s = Math.sin(a);
    const lands = all(fp, 'pad').map((p) => {
      const [, dx, dy] = one(all(p, 'at'), 'Pad location on ' + ref);
      const label = all(p, 'net')[0];
      // KiCad 10 uses a net name. Older files may also give a numeric net ID.
      const net = label?.[2] ?? netNames.get(label?.[1]) ?? label?.[1];
      const func = field(p, 'pinfunction') || '';
      return {
        ref,
        num: p[1],
        net,
        func,
        x: +dx,
        y: +dy,
        w: +all(p, 'size')[0]?.[1],
        h: +all(p, 'size')[0]?.[2],
        drill: +field(p, 'drill') || 0,
        center: [mm(x - x0 + c * dx + s * dy), mm(y - y0 - s * dx + c * dy)],
      };
    });
    const template = property(fp, 'Bench source');
    const dims = property(fp, 'Bench body');
    let body;
    if (dims && fp[1].startsWith('Bench:')) {
      const [w, d, height, kind] = dims.split(' ');
      if (
        template ||
        !/^([A-Z]{1,4})\d+$/.test(ref) ||
        ![w, d, height].every((n) => Number(n) >= 0 && Number(n) <= 250) ||
        !Number(w) ||
        !Number(d) ||
        !(kind === 'package' || kind === 'switch')
      )
        throw Error('Invalid package geometry for ' + ref);
      body = { w: Number(w), d: Number(d), height: Number(height), button: kind === 'switch' };
    }
    const encoded = property(fp, 'Bench model');
    // Native meshes keep their original geometry. Supply the generated
    // program asset unless the user has saved a replacement on this pad set.
    let model;
    if (fp[1] === nativePackages.led) {
      model = encoded
        ? decodeModel(encoded, {
            body: [6, 6, 12],
            pads: lands.map((p) => ({ ...p, number: p.num })),
          })
        : {
            shapes: [
              {
                name: 'LED',
                pos: [0, 0, 5],
                size: [5, 5, 10],
                radius: 2.45,
                base: '#af560e',
                lit: '#ffbd19',
              },
            ],
            program: ledProgram,
          };
    }
    if (encoded && body) {
      body.model = decodeModel(encoded, {
        body: [body.w, body.d, body.height],
        pads: lands.map((p) => ({ ...p, number: p.num })),
      });
    }
    return {
      ref,
      value,
      library: fp[1],
      lands,
      pads: lands.filter((p) => p.num),
      placement: {
        ...(template ? { template } : {}),
        ...(body ? { body } : {}),
        ...(model ? { model, embedded: !!encoded } : {}),
        x: mm(x - x0),
        z: mm(y - y0),
        angle: Number(angle),
        layer: field(fp, 'layer'),
        footprint: fp[1],
      },
    };
  });
  const thickness = Number(field(all(board, 'general')[0] || [], 'thickness') ?? 1.6);
  if (!Number.isFinite(thickness) || thickness <= 0 || thickness > 10)
    throw Error('Unsupported PCB thickness.');
  return { thickness, size: [mm(x1 - x0), mm(y1 - y0)], origin: [x0, y0], parts };
}

export function componentPackage(source, ref) {
  const part = one(
    readBoard(source).parts.filter((p) => p.ref === ref),
    ref,
  );
  const native = !!part.placement.model;
  const body = native
    ? { w: 6, d: 6, height: 12, model: part.placement.model }
    : part.placement.body;
  if (!body || body.button || part.placement.layer !== 'F.Cu')
    throw Error('Select a front-side package generated in Claude CAD.');
  return {
    native,
    value: part.value,
    name: native ? part.library : part.library.slice(6),
    body: [body.w, body.d, body.height],
    model: body.model,
    pads: part.lands.map(({ num: number, x, y, w, h, drill, func, net }) => ({
      number,
      x,
      y,
      w,
      h,
      drill,
      func,
      net,
    })),
  };
}

export function inferBoard(source) {
  const { size, origin, parts, thickness } = readBoard(source);
  const mcu = one(
    parts.filter((p) => /:ESP32-S3-WROOM-1(?:U)?$/.test(p.library)),
    'ESP32-S3 module',
  );
  const byNet = new Map();
  for (const pad of mcu.pads) {
    if (!pad.net) continue;
    if (!byNet.has(pad.net)) byNet.set(pad.net, []);
    byNet.get(pad.net).push(pad);
  }
  function rail(pattern, name) {
    return one(
      unique(mcu.pads.filter((p) => p.net && pattern.test(p.func)).map((p) => p.net)),
      name,
    );
  }
  const ground = rail(/^GND(?:_|$)/, 'Module ground'),
    vcc = rail(/^3V3(?:_|$)/, 'Module supply');
  if (ground === vcc) throw Error('Module supply and ground share a net.');
  function signal(net, label) {
    const pin = one(byNet.get(net) ?? [], label + ' on ' + net + ' needs a unique MCU pad');
    const match = /^(?:GPIO|IO)(\d+)(?:_\d+)?$/.exec(pin.func);
    if (!match || Number(match[1]) > 48)
      throw Error(label + ' does not reach a recognized ESP32-S3 GPIO.');
    return { net, gpio: Number(match[1]), pad: pin.num };
  }
  function center(part) {
    // Generated packages use the body center as their origin. Asymmetric pads
    // must not move the hit target or the case plunger away from that center.
    if (part.placement.body) return [part.placement.x, part.placement.z];
    return [0, 1].map((i) =>
      mm(part.pads.reduce((sum, p) => sum + p.center[i], 0) / part.pads.length),
    );
  }
  function button(sw) {
    const { ref } = sw;
    const contacts = unique(sw.pads.map((p) => p.num)).map((num) =>
      one(unique(sw.pads.filter((p) => p.num === num).map((p) => p.net)), ref + ' pad ' + num),
    );
    if (contacts.length !== 2 || !contacts.includes(ground))
      throw Error('Expected ' + ref + ' between a GPIO and ground.');
    return {
      ...signal(
        contacts.find((net) => net !== ground),
        ref,
      ),
      center: center(sw),
      active: 'low',
    };
  }
  function jumper(header) {
    const pins = ['1', '2', '3'].map((num) =>
      one(
        header.pads.filter((p) => p.num === num),
        header.ref + ' pin ' + num,
      ),
    );
    if (pins[1].net !== ground)
      throw Error(header.ref + ' center pin must connect to module ground.');
    return {
      center: center(header),
      pins: pins.map((p, i) => ({
        pin: Number(p.num),
        center: p.center,
        ...(i === 1 ? { net: ground, gpio: null } : signal(p.net, header.ref + '.' + p.num)),
      })),
    };
  }
  function ledControl(led) {
    // Traverse only a single LED series resistor. Do not follow unrelated pull-ups
    // into the rest of the board, or guess a signal from the spelling of a net.
    // The generated two-pin package has numbered pads without KiCad pin functions.
    const terminalPad = (p, func, num) => (p.func ? p.func.split('_')[0] === func : p.num === num);
    const anode = one(
      led.pads.filter((p) => terminalPad(p, 'A', '2')),
      led.ref + ' anode',
    );
    const cathode = one(
      led.pads.filter((p) => terminalPad(p, 'K', '1')),
      led.ref + ' cathode',
    );
    const high = cathode.net === ground,
      low = anode.net === vcc;
    if (high === low) throw Error('Expected ' + led.ref + ' cathode at ground or anode at 3.3 V.');
    const terminal = high ? anode : cathode;
    const series = one(
      parts.filter(
        (p) =>
          /^(?:Resistor_(SMD|THT):R_|Bench:R_)/.test(p.library) &&
          p.pads.length === 2 &&
          p.pads.some((k) => k.net === terminal.net),
      ),
      led.ref + ' series resistor',
    );
    const upstream = one(
      series.pads.filter((p) => p.net && p.net !== terminal.net),
      'Resistor signal',
    );
    const branch = parts.flatMap((p) => p.pads.filter((k) => k.net === terminal.net));
    if (branch.length !== 2)
      throw Error(led.ref + ' has additional connections on its series branch.');
    return {
      ...signal(upstream.net, led.ref + ' via ' + series.ref),
      center: center(led),
      active: high ? 'high' : 'low',
      series: series.ref,
      resistance: series.value,
      terminal: terminal.net,
      returnNet: high ? ground : vcc,
    };
  }
  const infer = { button, led: ledControl, jumper };
  const controls = Object.create(null);
  const used = new Set();
  let hasJumper = false;
  for (const part of parts) {
    const { ref, library, placement, pads } = part;
    const kind = controlKind(library, placement.body);
    if (!kind) {
      if (
        placement.template &&
        !parts.some(
          (t) => t.ref === placement.template && t.library === library && !t.placement.template,
        )
      )
        throw Error('Unsupported template for ' + ref);
      continue;
    }
    // An unwired package can be placed before its circuit is defined.
    if (!pads.some((p) => p.net)) continue;
    if (
      !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(ref) ||
      pads.some((p) => !p.net || !p.center.every(Number.isFinite))
    )
      throw Error('Invalid reference or unconnected pad on ' + ref);
    if (kind === 'jumper' && hasJumper) throw Error('Only one three-pin jumper is supported.');
    if (kind === 'jumper') hasJumper = true;
    const control = { ref, kind, ...infer[kind](part) };
    for (const { gpio } of control.pins ?? [control]) {
      if (gpio == null) continue;
      if (used.has(gpio)) throw Error('The controls must have distinct GPIOs.');
      used.add(gpio);
    }
    controls[ref] = control;
  }
  const placements = Object.fromEntries(parts.map((p) => [p.ref, p.placement]));
  if (Object.keys(placements).length !== parts.length)
    throw Error('Duplicate footprint references.');
  return {
    size,
    origin,
    thickness,
    placements,
    source,
    module: mcu.ref,
    ground,
    devices: resolveDevices(parts, mcu, ground, vcc, used),
    controls,
  };
}

// Read routing identities from the exact KiCad serialization. Geometry alone
// has centerlines but no track UUIDs, which are required for atomic removal.
export function readCopper(source) {
  const pcb = parse(source);
  const pos = (item, key) => all(item, key)[0].slice(1, 3).map(Number);
  const net = (item) => field(item, 'net');
  const tracks = all(pcb, 'segment').map((t) => ({
    id: field(t, 'uuid'),
    net: net(t),
    layer: field(t, 'layer'),
    width: Number(field(t, 'width')),
    start: pos(t, 'start'),
    end: pos(t, 'end'),
    locked: all(t, 'locked').some((v) => v[1] !== 'no'),
  }));
  const vias = all(pcb, 'via').map((v) => ({
    net: net(v),
    pos: pos(v, 'at'),
    diameter: Number(field(v, 'size')),
    drill: Number(field(v, 'drill')),
    layers: all(v, 'layers')[0]?.slice(1),
  }));
  const zones = all(pcb, 'zone').map((z) => ({
    net: net(z),
    layer: field(z, 'layer'),
    keepout: !!all(z, 'keepout').length,
  }));
  const keepouts = all(pcb, 'footprint')
    .flatMap((fp) => all(fp, 'zone'))
    .filter((z) => all(z, 'keepout').length)
    .flatMap((z) =>
      all(z, 'polygon').map((p) =>
        all(all(p, 'pts')[0], 'xy').map((pt) => pt.slice(1, 3).map(Number)),
      ),
    );
  return { tracks, vias, zones, keepouts, arcs: all(pcb, 'arc').length };
}

// Embedded programs run exclusively in the peripheral worker’s QuickJS contexts.
function check(ok, reason) {
  if (!ok) throw Error(reason);
}
const color = (s) => typeof s === 'string' && /^#[a-f\d]{6}$/i.test(s);
const tuple = (p, n) =>
  Array.isArray(p) && p.length === n && p.every((v) => Number.isFinite(v) && Math.abs(v) <= 300);
export function validateModel(model, spec) {
  const { shapes } = model;
  check(
    Array.isArray(shapes) && shapes.length > 0 && shapes.length <= 96,
    'Provide 1–96 model primitives.',
  );
  const names = new Set(),
    lights = [];
  const [w, d, h] = spec.body;
  for (const s of shapes) {
    const { name, base, lit, pos, size, radius, polygon } = s;
    check(
      typeof name === 'string' && /^[A-Za-z][\w.-]{0,39}$/.test(name) && !names.has(name),
      'Give every shape a unique short identifier.',
    );
    names.add(name);
    check(color(base) && (!lit || color(lit)), 'Use #rrggbb colors for ' + name);
    if (lit) lights.push(name);
    check(
      tuple(pos, 3) && tuple(size, 3) && size.every((v) => v >= 0.005),
      'Expected finite mm coordinates and positive dimensions for ' + name,
    );
    check(
      Number.isFinite(radius) && radius >= 0 && radius <= Math.min(...size) / 2,
      'Invalid rounding for ' + name,
    );
    if (polygon) {
      check(
        Array.isArray(polygon) &&
          polygon.length >= 3 &&
          polygon.length <= 64 &&
          polygon.every((p) => tuple(p, 2)),
        'Invalid polygon for ' + name,
      );
      check(
        polygon.every(([x, y]) => Math.abs(x) <= w / 2 + 0.25 && Math.abs(y) <= d / 2 + 0.25),
        'Polygon exceeds package for ' + name,
      );
      let area = 0;
      polygon.forEach(([x, y], i) => {
        const [a, b] = polygon[(i + 1) % polygon.length];
        area += x * b - y * a;
      });
      check(Math.abs(area) > 0.0001, 'Empty polygon for ' + name);
    } else {
      // Leads can extend outside the housing at the actual land positions.
      const xy = pos.slice(0, 2);
      check(
        (Math.abs(xy[0]) + size[0] / 2 <= w / 2 + 0.25 &&
          Math.abs(xy[1]) + size[1] / 2 <= d / 2 + 0.25) ||
          spec.pads.some(
            (p) =>
              Math.abs(xy[0] - p.x) + size[0] / 2 <= p.w / 2 + 0.1 &&
              Math.abs(xy[1] - p.y) + size[1] / 2 <= p.h / 2 + 0.1,
          ),
        'Shape exceeds package or pads: ' + name,
      );
    }
    check(
      pos[2] - size[2] / 2 >= -12 && pos[2] + size[2] / 2 <= (h || 50) + 0.25,
      'Check Z height of ' + name,
    );
  }
  check(lights.length <= 30, 'Use up to 30 emissive shapes.');
  if (model.program) {
    const { script, inputs, outputs, events = [] } = model.program;
    check(
      typeof script === 'string' && script.trim() && script.length <= 14000,
      'Supply one digital program per package.',
    );
    check(Array.isArray(inputs) && Array.isArray(outputs), 'Declare inputs and outputs.');
    const pins = [...inputs, ...outputs];
    check(
      pins.length &&
        pins.length <= 32 &&
        new Set(pins).size === pins.length &&
        pins.every((n) => typeof n === 'string' && n && spec.pads.some((p) => p.number === n)),
      'Use up to 32 distinct physical pad numbers as strings.',
    );
    check(
      Array.isArray(events) &&
        events.length <= 8 &&
        new Set(events).size === events.length &&
        events.every((e) => typeof e === 'string' && /^[a-zA-Z][\w -]{0,22}$/.test(e)),
      'Declare up to eight short interaction names.',
    );
  }
  return lights;
}
export function encodeModel(spec) {
  validateModel(spec.model, spec);
  const text = JSON.stringify(spec.model).replace(
    /[^\x20-\x7e]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
  check(text.length <= 32000 && /^[ -~]+$/.test(text), 'Reduce the size of the component model.');
  return btoa(text);
}
export function decodeModel(data, spec) {
  check(data.length <= 43000, 'Component model too large.');
  const model = JSON.parse(atob(data));
  validateModel(model, spec);
  return model;
}
export function modelProperty(encoded) {
  check(/^[A-Za-z0-9+/=]{1,43000}$/.test(encoded), 'Invalid component data.');
  return (
    '(property "Bench model" "' +
    encoded +
    '" (at 0 0) (layer "F.Fab") (hide yes) (uuid "' +
    crypto.randomUUID() +
    '") (effects (font (size 0.8 0.8) (thickness 0.12))))'
  );
}

// Resolve each physical pad without interpreting user-provided signal names.
export function resolveDevices(parts, mcu, ground, vcc, used = new Set()) {
  const devices = {};
  const resistors = parts.filter(
    (p) => /^(?:Resistor_(SMD|THT):R_|Bench:R_)/.test(p.library) && p.pads.length === 2,
  );
  // Only infer pulls from a resistor directly between the signal and supply.
  function bias(net) {
    if (!net || net === ground || net === vcc || !vcc) return {};
    const rails = resistors.filter((r) => r.pads.some((p) => p.net === net));
    const up = rails.find((r) => r.pads.some((p) => p.net === vcc));
    if (!up || rails.some((r) => r.pads.some((p) => p.net === ground))) return {};
    return { pullup: up.ref };
  }
  const endpoint = (net) => {
    if (!net || net.startsWith('unconnected-')) return;
    if (net === ground || net === vcc) return { level: Number(net === vcc) };
    const pins = mcu.pads.filter((p) => p.net === net);
    if (pins.length !== 1) return;
    const match = /^(?:GPIO|IO)(\d+)(?:_\d+)?$/.exec(pins[0].func);
    if (match && +match[1] <= 48) return { gpio: +match[1], pad: pins[0].num };
  };
  const driversByNet = new Map();
  for (const part of parts) {
    const program = (part.placement.body?.model ?? part.placement.model)?.program;
    if (!program) continue;
    for (const n of program.outputs) {
      const net = part.pads.find((p) => p.num === n)?.net;
      if (!net || net.startsWith('unconnected-')) continue;
      if ([ground, vcc].includes(net) || driversByNet.has(net) || used.has(endpoint(net)?.gpio))
        throw Error('Conflicting digital driver on ' + net);
      driversByNet.set(net, part.ref);
    }
  }
  const source = (net) =>
    driversByNet.has(net) ? { wire: net, driver: driversByNet.get(net) } : endpoint(net);
  function resolve(net) {
    const direct = source(net);
    if (direct) return { net, ...direct, ...bias(net) };
    const series = resistors.filter((r) => r.pads.some((p) => p.net === net));
    if (
      net &&
      series.length === 1 &&
      parts.flatMap((p) => p.pads).filter((p) => p.net === net).length === 2
    ) {
      const r = series[0],
        other = r.pads.find((p) => p.net !== net)?.net;
      const target = source(other);
      if (target) return { net, series: r.ref, upstream: other, ...target };
    }
    return { net, unresolved: true };
  }
  for (const part of parts) {
    const model = part.placement.body?.model ?? part.placement.model;
    if (model?.program) {
      const { program } = model;
      const pins = Object.create(null);
      for (const n of [...program.inputs, ...program.outputs]) {
        const nets = new Set(part.pads.filter((p) => p.num === n).map((p) => p.net));
        check(nets.size === 1, 'Ambiguous wiring on ' + part.ref + '.' + n);
        const [net] = nets;
        if (program.outputs.includes(n)) {
          const gpio = endpoint(net)?.gpio;
          if (gpio != null) {
            check(!used.has(gpio), 'Conflicting digital driver on GPIO ' + gpio);
            used.add(gpio);
          }
          pins[n] = {
            net,
            output: true,
            gpio,
            ...bias(net),
            wire: driversByNet.has(net) ? net : null,
          };
        } else pins[n] = resolve(net);
      }
      devices[part.ref] = {
        program,
        pins,
        shapes: model.shapes.map((s) => s.name),
        lights: model.shapes.filter((s) => s.lit).map((s) => s.name),
      };
    }
  }
  return devices;
}

// Interpret only validated visual effects. Pin semantics belong to the guest.
export function sampleDevices(devices, snapshot) {
  const result = {};
  for (const [ref, { pins, program, lights }] of Object.entries(devices)) {
    const { levels = {}, state = {}, visuals = {}, pixels, screen } = snapshot?.parts[ref] ?? {};
    // Older draw(rows) programs didn't name a surface. Prefer an illuminated
    // display face and leave ambiguous assemblies alone.
    const named = (n) => /screen|display|active_?area|pixel|matrix|panel|oled|lcd/i.test(n);
    const shape =
      pixels &&
      (screen ??
        lights.find(named) ??
        (lights.length === 1 ? lights[0] : devices[ref].shapes.find(named)));
    result[ref] = {
      pins,
      levels,
      state,
      visuals,
      pixels,
      screen: shape,
      lights,
      actions: program.events ?? [],
      outputs: program.outputs,
      lit: lights.filter((name) => visuals[name]?.on).sort(),
      unknown: program.inputs.filter((n) => levels[n] == null),
    };
  }
  return result;
}

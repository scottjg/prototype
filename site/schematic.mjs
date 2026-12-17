import { nativePackages } from './controls.mjs';
// Flat, embedded-symbol KiCad sheets. Only replace validated spans of a
// native serialization, preserving unrelated symbols, wires and their UUIDs.
import ledProgram from './model/led.json' with { type: 'json' };
import { parse } from './kicad.mjs';
import { serializeFootprint } from './footprint.mjs';
const all = (x, k) => x.filter((v) => Array.isArray(v) && v[0] === k);
const get = (x, k) => all(x, k)[0];
const prop = (x, k) => all(x, 'property').find((p) => p[1] === k);
const mm = (n) => Math.round(n * 1e5) / 1e5;
const id = () => crypto.randomUUID();
const uuid = () => '(uuid "' + id() + '")';
const check = (ok, why) => {
  if (!ok) throw Error(why);
};
const key = (p) => p.ref + '.' + p.pin;
const trim = (net) => net.replace(/^\//, '');
const valueOK = (v) =>
  typeof v === 'string' &&
  /^[0-9]+(?:[.][0-9]+)?[rRkKmMunpFΩ]?[0-9]*[FΩ]?$/.test(v) &&
  v.length <= 14;
function patched(source, edits) {
  for (const [node, text] of edits.sort(([a], [b]) => b.start - a.start))
    source = source.slice(0, node.start) + text + source.slice(node.end);
  return source;
}
function symbols(root) {
  const result = new Map();
  for (const item of all(root, 'symbol')) {
    const ref = prop(item, 'Reference')?.[2];
    check(ref && !result.has(ref), 'Expected unique references on a single sheet.');
    result.set(ref, item);
  }
  return result;
}
const netMap = (nets) => new Map(nets.flatMap((n) => n.pins.map((p) => [key(p), n.net])));
function nextRef(used, prefix) {
  for (let i = 1; i <= 9999; i++) if (!used.has(prefix + i)) return prefix + i;
  throw Error('No free reference for ' + prefix);
}
// Follow a removable peripheral through its private series resistors. Rails
// are boundaries. Never infer that another load on a shared net can go too.
const rails = ['+3V3', 'GND'];
function branches(parts, nets) {
  const result = [];
  for (const { ref, footprint } of parts) {
    if (
      !Object.values(nativePackages).includes(footprint) &&
      (!footprint?.startsWith('Bench:') || footprint === 'Bench:R_0603')
    )
      continue;
    const refs = new Set([ref]),
      signals = new Set(),
      ports = new Map();
    let shared = false;
    for (const part of refs) {
      for (const { net, pins } of nets) {
        if (!pins.some((p) => p.ref === part) || rails.includes(trim(net))) continue;
        signals.add(net);
        for (const pin of pins) {
          if (refs.has(pin.ref)) continue;
          if (pin.ref === 'U1' && /^IO\d+$/.test(pin.name)) {
            ports.set(key(pin), 'unconnected-(U1-' + pin.name + '-Pad' + pin.pin + ')');
          } else if (pin.libId === 'Device:R' && pins.length === 2) refs.add(pin.ref);
          else shared = true;
        }
      }
    }
    if (!shared && signals.size)
      result.push({
        ref,
        refs: [...refs],
        signals: [...signals],
        release: Object.fromEntries(ports),
      });
  }
  return result;
}
function removalPlan(sheet, requested) {
  const refs = new Set(),
    signals = new Set(),
    release = new Map();
  for (const ref of requested) {
    if (refs.has(ref)) continue;
    const group = sheet.report.removable.find((p) => p.ref === ref);
    check(
      group,
      'Unsupported or shared part ' + ref + '. Use a root reference from board.removable.',
    );
    group.refs.forEach((r) => refs.add(r));
    group.signals.forEach((n) => signals.add(n));
    for (const [port, n] of Object.entries(group.release)) release.set(port, n);
  }
  return { refs, signals, release };
}
export function readSheet({ source, nets }, spec) {
  const root = parse(source, 'kicad_sch', true),
    items = symbols(root);
  const parts = [...items].map(([ref, s]) => ({
    ref,
    value: prop(s, 'Value')[2],
    footprint: prop(s, 'Footprint')?.[2],
  }));
  // Prefer the original lower-edge fanout, then the right and left rows.
  const order = [
    9, 10, 11, 12, 13, 14, 21, 47, 48, 38, 39, 40, 41, 42, 4, 8, 15, 16, 18, 5, 6, 7, 17,
  ];
  const available = nets
    .filter((n) => n.pins.length === 1 && n.pins[0].noConnect)
    .flatMap(({ pins: [p] }) => {
      const gpio = Number(/^IO(\d+)$/.exec(p.name)?.[1]);
      return p.ref === 'U1' && order.includes(gpio) ? [{ gpio, port: key(p) }] : [];
    });
  available.sort((a, b) => order.indexOf(a.gpio) - order.indexOf(b.gpio));
  const footprint = spec && {
    name: spec.name,
    prefix: spec.prefix,
    ref: nextRef(items, spec.prefix),
    pads: [...new Set(spec.pads.map((p) => p.number).filter(Boolean))],
  };
  return {
    root,
    items,
    source,
    nets,
    report: {
      parts,
      available,
      removable: branches(parts, nets),
      nets: nets
        .filter((n) => !n.pins.every((p) => p.noConnect))
        .map((n) => ({ net: n.net, ports: n.pins.map(key) })),
      footprint,
      api: 'JS body. removePart(ref) removes one root listed in board.removable, its listed series resistors, signal copper and connections. Only remove parts the user wants gone. Controls are optional. led("D3") matches an available native LED or uses the 3mm package (1 cathode to GND, 2 anode through a separate resistor to a free GPIO). button("SW4") matches an available native button or uses the two-pin package (1 to free GPIO, 2 to GND). Only if explicitly requested, use led("D3","3mm") for a generic small red LED or button("SW4","2pin") for a generic two-pin button. Use unused references, connect each pin, combine all grounds in one call. board.available = [{gpio,port}] with U1 pad ports. addPart(board.footprint.ref,{"1":"E","2":"D",...}) adds the latest generated footprint once with a label for EVERY distinct electrical pad. resistor("R8","1k") adds a 0603. connect("NET",board.footprint.ref+".1","R8.2",...) once per net. Use new net names without leading slash, or +3V3/GND. Each new pin must be assigned exactly once. New signals require a part and at least two endpoints, at most one GPIO. Use board.available[i].port, never guess module pad numbers. setValue("R1","470") changes an existing resistor or capacitor. Up to 16 resistors, 24 pins. No placement coordinates.',
    },
  };
}
const font = '(effects(font(size 1.016 1.016)))';
const label = (text, x, y, right = false) =>
  '(label "' +
  text +
  '" (at ' +
  x +
  ' ' +
  y +
  ' ' +
  (right ? 0 : 180) +
  ') (effects(font(size 1 1))(justify ' +
  (right ? 'left' : 'right') +
  ' bottom))' +
  uuid() +
  ')';
function terminal(net, x, y, right = false) {
  const end = mm(x + (right ? 3.81 : -3.81));
  return (
    '(wire(pts(xy ' +
    x +
    ' ' +
    y +
    ')(xy ' +
    end +
    ' ' +
    y +
    '))(stroke(width 0)(type default))' +
    uuid() +
    ')' +
    label(net, end, y, right)
  );
}
function instance(part, root, x, y, rot) {
  const { ref, value, library, footprint, pads, uid } = part;
  const offset = rot ? 2.54 : 5.08;
  return (
    '(symbol(lib_id "' +
    library +
    '")(at ' +
    x +
    ' ' +
    y +
    ' ' +
    rot +
    ')(unit 1)(in_bom yes)(on_board yes)(uuid "' +
    uid +
    '")' +
    '(property "Reference" "' +
    ref +
    '" (at ' +
    x +
    ' ' +
    mm(y - offset) +
    ' ' +
    rot +
    ')' +
    font +
    ')' +
    '(property "Value" "' +
    value +
    '" (at ' +
    x +
    ' ' +
    mm(y + (rot ? 2.54 : -2.54)) +
    ' ' +
    rot +
    ')' +
    font +
    ')' +
    '(property "Footprint" "' +
    footprint +
    '" (at ' +
    x +
    ' ' +
    y +
    ' 0)(hide yes)' +
    font +
    ')' +
    pads.map((n) => '(pin "' + n + '" ' + uuid() + ')').join('') +
    '(instances(project "Bench-01"(path "/' +
    root +
    '"(reference "' +
    ref +
    '")(unit 1)))))'
  );
}
function definition({ library, pads, names, ref }) {
  const name = library.split(':')[1];
  return (
    '(symbol "' +
    library +
    '"(pin_names(offset 1.27))(in_bom yes)(on_board yes)' +
    '(property "Reference" "' +
    ref.match(/^[A-Z]+/)[0] +
    '"(at 0 5.08 0)' +
    font +
    ')(property "Value" "' +
    name +
    '"(at 0 2.54 0)' +
    font +
    ')' +
    '(symbol "' +
    name +
    '_0_1"(rectangle(start -10.16 1.27)(end 10.16 ' +
    mm(-5.08 * pads.length) +
    ')(stroke(width 0.254)(type default))(fill(type background))))' +
    '(symbol "' +
    name +
    '_1_1"' +
    pads
      .map(
        (n, i) =>
          '(pin passive line(at -15.24 ' +
          mm(-2.54 - i * 5.08) +
          ' 0)(length 5.08)(name "' +
          names[n] +
          '" ' +
          font +
          ')(number "' +
          n +
          '" ' +
          font +
          '))',
      )
      .join('') +
    '))'
  );
}
function removeSymbols(sheet, removed, edits, expected, changes) {
  if (!removed.refs.size) return;
  const { root, items } = sheet;
  const erase = new Set();
  const wires = all(root, 'wire').map((w) => ({ w, ends: all(get(w, 'pts'), 'xy') }));
  const same = (a, x, y) => +a[1] === x && +a[2] === y;
  function unlink(ref, number, restore) {
    const s = items.get(ref),
      [, a, b, rot] = get(s, 'at');
    const lib = all(get(root, 'lib_symbols'), 'symbol').find((v) => v[1] === get(s, 'lib_id')[1]);
    const pin = all(lib, 'symbol')
      .flatMap((v) => all(v, 'pin'))
      .find((p) => get(p, 'number')[1] === number);
    check(pin && !get(s, 'mirror'), 'Unsupported pin orientation on ' + ref);
    const [, dx, dy] = get(pin, 'at'),
      theta = (+rot * Math.PI) / 180,
      c = Math.cos(theta),
      t = Math.sin(theta);
    const x = mm(+a + c * dx - t * dy),
      y = mm(+b - t * dx - c * dy);
    const links = wires.filter(({ ends }) => ends.some((p) => same(p, x, y)));
    check(links.length === 1, 'Cannot isolate wiring at ' + ref + '.' + number);
    const {
      w,
      ends: [p, q],
    } = links[0];
    const onWire = ([, u, v]) =>
      u >= Math.min(p[1], q[1]) &&
      u <= Math.max(p[1], q[1]) &&
      v >= Math.min(p[2], q[2]) &&
      v <= Math.max(p[2], q[2]);
    check(
      (p[1] === q[1] || p[2] === q[2]) && !all(root, 'junction').some((j) => onWire(get(j, 'at'))),
      'Refusing to remove branched wiring at ' + ref,
    );
    erase.add(w);
    for (const l of all(root, 'label')) if (onWire(get(l, 'at'))) erase.add(l);
    if (restore)
      edits.push([
        { start: root.end - 1, end: root.end - 1 },
        '(no_connect(at ' + x + ' ' + y + ')' + uuid() + ')',
      ]);
  }
  for (const ref of removed.refs) {
    const s = items.get(ref);
    erase.add(s);
    changes.push('Remove ' + ref + ' · ' + prop(s, 'Value')[2]);
    for (const p of all(s, 'pin')) {
      unlink(ref, p[1], false);
      expected.delete(ref + '.' + p[1]);
    }
  }
  for (const [port, n] of removed.release) {
    unlink('U1', port.split('.')[1], true);
    expected.set(port, n);
  }
  for (const text of all(root, 'text')) {
    if (
      removed.refs.has('JP1') &&
      [
        'JP1     /     MODE',
        '2–3          Timed pulse',
        '1–2          Hold while pressed',
        'Open       Toggle on each press',
      ].includes(text[1])
    )
      erase.add(text);
    for (const ref of removed.refs) {
      if (text[1] === '05   /   ' + prop(items.get(ref), 'Value')[2]) erase.add(text);
    }
  }
  for (const node of erase) edits.push([node, '']);
}
function gpioTerminal(sheet, port, net, edits) {
  const u = sheet.items.get('U1'),
    at = get(u, 'at');
  const lib = all(get(sheet.root, 'lib_symbols'), 'symbol').find(
    (s) => s[1] === get(u, 'lib_id')[1],
  );
  const pin = all(lib, 'symbol')
    .flatMap((s) => all(s, 'pin'))
    .find((p) => get(p, 'number')[1] === port.split('.')[1]);
  check(pin && !+at[3] && !get(u, 'mirror'), 'Unsupported module orientation.');
  const [, dx, dy] = get(pin, 'at'),
    x = mm(+at[1] + Number(dx)),
    y = mm(+at[2] - Number(dy));
  const nc = all(sheet.root, 'no_connect').find(
    (p) => +get(p, 'at')[1] === x && +get(p, 'at')[2] === y,
  );
  check(nc, 'Missing no-connect marker at ' + port);
  edits.push([nc, terminal(net, x, y, +dx > 0)]);
}

// Small through-hole prototypes. The board carries the geometry and
// active-high LED model, so the simulator resolves the actual routed pins.
function peripheral(kind, ref, variant, items) {
  const led = kind === 'led',
    pitch = led ? 2.54 : 6.5;
  check(
    (led ? /^D\d+$/ : /^SW\d+$/).test(ref),
    led ? 'Use a D reference for LEDs.' : 'Use an SW reference for buttons.',
  );
  const library = led ? 'Device:LED' : 'Switch:SW_Push';
  const match = [...items].find(
    ([name, symbol]) =>
      (!variant || variant === name) &&
      get(symbol, 'lib_id')[1] === library &&
      prop(symbol, 'Footprint')?.[2] === nativePackages[kind],
  );
  if (match) {
    const [template, original] = match;
    return {
      kind,
      ref,
      uid: id(),
      value: prop(original, 'Value')[2],
      library,
      template,
      footprint: prop(original, 'Footprint')[2],
      pads: ['1', '2'],
    };
  }
  check(
    variant == null || variant === (led ? '3mm' : '2pin'),
    'Omit the variant to use the available package.',
  );
  const name = led ? 'LED_3mm' : 'SW_Push_2Pin';
  const spec = {
    name,
    body: led ? [3.6, 3.6, 5] : [6, 6, 4.5],
    courtyard: led ? [-2.4, -2, 2.4, 2] : [-4.4, -3.2, 4.4, 3.2],
    pads: [1, 2].map((n) => ({
      number: String(n),
      x: (n - 1.5) * pitch,
      y: 0,
      w: 1.7,
      h: 1.7,
      drill: 1,
      shape: n === 1 ? 'rect' : 'circle',
    })),
  };
  if (led)
    spec.model = {
      shapes: [
        {
          name: 'LED',
          base: '#812b1a',
          lit: '#ff3617',
          pos: [0, 0, 2.5],
          size: [3, 3, 5],
          radius: 1.48,
        },
      ],
      program: ledProgram,
    };
  return {
    kind,
    ref,
    uid: id(),
    value: led ? 'Red 3mm' : 'USER',
    library: led ? 'Device:LED' : 'Switch:SW_Push',
    footprint: 'Bench:' + name,
    pads: ['1', '2'],
    spec,
  };
}
export function editSheet(sheet, ops, spec) {
  check(Array.isArray(ops) && ops.length && ops.length <= 80, 'Use 1–80 schematic operations.');
  const { source, root, report, items } = sheet,
    edits = [],
    added = [],
    changes = [],
    nets = new Map(),
    assigned = new Map();
  const free = new Set(report.available.map((p) => p.port)),
    existing = new Set(sheet.nets.map((n) => trim(n.net)));
  const values = new Map(),
    expected = netMap(sheet.nets);
  const removed = removalPlan(
    sheet,
    ops.filter((x) => x[0] === 'remove').map((x) => x[1]),
  );
  removeSymbols(sheet, removed, edits, expected, changes);
  let custom;
  for (const [op, ref, arg] of ops) {
    if (op === 'remove') continue;
    if (op === 'connect') {
      check(
        typeof ref === 'string' && /^[A-Za-z0-9_+.-]{1,22}$/.test(ref) && !nets.has(ref),
        'Use a unique short net name for each connect call.',
      );
      check(
        !existing.has(ref) || rails.includes(ref),
        'Existing signal ' + ref + ' cannot be reassigned.',
      );
      check(
        Array.isArray(arg) && arg.length >= (rails.includes(ref) ? 1 : 2) && arg.length <= 32,
        'Check endpoint count on ' + ref,
      );
      check(
        arg.filter((p) => free.has(p)).length <= (rails.includes(ref) ? 0 : 1),
        'Do not short GPIOs together or directly to a rail.',
      );
      nets.set(ref, arg);
      for (const port of arg) {
        check(typeof port === 'string' && !assigned.has(port), 'Duplicate connection at ' + port);
        assigned.set(port, ref);
      }
      continue;
    }
    check(
      typeof ref === 'string' && /^[A-Z]{1,4}[1-9]\d{0,3}$/.test(ref),
      'Use an annotated reference.',
    );
    check(!removed.refs.has(ref), 'Cannot reuse a removed reference in this edit.');
    if (op === 'value') {
      const sym = items.get(ref);
      check(
        sym && /^Device:[RC]$/.test(get(sym, 'lib_id')[1]) && valueOK(arg) && !values.has(ref),
        'Choose a resistor or capacitor and a numeric value.',
      );
      const v = prop(sym, 'Value');
      check(v[2] !== arg, 'Value is already ' + arg);
      values.set(ref, arg);
      changes.push(ref + ' · ' + v[2] + ' → ' + arg);
      edits.push([
        v,
        source.slice(v.start, v.end).replace(/^(\(property "Value" )"[^"]*"/, '$1"' + arg + '"'),
      ]);
      continue;
    }
    check(
      !items.has(ref) && !added.some((p) => p.ref === ref),
      'Reference ' + ref + ' already exists.',
    );
    if (op === 'led' || op === 'button') {
      const part = peripheral(op, ref, arg, items);
      added.push(part);
    } else if (op === 'part') {
      const pads = report.footprint?.pads;
      check(!custom, 'Call addPart only once. Use resistor for each series resistor.');
      check(
        spec && pads && spec.name === report.footprint.name,
        'Create the footprint, then call get_schematic again.',
      );
      check(
        pads.length <= 24,
        'This package has ' + pads.length + ' pins. The schematic supports at most 24.',
      );
      // The prefix suggests an annotation. The explicit, unused reference
      // identifies the symbol and every port, including on a later PCB sync.
      check(
        pads.every((p) => typeof arg?.[p] === 'string' && /^[A-Za-z0-9_+./-]{1,16}$/.test(arg[p])),
        'Supply pin names for ' + pads.join(', '),
      );
      custom = {
        ref,
        uid: id(),
        value: spec.name,
        library: 'Bench:' + spec.name + '_' + ref,
        footprint: 'Bench:' + spec.name,
        pads,
        names: arg,
        spec,
      };
      added.push(custom);
    } else {
      check(
        op === 'resistor' && /^R\d+$/.test(ref) && valueOK(arg) && parseFloat(arg) > 0,
        'Use a positive resistor value and R reference.',
      );
      added.push({
        ref,
        uid: id(),
        value: arg,
        library: 'Device:R',
        footprint: 'Bench:R_0603',
        pads: ['1', '2'],
      });
    }
  }
  const ports = new Set(added.flatMap((p) => p.pads.map((n) => p.ref + '.' + n)));
  for (const p of ports) check(assigned.has(p), 'Unassigned pin ' + p);
  for (const [port, net] of assigned) {
    check(free.has(port) || ports.has(port), 'Unknown or occupied pin ' + port);
    if (free.has(port)) gpioTerminal(sheet, port, net, edits);
    expected.set(port, '/' + net);
  }
  const resistors = added.filter((p) => !p.spec && !p.kind);
  function partner(port) {
    const peers = nets.get(assigned.get(port));
    check(peers.length === 2, 'Use a dedicated two-pin signal at ' + port);
    return peers.find((v) => v !== port);
  }
  for (const { kind, ref } of added.filter((p) => p.kind)) {
    if (kind === 'button') {
      check(
        assigned.get(ref + '.2') === 'GND' && free.has(partner(ref + '.1')),
        'Wire ' + ref + ' pin 1 to a free GPIO and pin 2 to GND.',
      );
    } else {
      const [r, pin] = partner(ref + '.2').split('.');
      check(
        assigned.get(ref + '.1') === 'GND' &&
          resistors.some((p) => p.ref === r) &&
          free.has(partner(r + '.' + (pin === '1' ? 2 : 1))),
        'Wire ' + ref + ' pin 1 to GND and pin 2 through a dedicated resistor to a free GPIO.',
      );
    }
  }
  check(resistors.length <= 16, 'At most 16 resistors per sheet extension.');
  for (const p of resistors)
    check(assigned.get(p.ref + '.1') !== assigned.get(p.ref + '.2'), 'Shorted resistor ' + p.ref);
  let extra = '';
  if (added.length) {
    const paper = get(root, 'paper');
    check(
      ['A4', 'A3'].includes(paper[1]) && !all(root, 'sheet').length,
      'Use a flat A4 or A3 Claude CAD project.',
    );
    if (paper[1] === 'A4') edits.push([paper, '(paper "A3")']);
    const used = [...items.values()]
      .filter((p) => !removed.refs.has(prop(p, 'Reference')[2]))
      .map((p) => {
        const [, x, y] = get(p, 'at');
        return [
          +x,
          +y,
          get(p, 'lib_id')[1].startsWith('Bench:') ? 5.08 * all(p, 'pin').length + 4 : 5,
        ];
      });
    function slot(x, depth) {
      for (let y = 38.1; y + depth < 266; y = mm(y + 10.16)) {
        if (used.some(([u, v, h]) => Math.abs(x - u) < 40 && v + h > y - 5 && y + depth > v - 5))
          continue;
        used.push([x, y, depth]);
        return y;
      }
      throw Error('No more space on this schematic sheet.');
    }
    const sheetId = get(root, 'uuid')[1];
    if (custom) {
      const libs = get(root, 'lib_symbols');
      // KiCad may retain an unused definition after deleting the last instance.
      while (all(libs, 'symbol').some((s) => s[1] === custom.library)) custom.library += '_new';
      edits.push([libs, source.slice(libs.start, libs.end - 1) + definition(custom) + ')']);
      const y = slot(381, custom.pads.length * 5.08 + 4);
      extra += instance(custom, sheetId, 381, mm(y - 2.54), 0);
      custom.pads.forEach(
        (n, i) => (extra += terminal(assigned.get(custom.ref + '.' + n), 365.76, mm(y + i * 5.08))),
      );
    }
    for (const p of added.filter((p) => p.kind)) {
      const y = slot(381, 6),
        dx = p.kind === 'button' ? 5.08 : 3.81;
      extra +=
        instance(p, sheetId, 381, y, 0) +
        terminal(assigned.get(p.ref + '.1'), mm(381 - dx), y) +
        terminal(assigned.get(p.ref + '.2'), mm(381 + dx), y, true);
    }
    resistors.forEach((part) => {
      const y = slot(320.04, 5);
      extra +=
        instance(part, sheetId, 320.04, y, 90) +
        terminal(assigned.get(part.ref + '.1'), 316.23, y) +
        terminal(assigned.get(part.ref + '.2'), 323.85, y, true);
    });
    if (paper[1] === 'A4')
      extra +=
        '(text "05   /   ' +
        (custom?.value || 'Expansion') +
        '" (exclude_from_sim no)(at 302.26 22.86 0)(effects(font(size 1.65 1.65)(bold yes))(justify left bottom))' +
        uuid() +
        ')';
    changes.push(...added.map((p) => p.ref + ' · ' + p.value));
  }
  const updated = patched(source, edits).trimEnd().slice(0, -1) + extra + ')';
  const rows = added.length
    ? all(parse('(kicad_sch ' + extra + ')', 'kicad_sch'), 'wire').map(
        (w) => +get(get(w, 'pts'), 'xy')[2],
      )
    : [];
  const height = Math.max(24, Math.max(...rows) - Math.min(...rows));
  const center = values.size === 1 ? get(items.get([...values.keys()][0]), 'at') : null;
  return {
    updated,
    expected,
    added,
    removed: [...removed.refs],
    values,
    changes,
    connections: [...nets].map(([net, p]) => net + '   ' + p.join(' ↔ ')),
    focus: added.length
      ? [350, mm((Math.min(...rows) + Math.max(...rows)) / 2), 56, mm(15 + height / 2)]
      : center
        ? [+center[1], +center[2], 38, 25]
        : null,
  };
}
export function verifySheet(proposal, after) {
  const actual = netMap(after.nets);
  for (const ref of proposal.removed) check(!after.items.has(ref), 'KiCad retained ' + ref);
  check(actual.size === proposal.expected.size, 'Unexpected change to schematic pin count.');
  for (const [port, net] of proposal.expected)
    check(
      actual.get(port) === net,
      'KiCad read back ' + port + ' on ' + actual.get(port) + ' instead of ' + net,
    );
  for (const [ref, value] of proposal.values)
    check(prop(after.items.get(ref), 'Value')[2] === value, 'Could not verify ' + ref + ' value.');
}

// This WASM build merges through-wires and drops junction dots on load.
// Replace the vertical taps on the bundled sheets with equivalent labelled
// stubs. Derive the labels from the horizontal buses, never from pin names.
export function prepareSheet(source) {
  const root = parse(source, 'kicad_sch', true),
    edits = [];
  const wires = all(root, 'wire').map((w) => ({ w, ends: all(get(w, 'pts'), 'xy') }));
  for (const j of all(root, 'junction')) {
    const [, x, y] = get(j, 'at');
    const horizontal = wires.filter(({ ends: [a, b] }) => a[2] === y && b[2] === y);
    let lo = +x,
      hi = +x;
    for (let i = 0; i < horizontal.length; i++)
      for (const {
        ends: [a, b],
      } of horizontal) {
        const l = Math.min(a[1], b[1]),
          r = Math.max(a[1], b[1]);
        if (l <= hi && r >= lo) {
          lo = Math.min(lo, l);
          hi = Math.max(hi, r);
        }
      }
    const bus = all(root, 'label').filter((item) => {
      const [, a, b] = get(item, 'at');
      return b === y && +a >= lo && +a <= hi;
    });
    check(bus.length === 1, 'Could not resolve a schematic junction.');
    edits.push([j, '']);
    for (const { ends } of wires) {
      if (!ends.every((a) => a[1] === x)) continue;
      const tap = ends.find((p) => p[2] === y);
      if (!tap) continue;
      const other = ends.find((p) => p !== tap),
        z = mm(+y + Math.sign(other[2] - y) * 1.27);
      edits.push([tap, '(xy ' + x + ' ' + z + ')']);
      const el =
        '(label "' +
        bus[0][1] +
        '" (at ' +
        x +
        ' ' +
        z +
        ' 0) (effects(font(size 0.9 0.9))(justify left bottom))' +
        uuid() +
        ')';
      edits.push([{ start: root.end - 1, end: root.end - 1 }, el]);
    }
  }
  return patched(source, edits).replace('(version 20250114)', '(version 20260306)');
}

// Transfer only the delta from the last synchronized sheet. Layout-only
// edits (including copper and additional footprints) must survive unchanged.
// Copy the native footprint itself, including drill sizes, graphics, 3D
// transform and repeated contacts. No serialized board text comes from chat.
function copyControl(source, fp, part, path, to, nets) {
  const { ref, template, footprint, value } = part;
  check(
    fp &&
      fp[1] === footprint &&
      get(fp, 'layer')[1] === 'F.Cu' &&
      prop(fp, 'Value')?.[2] === value &&
      !prop(fp, 'Bench body'),
    'Source footprint changed. Check ' + template + '.',
  );
  const pads = all(fp, 'pad'),
    numbers = pads
      .map((p) => p[1])
      .sort()
      .join(',');
  check(
    numbers === (part.kind === 'button' ? '1,1,2,2' : '1,2') &&
      pads.every((p) => p[2] === 'thru_hole' && get(p, 'net')),
    'Unexpected pad configuration on ' + template,
  );
  const edits = [];
  const replace = (node, text) => {
    check(node, 'Missing property on ' + template);
    edits.push([{ start: node.start - fp.start, end: node.end - fp.start }, text]);
  };
  const reference = prop(fp, 'Reference');
  const previous = prop(fp, 'Bench source');
  if (previous) replace(previous, '');
  replace(
    reference,
    source.slice(reference.start, reference.end).replace('"' + template + '"', '"' + ref + '"') +
      '(property "Bench source" "' +
      template +
      '" (at 0 0) (layer "F.Fab") (hide yes) ' +
      uuid() +
      ' (effects (font (size 1 1))))',
  );
  replace(get(fp, 'path'), '(path "' + path + '")');
  const [, x, y, angle = 0] = get(fp, 'at');
  replace(get(fp, 'at'), '(at ' + to.join(' ') + ' ' + angle + ')');
  // KiCad serializes fabrication points in absolute board coordinates.
  for (const point of all(fp, 'point')) {
    const at = get(point, 'at');
    replace(at, '(at ' + mm(to[0] + (+at[1] - x)) + ' ' + mm(to[1] + (+at[2] - y)) + ')');
  }
  for (const p of pads) replace(get(p, 'net'), '(net ' + JSON.stringify(nets.get(p[1])) + ')');
  return patched(source.slice(fp.start, fp.end), edits).replace(/\(uuid "[\da-f-]+"\)/gi, uuid);
}
const r0603 = {
  name: 'R_0603',
  body: [1.6, 0.8, 0.45],
  courtyard: [-1.48, -0.73, 1.48, 0.73],
  pads: [-0.825, 0.825].map((x, i) => ({
    number: String(i + 1),
    x,
    y: 0,
    w: 0.8,
    h: 0.95,
    shape: 'roundrect',
    drill: 0,
  })),
};
export function syncBoard(source, before, after, library) {
  const board = parse(source, 'kicad_pcb', true),
    edits = [],
    changes = [],
    extra = [];
  const mounted = new Map(all(board, 'footprint').map((f) => [prop(f, 'Reference')?.[2], f]));
  const prior = netMap(before.nets),
    nets = netMap(after.nets),
    sheetId = get(after.root, 'uuid')[1];
  const allowed = new Set(before.report.available.map((p) => p.port));
  const sameValue = (f, s) => prop(f, 'Value')[2] === prop(s, 'Value')[2];
  const changedPins = new Map(),
    added = [];
  const missing = [...before.items.keys()].filter((ref) => !after.items.has(ref));
  const removed = removalPlan(
    before,
    missing.sort((a, b) => Number(/^R\d+$/.test(a)) - Number(/^R\d+$/.test(b))),
  );
  check(
    removed.refs.size === missing.length,
    'A partial peripheral deletion would leave dangling connections.',
  );
  const locked = (node) => get(node, 'locked') && get(node, 'locked')[1] !== 'no';
  for (const ref of removed.refs) {
    const f = mounted.get(ref),
      s = before.items.get(ref);
    check(
      f &&
        !locked(f) &&
        get(f, 'path')?.[1] === '/' + sheetId + '/' + get(s, 'uuid')[1] &&
        sameValue(f, s) &&
        f[1] === prop(s, 'Footprint')[2],
      'Cannot remove a locked, missing or mismatched footprint ' + ref,
    );
    for (const p of all(f, 'pad').filter((p) => p[1]))
      check(prior.get(ref + '.' + p[1]) === get(p, 'net')?.[1], 'PCB wiring changed on ' + ref);
    edits.push([f, '']);
    changes.push('Remove ' + ref + ' · ' + prop(s, 'Value')[2]);
  }
  if (removed.refs.size) {
    for (const [ref, fp] of mounted) {
      if (removed.refs.has(ref)) continue;
      for (const pad of all(fp, 'pad')) {
        const net = get(pad, 'net')?.[1],
          port = ref + '.' + pad[1];
        if (removed.signals.has(net))
          check(
            removed.release.has(port) && prior.get(port) === net,
            'Signal still used on PCB at ' + port,
          );
      }
    }
    // The stock board uses free-standing silkscreen for its controls.
    const legends = {
      SW1: ['SW1   /   PRESS', 'GPIO 5'],
      D1: ['D1   /   LED', 'GPIO 17'],
      JP1: [
        'JP1   /   MODE',
        'HOLD',
        'PULSE',
        'OPEN = TOGGLE',
        'HOLD   1-2     /     PULSE   2-3',
        '7    GND    6',
      ],
    };
    for (const text of all(board, 'gr_text')) {
      if (
        ['F.SilkS', 'B.SilkS'].includes(get(text, 'layer')?.[1]) &&
        !locked(text) &&
        [...removed.refs].some((r) => legends[r]?.includes(text[1]))
      )
        edits.push([text, '']);
    }
    let count = 0;
    for (const node of board.filter(Array.isArray)) {
      if (!removed.signals.has(get(node, 'net')?.[1])) continue;
      check(
        ['segment', 'arc', 'via'].includes(node[0]) && !locked(node),
        'Cannot remove locked or shared copper.',
      );
      edits.push([node, '']);
      count++;
    }
    if (count) changes.push('Remove ' + count + ' trace segments and vias');
  }
  for (const [ref, s] of before.items) {
    if (removed.refs.has(ref)) continue;
    const next = after.items.get(ref);
    check(
      next &&
        get(next, 'uuid')[1] === get(s, 'uuid')[1] &&
        prop(next, 'Footprint')?.[2] === prop(s, 'Footprint')?.[2],
      'Symbol replacement or reannotation cannot be synchronized (' + ref + ').',
    );
    if (sameValue(next, s)) continue;
    const f = mounted.get(ref),
      value = prop(next, 'Value')[2];
    check(
      f && sameValue(f, s) && /^Device:[RC]$/.test(get(s, 'lib_id')[1]) && valueOK(value),
      'Cannot safely update ' + ref + ' value.',
    );
    const v = prop(f, 'Value');
    edits.push([
      v,
      source.slice(v.start, v.end).replace(/^(\(property "Value" )"[^"]*"/, '$1"' + value + '"'),
    ]);
    changes.push(ref + ' → ' + value);
  }
  for (const [port, old] of prior) {
    if (removed.refs.has(port.split('.')[0])) continue;
    const net = nets.get(port);
    if (removed.release.has(port)) {
      const fp = mounted.get('U1'),
        pad = all(fp, 'pad').find((p) => p[1] === port.split('.')[1]);
      check(
        net === removed.release.get(port) &&
          !locked(fp) &&
          pad &&
          get(pad, 'net')?.[1] === old &&
          get(pad, 'pintype')?.[1] === 'bidirectional',
        'Cannot safely release ' + port,
      );
      edits.push(
        [get(pad, 'net'), '(net "' + net + '")'],
        [get(pad, 'pintype'), '(pintype "bidirectional+no_connect")'],
      );
      changes.push('Release ' + port);
      changedPins.set(port, net);
      continue;
    }
    if (net === old) continue;
    check(
      allowed.has(port) &&
        /^\/[a-zA-Z0-9_.+-]{1,22}$/.test(net) &&
        !['/+3V3', '/GND'].includes(net) &&
        ![...prior.values()].includes(net) &&
        ![...changedPins.values()].includes(net),
      'Cannot rewire an occupied or unsupported pin ' + port + '.',
    );
    const fp = mounted.get('U1'),
      pad = all(fp, 'pad').find((p) => p[1] === port.split('.')[1]);
    check(
      !get(fp, 'locked') &&
        pad &&
        get(pad, 'net')?.[1] === old &&
        get(pad, 'pintype')?.[1] === 'bidirectional+no_connect' &&
        source.split('(net "' + old + '")').length === 2,
      'The board already uses ' + port + '.',
    );
    edits.push(
      [get(pad, 'net'), '(net "' + net + '")'],
      [get(pad, 'pintype'), '(pintype "bidirectional")'],
    );
    changes.push(port + ' → ' + net);
    changedPins.set(port, net);
  }
  // Keep the staging strip beyond the current right edge after a resize.
  const edge = board.filter((n) => Array.isArray(n) && get(n, 'layer')?.[1] === 'Edge.Cuts');
  const points = edge.flatMap((n) => [get(n, 'start'), get(n, 'end')]).filter(Boolean);
  check(points.length, 'Missing PCB outline.');
  const right = Math.max(...points.map((p) => +p[1])),
    top = Math.min(...points.map((p) => +p[2]));
  let y = top + 3,
    rx = 0;
  for (const [ref, item] of [...after.items].sort(([a], [b]) =>
    a.localeCompare(b, 'en', { numeric: true }),
  )) {
    if (before.items.has(ref)) continue;
    const uid = get(item, 'uuid')[1],
      part = library.get(uid);
    check(
      part &&
        part.ref === ref &&
        part.value === prop(item, 'Value')[2] &&
        part.footprint === prop(item, 'Footprint')[2] &&
        !mounted.has(ref),
      'No verified new footprint for ' + ref + ' or reference already in use.',
    );
    const spec = part.spec || r0603;
    const padNets = new Map(part.pads.map((n) => [n, nets.get(ref + '.' + n)]));
    for (const net of padNets.values())
      check(
        /^\/[A-Za-z0-9_.+-]{1,22}$/.test(net) &&
          (['/+3V3', '/GND'].includes(net) ||
            (!source.includes('(net "' + net + '")') &&
              after.nets.find((n) => n.net === net)?.pins.length >= 2)),
        'Missing, conflicting or floating signal on ' + ref + '.',
      );
    const path = '/' + sheetId + '/' + uid;
    let to;
    if (part.template) {
      if (part.kind === 'button' && !added.some((p) => p.kind === 'button')) {
        // Only move the original demo's lower divider and jumper legend.
        // Respect user-modified positions, locked drawings and custom text.
        const at = (p, x, y) => p && +p[1] === x && +p[2] === y;
        const silk = (p) => get(p, 'layer')?.[1] === 'F.SilkS' && !locked(p);
        const rule = all(board, 'gr_line').find(
          (p) => silk(p) && at(get(p, 'start'), 143.2, 110.5) && at(get(p, 'end'), 166.8, 110.5),
        );
        const legend = all(board, 'gr_text').find(
          (p) =>
            silk(p) &&
            p[1] === 'HOLD   1-2     /     PULSE   2-3' &&
            at(get(p, 'at'), 154.4, 113.6),
        );
        if (rule && legend && !removed.refs.has('JP1')) {
          edits.push(
            [get(rule, 'start'), '(start 141 117)'],
            [get(rule, 'end'), '(end 165 117)'],
            [get(legend, 'at'), '(at 153 118.5 0)'],
          );
          changes.push('Move the lower divider and jumper legend below the buttons');
          const rear = all(board, 'gr_text').find(
            (p) =>
              get(p, 'layer')?.[1] === 'B.SilkS' &&
              !locked(p) &&
              /^BENCH  01    \/    [AB]$/.test(p[1]) &&
              at(get(p, 'at'), 136, 111),
          );
          if (rear) {
            edits.push([get(rear, 'at'), '(at 132.5 111 0)']);
            changes.push('Shift the rear revision label clear of switch holes');
          }
        }
      }
      to = [right + 23, y + 6];
      y += 16;
      extra.push(copyControl(source, mounted.get(part.template), part, path, to, padNets));
    } else {
      to = part.spec
        ? [mm(right + 12 - spec.courtyard[0]), mm(y - spec.courtyard[1])]
        : [right + 5, top + 2 + rx++ * 2.3];
      if (part.spec) y += spec.courtyard[3] - spec.courtyard[1] + 2;
      extra.push(
        serializeFootprint(spec, {
          ref,
          value: part.value,
          path,
          to,
          id: id(),
          nets: padNets,
          pin: part.kind === 'button',
        }),
      );
    }
    changes.push('Add ' + ref + ' · ' + part.value);
    added.push({ ref, padNets, to, spec, template: part.template, kind: part.kind });
  }
  check(changes.length, 'No schematic changes to transfer.');
  const updated = patched(source, edits).trimEnd().slice(0, -1) + extra.join('\n') + ')';
  return {
    updated,
    removed: removed.refs.size,
    changes: changes.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })),
    added,
    checkResult(result) {
      const root = parse(result),
        fps = all(root, 'footprint');
      check(
        fps.length === mounted.size + added.length - removed.refs.size &&
          !fps.some((f) => removed.refs.has(prop(f, 'Reference')[2])),
        'Unexpected PCB footprint count.',
      );
      for (const n of root.filter(Array.isArray))
        check(!removed.signals.has(get(n, 'net')?.[1]), 'Copper remains on a removed signal.');
      for (const p of added)
        for (const [n, net] of p.padNets) changedPins.set(p.ref + '.' + n, net);
      for (const [port, net] of changedPins) {
        const [ref, num] = port.split('.');
        const fp = fps.find((f) => prop(f, 'Reference')[2] === ref);
        const pads = fp && all(fp, 'pad').filter((p) => p[1] === num);
        check(
          pads?.length && pads.every((p) => get(p, 'net')?.[1] === net),
          'Net mismatch at ' + port,
        );
      }
      for (const [ref, old] of before.items) {
        if (removed.refs.has(ref)) continue;
        const next = after.items.get(ref);
        if (!sameValue(old, next))
          check(
            sameValue(
              fps.find((f) => prop(f, 'Reference')[2] === ref),
              next,
            ),
            'Value mismatch at ' + ref,
          );
      }
    },
  };
}

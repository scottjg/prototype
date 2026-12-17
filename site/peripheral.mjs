// Evaluated inside QuickJS only. Nothing in this closure calls a host function.
function guest({ inputs, outputs, events = [] }, levels) {
  const state = {},
    changes = new Map(),
    actions = new Map(),
    timers = new Map();
  let time = 0,
    id = 0,
    effects = [];
  const now = () => time;
  function pinIn(list, pin) {
    if (!list.includes(String(pin))) throw Error('Undeclared pin ' + pin);
    return String(pin);
  }
  function read(pin) {
    return levels[pinIn(inputs, pin)] ?? null;
  }
  function drive(pin, value) {
    effects.push(['drive', pinIn(outputs, pin), value]);
  }
  function onChange(pin, fn) {
    pin = pinIn(inputs, pin);
    if (!changes.has(pin)) changes.set(pin, []);
    changes.get(pin).push(fn);
  }
  function onRisingEdge(pin, fn) {
    onChange(pin, (v, p) => {
      if (p === 0 && v === 1) fn(v, p);
    });
  }
  function onFallingEdge(pin, fn) {
    onChange(pin, (v, p) => {
      if (p === 1 && v === 0) fn(v, p);
    });
  }
  function onInteraction(name, fn) {
    actions.set(pinIn(events, name), fn);
  }
  function after(us, fn) {
    timers.set(++id, fn);
    effects.push(['timer', id, us]);
  }
  function draw(target, rows) {
    effects.push(rows === undefined ? ['pixels', null, target] : ['pixels', target, rows]);
  }
  function emit(name, on) {
    effects.push(['emit', name, on]);
  }
  function setMaterial(name, color) {
    effects.push(['color', name, color]);
  }
  function setTransform(name, xyz, angle = 0) {
    effects.push(['pose', name, xyz, angle]);
  }
  function start() {
    /* SCRIPT */
  }
  return (message) => {
    const [at, kind, key, value] = JSON.parse(message);
    time = at;
    effects = [];
    if (kind === 'init') {
      start();
      for (const event of events)
        if (!actions.has(event)) throw Error('Missing interaction ' + event);
    } else if (kind === 'pin') {
      const previous = read(key);
      levels[key] = value;
      if (previous !== value) for (const fn of changes.get(key) || []) fn(value, previous);
    } else if (kind === 'action') actions.get(key)();
    else if (kind === 'timer') {
      const fn = timers.get(key);
      timers.delete(key);
      fn();
    }
    return JSON.stringify({ effects, state });
  };
}

// Keep guest objects and exceptions inside the VM. Revalidate every effect,
// even if the script rewrites guest built-ins or forges a return value.
export function createProgram(Q, program, levels, shapes, lights = []) {
  const vm = Q.newContext();
  let deadline = performance.now() + 100;
  vm.runtime.setMemoryLimit(8 * 1024 * 1024);
  vm.runtime.setMaxStackSize(256 * 1024);
  vm.runtime.setInterruptHandler(() => performance.now() > deadline);
  function unwrap(result) {
    if (!result.error) return result.value;
    if (performance.now() > deadline) throw Error('Peripheral program exceeded its time limit.');
    throw Error(vm.getString(result.error).slice(0, 220) || 'Peripheral program failed.');
  }
  const { script, ...spec } = program;
  const source = guest.toString().replace('/* SCRIPT */', () => script);
  const fn = unwrap(
    vm.evalCode(
      '"use strict";(' + source + ')(' + JSON.stringify(spec) + ',' + JSON.stringify(levels) + ')',
    ),
  );
  function dispatch(event) {
    deadline = performance.now() + 25;
    const arg = vm.newString(JSON.stringify(event));
    const result = vm.callFunction(fn, vm.undefined, arg);
    arg.dispose();
    const handle = unwrap(result);
    if (vm.typeof(handle) !== 'string') throw Error('Invalid peripheral response.');
    const encoded = vm.getString(handle);
    handle.dispose();
    if (encoded.length > 16000) throw Error('Peripheral response too large.');
    const { effects, state } = JSON.parse(encoded);
    if (
      !Array.isArray(effects) ||
      effects.length > 128 ||
      !state ||
      typeof state !== 'object' ||
      JSON.stringify(state).length > 4096
    )
      throw Error('Peripheral state or event limit exceeded.');
    for (const effect of effects) {
      if (!Array.isArray(effect)) throw Error('Invalid peripheral effect.');
      const [type, key, value, angle] = effect;
      if (type === 'drive' && spec.outputs.includes(key) && [0, 1, null].includes(value)) continue;
      if (
        type === 'timer' &&
        Number.isSafeInteger(key) &&
        Number.isFinite(value) &&
        value >= 1 &&
        value <= 6e7
      )
        continue;
      if (
        type === 'pixels' &&
        (key === null || shapes.includes(key)) &&
        Array.isArray(value) &&
        value.length &&
        value.length <= 64 &&
        value.every(
          (row) =>
            typeof row === 'string' && row.length === value[0].length && /^[01]{1,128}$/.test(row),
        )
      )
        continue;
      if (type === 'emit' && lights.includes(key) && typeof value === 'boolean') continue;
      if (
        type === 'color' &&
        shapes.includes(key) &&
        typeof value === 'string' &&
        /^#[a-f\d]{6}$/i.test(value)
      )
        continue;
      if (
        type === 'pose' &&
        shapes.includes(key) &&
        Array.isArray(value) &&
        value.length === 3 &&
        value.every((n) => Number.isFinite(n) && Math.abs(n) <= 100) &&
        Number.isFinite(angle) &&
        Math.abs(angle) <= 36000
      )
        continue;
      throw Error('Invalid peripheral effect. Check output pins, shapes and timer durations.');
    }
    return { state, effects };
  }
  return { dispatch, initial: dispatch([0, 'init']) };
}

// All devices share a virtual clock. Fan-out is breadth first at each
// timestamp. Settle the circuit before accepting the next external edge.
export function createCircuit(Q, devices) {
  const parts = Object.create(null),
    nets = Object.create(null);
  const models = new Map(),
    watchers = new Map(),
    timers = [],
    queue = [],
    gpio = [];
  let time = 0,
    budget = 0;
  function apply(ref, { effects, state }) {
    const part = parts[ref];
    part.state = state;
    for (const [kind, key, value, angle] of effects) {
      if (kind === 'drive') {
        if (part.levels[key] === value) continue;
        part.levels[key] = value;
        const pin = devices[ref].pins[key];
        // The driver remains high impedance while the wire resolves high.
        const level = value ?? (pin.pullup ? 1 : null);
        if (pin.gpio != null) gpio.push([pin.gpio, level, time]);
        if (pin.wire) {
          nets[pin.wire] = level;
          for (const [r, n] of watchers.get(pin.wire) ?? []) queue.push([r, 'pin', n, level]);
        }
      } else if (kind === 'timer') {
        if (timers.length >= 256) throw Error('Too many pending peripheral timers.');
        timers.push({ at: time + value, ref, key });
        timers.sort((a, b) => a.at - b.at);
      } else if (kind === 'pixels') {
        part.pixels = value;
        part.screen = key;
      } else {
        const visual = (part.visuals[key] ??= {});
        if (kind === 'emit') visual.on = value;
        else if (kind === 'color') visual.color = value;
        else visual.pose = [value, angle];
      }
    }
  }
  function settle() {
    for (let i = 0; i < queue.length; i++) {
      if (++budget > 4096 || queue.length > 4096)
        throw Error('Peripheral event limit exceeded. Check feedback loops and timers.');
      const [ref, kind, key, value] = queue[i];
      if (kind === 'pin') {
        if (parts[ref].levels[key] === value) continue;
        parts[ref].levels[key] = value;
      }
      try {
        apply(ref, models.get(ref).dispatch([time, kind, key, value]));
      } catch (e) {
        throw Error(ref + ' · ' + e.message);
      }
    }
    queue.length = 0;
  }
  for (const [ref, { pins, program, shapes, lights }] of Object.entries(devices)) {
    if (!program) continue;
    if (models.size >= 8) throw Error('Up to eight programmable components per board.');
    const levels = Object.create(null);
    for (const n of program.inputs) {
      const p = pins[n],
        source = p.wire ?? p.gpio;
      levels[n] = p.level ?? (p.pullup ? 1 : p.gpio == null ? null : 0);
      if (source == null) continue;
      if (!watchers.has(source)) watchers.set(source, []);
      watchers.get(source).push([ref, n]);
    }
    for (const n of program.outputs) levels[n] = null;
    parts[ref] = { levels, visuals: Object.create(null) };
    models.set(ref, createProgram(Q, program, levels, shapes, lights));
  }
  for (const [ref, vm] of models) apply(ref, vm.initial);
  settle();
  function advance(at) {
    while (timers.length && timers[0].at <= at) {
      const timer = timers.shift();
      time = timer.at;
      queue.push([timer.ref, 'timer', timer.key]);
      settle();
    }
    time = Math.max(time, at);
  }
  let initial = true;
  return ({ edges = [], until = 0, action } = {}) => {
    budget = 0;
    const idle = !initial && !edges.length && !action && (!timers.length || timers[0].at > until);
    initial = false;
    for (const [ns, pin, level] of edges) {
      advance(ns / 1000);
      for (const [ref, key] of watchers.get(pin) ?? []) {
        const p = devices[ref].pins[key];
        queue.push([ref, 'pin', key, level ?? (p.pullup ? 1 : null)]);
      }
      settle();
    }
    advance(until);
    if (action) {
      const [ref, key] = action;
      if (!models.has(ref) || !devices[ref].program.events?.includes(key))
        throw Error('Unknown peripheral action');
      queue.push([ref, 'action', key]);
      settle();
    }
    return { parts, nets, gpio: gpio.splice(0), timersPending: timers.length > 0, time, idle };
  };
}

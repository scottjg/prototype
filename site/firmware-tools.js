// Tools operate on the same esp32sim instance as the physical controls in the UI.
// Capture short pulses directly from the worker, even when the UI skips a frame.
export const firmwareTools = {
  read_simulator: 'Inspected simulator wiring',
  get_firmware: 'Read main.c',
  press_button: 'Tested button',
  interact_component: 'Tested input',
  set_jumper: 'Moved jumper',
  build_firmware: 'Built and started firmware preview',
};

function editSource(source, edits) {
  if (!Array.isArray(edits) || edits.length > 12)
    throw Error('Supply up to 12 exact replacements.');
  for (const { find, replace } of edits) {
    if (typeof find !== 'string' || !find || typeof replace !== 'string')
      throw Error('Expected find and replace strings.');
    const start = source.indexOf(find);
    if (start < 0 || source.indexOf(find, start + 1) >= 0)
      throw Error('Each find string must match exactly once in main.c. Read the source again.');
    source = source.slice(0, start) + replace + source.slice(start + find.length);
    if (source.length > 64000 || source.includes('\0')) throw Error('Invalid or oversized main.c.');
  }
  return source.replace(/\r\n?/g, '\n');
}

// Show the changed region relative to the user's original buffer across revisions.
export function sourceDiff(before, after) {
  const a = before.split('\n'),
    b = after.split('\n');
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  while (a.length > start && b.length > start && a.at(-1) === b.at(-1)) {
    a.pop();
    b.pop();
  }
  return { line: start + 1, removed: a.slice(start), added: b.slice(start) };
}

export function createFirmwareTools({ state, read, build, drive, jumper, interact }) {
  let observation, readVersion;
  const uart = [];
  function log(line) {
    const msg = line.slice(0, 300);
    uart.push(msg);
    if (uart.length > 20) uart.shift();
    if (observation && observation.uart.length < 40) observation.uart.push(msg);
  }
  function edge({ time, pin, level }) {
    if (!observation) return;
    if (observation.edges.length < 128)
      observation.edges.push({
        ms: Math.round((time - observation.start) * 1000),
        gpio: pin,
        level,
      });
    else observation.truncated = true;
  }
  async function test(name, args, signal) {
    const { buttonDown, board, time, indicators, levels } = state();
    const ref = args.ref ?? Object.keys(levels)[0];
    if (name === 'press_button' && !ref)
      throw Error(
        'No simulated buttons on this board. Read the simulator for supported component actions.',
      );
    if (name === 'press_button' && !Object.hasOwn(levels, ref))
      throw Error('Unknown user switch ' + ref + '. Read simulator first.');
    if (observation || buttonDown) throw Error('Release the button and wait for pending inputs.');
    const sample = (observation = { start: time, edges: [], uart: [] });
    const deadline = performance.now() + 20000;
    function ms(n, min, max) {
      if (!Number.isInteger(n) || n < min || n > max) throw Error('Invalid observation duration.');
      return n;
    }
    async function until(check) {
      for (;;) {
        signal.throwIfAborted();
        const now = state();
        if (now.board !== board || !now.running)
          throw Error('Simulator restarted. Repeat the test.');
        if (check(now)) return;
        if (performance.now() > deadline) throw Error('No simulator response within 20 seconds.');
        await new Promise((resolve) => setTimeout(resolve, 16));
      }
    }
    let down = false;
    try {
      if (name === 'interact_component') {
        if (!interact(ref, args.action)) throw Error('Wait for the previous input.');
        await until((s) => !s.buttonDown);
        const settled = state().time;
        await until((s) => s.time >= settled + 0.25);
      } else if (name === 'press_button') {
        const hold = ms(args.hold_ms ?? 120, 50, 3000),
          observe = ms(args.observe_ms ?? 800, 100, 5000);
        drive(true, ref);
        down = true;
        await until((s) => s.levels[ref] === 0 && s.time >= time + hold / 1000);
        drive(false, ref);
        down = false;
        await until((s) => s.levels[ref] === 1 && !s.buttonDown);
        const released = state().time;
        await until((s) => s.time >= released + observe / 1000);
      } else {
        if (!['left', 'right', 'open'].includes(args.position))
          throw Error('Unknown jumper position.');
        jumper(args.position);
        await until((s) => s.time >= time + 0.2);
      }
      const { time: end, ...live } = state().summary;
      return {
        ...live,
        duration_ms: Math.round((end - time) * 1000),
        initialIndicators: indicators,
        ...(name === 'press_button' ? { pressed: ref } : {}),
        edges: sample.edges,
        uart: sample.uart,
        truncated: !!sample.truncated,
      };
    } finally {
      if (down && state().board === board) drive(false, ref);
      observation = null;
    }
  }
  async function execute(name, args, signal) {
    signal.throwIfAborted();
    if (name === 'read_simulator' && args.wait_ms !== undefined) {
      if (!Number.isInteger(args.wait_ms) || args.wait_ms < 0 || args.wait_ms > 5000)
        throw Error('wait_ms must be 0–5000.');
      const until = performance.now() + args.wait_ms;
      while (state().running && performance.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 40));
        signal.throwIfAborted();
      }
    }
    const { summary, running, ready } = state();
    if (!ready) throw Error('Wait for the board and editor to finish loading.');
    if (name === 'get_firmware') {
      const { source, version, inSync, preview } = read();
      if (source.length > 64000) throw Error('main.c is too large to share.');
      readVersion = version;
      return { source, inSync, preview };
    }
    if (name === 'build_firmware') {
      const { source, version } = read();
      if (readVersion !== version)
        throw Error('Read the current main.c with get_firmware before building.');
      const next = editSource(source, args.edits);
      const warnings = await build(next, signal);
      readVersion = read().version;
      return {
        compiled: true,
        started: true,
        preview: true,
        warnings,
        verification:
          'Firmware reached app_main. Check read_simulator after startup for peripheral errors and screen images. Test controls with press_button or interact_component.',
      };
    }
    if (name === 'read_simulator') return { ...summary, uart: uart.slice(), running };
    if (!running)
      throw Error(
        'The simulator is not running. ' + (uart.at(-1) || 'Read simulator diagnostics.'),
      );
    return test(name, args, signal);
  }
  return {
    execute,
    edge,
    log,
    reset: () => {
      uart.length = 0;
    },
    begin: () => {
      readVersion = null;
    },
    testing: () => !!observation,
  };
}

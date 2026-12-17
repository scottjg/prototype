import { controlsOf, jumperOf } from './controls.mjs';
// Send actual GPIO edges to the isolated program worker. UART stays independent.
export function startBoard(onEvent, onFailure, firmware, position, controls, devices = {}) {
  const header = jumperOf(controls);
  const inputs = controlsOf(controls, 'button').map(([, control]) => control.gpio);
  const [left, , right] = header?.pins ?? [];
  const worker = new Worker(new URL('./engine/worker.js', import.meta.url), { type: 'module' });
  let ended = false,
    files,
    nextEdge = 0,
    recovering = false,
    recoveryTimeout;
  const send = (message) => {
    if (!ended) worker.postMessage(message);
  };
  const text = (data) => send({ op: 'text', data: JSON.stringify(data) });
  const drive = (pin, pressed) => text({ t: 'btn', pin, v: Number(pressed) });
  // Center pin 2 is ground. Release the other end before closing a bridge.
  function jumper(side) {
    if (!header) return;
    if (side !== 'left') drive(left.gpio, false);
    if (side !== 'right') drive(right.gpio, false);
    if (side === 'left') drive(left.gpio, true);
    if (side === 'right') drive(right.gpio, true);
  }
  const models = Object.fromEntries(Object.entries(devices).filter(([, d]) => d.program));
  const modelOutputs = Object.values(models).flatMap((d) =>
    d.program.outputs.map((n) => d.pins[n].gpio).filter((p) => p != null),
  );
  const signals = new Set(
    Object.values(models).flatMap((d) =>
      d.program.inputs.map((n) => d.pins[n].gpio).filter((p) => p != null),
    ),
  );
  let peripheral,
    watchdog,
    pending = 0,
    started = false,
    timingGpio = false;
  const initialDrives = new Map();
  function watch() {
    clearTimeout(watchdog);
    if (pending) watchdog = setTimeout(() => fail('Peripheral worker timed out.'), 4000);
  }
  const stop = () => {
    ended = true;
    clearTimeout(watchdog);
    clearTimeout(recoveryTimeout);
    peripheral?.terminate();
    worker.terminate();
  };
  function post(data) {
    if (!peripheral || ended) return;
    if (!pending++) watch();
    if (pending > 128) return fail('Peripheral event backlog exceeded.');
    peripheral.postMessage(data);
  }
  const fail = (err) => {
    if (!ended) {
      stop();
      onFailure(String(err));
    }
  };
  if (Object.keys(models).length) {
    peripheral = new Worker(new URL('./peripheral-worker.mjs', import.meta.url), {
      type: 'module',
    });
    peripheral.onerror = (e) => fail(e.message || 'Could not start peripheral sandbox.');
    peripheral.onmessage = ({ data }) => {
      if (ended) return;
      pending--;
      watch();
      if (!data) return;
      if (data.error) return fail(data.error);
      if (!started) {
        for (const [pin, level] of data.gpio) initialDrives.set(pin, level);
      } else if (data.gpio.length || (timingGpio && !data.timersPending)) {
        timingGpio = data.timersPending;
        send({ op: 'gpio', edges: data.gpio, timersPending: timingGpio });
      }
      onEvent({ t: 'peripheral', snapshot: data });
    };
    post({ devices: models });
  }
  worker.onerror = (e) => fail(e.message || 'Could not load esp32sim');
  worker.onmessage = ({ data: m }) => {
    if (ended) return;
    if (m.ready) send({ op: 'create', board: 'none', flash_mb: 4, psram_mb: 0 });
    if (m.created) files.forEach((data, kind) => send({ op: 'load', kind, data }));
    if (m.loaded === 3 && m.ok) send({ op: 'start' });
    if (m.started) {
      const watched = new Set([...inputs, ...modelOutputs, ...signals]);
      if (watched.size)
        text({
          t: 'gpio_trace',
          cmd: 'start',
          pins: [...watched].join(','),
          cap: signals.size ? '32768' : '512',
        });
      for (const pin of inputs) drive(pin, false);
      started = true;
      for (const [pin, level] of initialDrives) drive(pin, level === 0);
      initialDrives.clear();
      jumper(position);
    }
    if (m.log) console.info(m.log);
    if (m.created === false || m.ok === false || m.started === false || m.stopped !== undefined)
      return fail(m.error || 'Emulator stopped (' + (m.stopped ?? 'boot') + ')');
    if (!m.text) return;
    const event = JSON.parse(m.text);
    if (event.t === 'gpio_trace_error') return fail(event.error);
    // The live stream reports only the most recent 512 edges per update.
    // Recover gaps from esp32sim's larger VCD ring in the original order.
    if (event.t === 'gpio_trace_vcd' && recovering) {
      clearTimeout(recoveryTimeout);
      recovering = false;
      if (event.dropped > nextEdge)
        return fail('GPIO waveform history exhausted. Slow the firmware clock.');
      const edges = [];
      let ns = 0;
      for (const line of event.vcd.split('\n')) {
        if (line[0] === '#')
          ns = Math.floor(Number(line.slice(1)) / 1000); // 1 ps ticks
        else if (line[1] === 'g' && (line[0] === '0' || line[0] === '1'))
          edges.push([ns, Number(line.slice(2)), Number(line[0])]);
      }
      if (edges.length !== event.total - event.dropped || event.total <= nextEdge)
        return fail('Incomplete GPIO waveform.');
      event.first = event.dropped;
      event.edges = edges;
      event.t = 'gpio_trace';
    }
    if (event.t === 'gpio_trace') {
      if (recovering) return;
      if (peripheral && event.first > nextEdge) {
        recovering = true;
        recoveryTimeout = setTimeout(() => fail('GPIO waveform recovery timed out.'), 4000);
        text({ t: 'gpio_trace', cmd: 'vcd' });
        return;
      }
      const edges = [];
      for (let i = Math.max(0, nextEdge - event.first); i < event.edges.length; i++) {
        nextEdge = event.first + i + 1;
        const [ns, pin, level] = event.edges[i];
        if (signals.has(pin)) edges.push([ns, pin, level]);
        onEvent({ t: 'edge', time: ns / 1e9, pin, level });
      }
      // A display refresh can produce a burst of tens of thousands of edges.
      // Bound each guest dispatch independently of the emulator history size.
      for (let i = 0; i < edges.length; i += 512) post({ edges: edges.slice(i, i + 512) });
    } else {
      // Trace delivery is batched. Leave room for the preceding batch before
      // advancing idle timers, using emulated time even when the tab is slow.
      if (event.t === 'stat' && peripheral && !recovering)
        post({ until: Math.max(0, event.time - 0.08) * 1e6 });
      onEvent(event);
    }
  };
  Promise.all(
    [
      'engine/esp32sim.wasm',
      'engine/esp32s3_rev0_rom.elf',
      'bootloader.bin',
      'partition-table.bin',
      'button_led.bin',
    ].map(async (name) => {
      if (name === 'button_led.bin' && firmware) return firmware;
      const response = await fetch(name);
      if (!response.ok) throw new Error('Missing ' + name);
      return response.arrayBuffer();
    }),
  )
    .then(([wasm, ...images]) => {
      files = images;
      send({ op: 'init', wasm });
    })
    .catch(fail);
  return {
    stop,
    drive,
    interact: (ref, key) => {
      post({ action: [ref, key] });
      return true;
    },
    press: (down, ref) => drive(controls[ref].gpio, down),
    jumper,
  };
}

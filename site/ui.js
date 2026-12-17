import { mountControls } from './control-panel.js';
import { defaultButton, jumperOf } from './controls.mjs';
import meshes from './model/meshes.json' with { type: 'json' };
import { attachAssistant } from './assistant.js';
import { createFirmwareTools, sourceDiff } from './firmware-tools.js';
import { createPCBEditor, layoutFromFile, bundledLayout } from './pcb-editor.js';
import { inside } from './pcb-placement.mjs';
import { startBoard } from './board.js';
const $ = (id) => document.getElementById(id);
import { mountBoard } from './view.js';
const jp = $('jp1'),
  ends = [$('jpLeft'), $('jpRight')];
import { mountInputs } from './input-controls.js';
import { sampleDevices } from './component.mjs';
import { inferBoard } from './kicad.mjs';
let view,
  originalBoard,
  currentBoard,
  controls,
  header,
  jumperPins,
  loadingBoard = false;
let position = 'right',
  pulseTime = '',
  reportedMode = '';
const logs = $('logs'),
  hint = $('hint'),
  defaultHint = hint.innerHTML;
let board, t, partial, ready, watchdog, held, pins, driveQueue, waiting, scheduled;
let switches = new Map(),
  lamps = new Map(),
  traces = new Map();
const pressed = new Set();
function status(label, cls = '') {
  $('run').className = cls;
  $('run').textContent = label;
  ready = cls === 'on';
  for (const button of switches.values()) button.disabled = !ready;
  ends.forEach((m) => (m.disabled = !ready));
  for (const button of $('programActions').children) button.disabled = !ready;
  for (const b of document.querySelectorAll('.partInput,.inputActions button')) b.disabled = !ready;
}
function log(line) {
  simulator.log(line);
  const follow = logs.scrollHeight - logs.clientHeight - logs.scrollTop < 10 || logs.hidden;
  const row = document.createElement('div'),
    clock = document.createElement('span');
  clock.textContent = t.toFixed(3).padStart(7, '0') + ' s';
  row.append(clock, document.createTextNode(line));
  row.className = line.startsWith('LED    ON')
    ? 'lit'
    : /^(READY|PRESS)/.test(line)
      ? 'accent'
      : '';
  logs.append(row);
  if (logs.childElementCount > 400) logs.firstChild.remove();
  if (follow) logs.scrollTop = logs.scrollHeight;
}
function placeJumper(side) {
  if (!header) {
    position = 'open';
    view.jumper(position);
    if ($('jumperHint')) $('jumperHint').hidden = true;
    return;
  }
  if (!$('jumperHint')) hint.innerHTML = defaultHint;
  $('jumperHint').hidden = false;
  position = side;
  jp.dataset.position = side;
  view.jumper(side);
  $('connection').textContent = { left: 'Pins 1–2', right: 'Pins 2–3', open: 'Removed' }[side];
  $('jumperHint').textContent =
    side === 'open'
      ? 'Click either outer pin to fit the shunt.'
      : 'Click a gold pin to move the jumper or the blue shunt to remove it.';
  ends.forEach((button, i) => {
    const end = i === 0 ? 'left' : 'right';
    const label =
      side === end
        ? 'Remove the jumper shunt'
        : `Bridge ${header.ref} pins ${i === 0 ? '1–2' : '2–3'} (GPIO ${jumperPins[i]} to GND)`;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.onclick = () => {
      if (simulator.testing()) return;
      placeJumper(position === end ? 'open' : end);
      driveQueue.push({ position });
      advance();
      if (button.matches(':focus:not(:focus-visible)')) button.blur();
    };
  });
}
function reportMode() {
  // Report what main.c actually printed. The header only changes two inputs.
  $('help').textContent = reportedMode
    ? 'Firmware mode · ' +
      reportedMode +
      (reportedMode === 'Pulse' && pulseTime ? ' (' + pulseTime + ')' : '')
    : 'Firmware mode · —';
}
function serial(chunk) {
  const lines = (partial + chunk).split(/\r?\n/);
  partial = lines.pop();
  for (const line of lines) {
    if (line.startsWith('PULSE  ')) {
      pulseTime = line.slice(7).trim();
      reportMode();
    }
    if (line.startsWith('MODE   ')) {
      reportedMode = line.slice(7).trim();
      reportMode();
    }
    if (line === 'BENCH: entering app_main') {
      clearTimeout(watchdog);
      status('Running', 'on');
      if (pending?.image) {
        const seconds = ((performance.now() - pending.start) / 1000).toFixed(2);
        if (pending.done) stageFirmware(pending.source);
        lastImage = pending.image;
        activeSource = pending.source;
        const warnings = pending.warnings;
        finish();
        notice(
          'Built & started in ' + seconds + ' s · ESP32-S3' + (warnings ? '\n' + warnings : ''),
        );
      }
    }
    log(line);
  }
}
function draw() {
  scheduled = false;
  for (const pin of Object.keys(pins).map(Number)) {
    const control = traces.get(pin),
      canvas = control?.trace ?? $('trace-' + pin);
    if (!canvas) continue;
    const ctx = canvas.getContext('2d');
    const ratio = window.devicePixelRatio || 1,
      w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w) continue;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = '#e5e2d9';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 1; i < 10; i++) {
      const x = Math.round((w * i) / 10) + 0.5;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    ctx.stroke();
    if (canvas.dataset.events) {
      // Adjacent instructions may have identical timestamps. Space these
      // samples by event number so narrow pulses remain inspectable.
      const events = signalHistory.slice(-24);
      const start = events.findIndex((e) => e.pin === pin);
      let level = start < 0 ? pins[pin].at(-1).level : 1 - events[start].level;
      const y = () => (level ? 6 : h - 6);
      ctx.beginPath();
      ctx.moveTo(0, y());
      events.forEach((e, i) => {
        if (e.pin !== pin) return;
        const x = (w * (25 - events.length + i)) / 25;
        ctx.lineTo(x, y());
        level = e.level;
        ctx.lineTo(x, y());
      });
      ctx.lineTo(w, y());
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = '#617f4c';
      ctx.stroke();
      continue;
    }
    const edges = pins[pin];
    while (edges.length > 1 && edges[1].time <= t - 5) edges.shift();
    const span = control ? 5 : 1.5;
    const y = (level) => (level ? 7 : h - 7);
    let prev = y(edges[0].level);
    ctx.beginPath();
    ctx.moveTo(Math.max(0, w * (1 + (edges[0].time - t) / span)), prev);
    for (const e of edges.slice(1)) {
      const x = w * (1 + (e.time - t) / span);
      ctx.lineTo(x, prev);
      prev = y(e.level);
      ctx.lineTo(x, prev);
    }
    ctx.lineTo(w, prev);
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = control?.kind === 'led' ? '#c15f3c' : '#617f4c';
    ctx.stroke();
  }
}
function redraw() {
  if (!scheduled) {
    scheduled = true;
    requestAnimationFrame(draw);
  }
}
function showLevel(pin, level) {
  const label = traces.get(pin)?.level ?? $('level-' + pin);
  label.classList.toggle('high', !!level);
  label.textContent = level ? 'HIGH' : 'LOW';
}
// Do not let a quick click collapse into two inputs in one worker slice.
// Wait for the emulated edge, then allow at least one polling interval.
function advance() {
  if (waiting || driveQueue.length === 0 || !ready) return;
  while (driveQueue[0]?.position) board.jumper(driveQueue.shift().position);
  if (!driveQueue.length) return;
  waiting = driveQueue.shift();
  board.press(waiting.down, waiting.ref);
  // A pin the current firmware never configures may produce no edge.
  waiting.until = t + 0.25;
}
function press(down, automated = false, ref = defaultButton(controls)) {
  if (simulator.testing() && !automated) return;
  if (!ready || !switches.has(ref) || pressed.has(ref) === down) return;
  if (down) pressed.add(ref);
  else pressed.delete(ref);
  held = pressed.size > 0;
  view.press(down, ref);
  switches.get(ref).classList.toggle('down', down);
  driveQueue.push({ down, ref });
  advance();
}
let devices = {},
  selectedPart;
const signalHistory = [],
  signalPins = new Set();
function interact(ref, action) {
  const program = currentBoard.data.devices[ref]?.program;
  if (!program?.events?.includes(action)) throw Error('Unknown action for ' + ref);
  return board.interact(ref, action);
}
function showProgramState() {
  const d = devices[selectedPart];
  const value = d
    ? JSON.stringify({ state: d.state, levels: d.levels, lit: d.lit }, null, 2)
    : 'No program running';
  if ($('programState').textContent !== value) $('programState').textContent = value;
}
function selectProgram(ref) {
  selectedPart = ref;
  const program = currentBoard.data.devices[ref]?.program;
  $('programActions').replaceChildren();
  for (const input of switches.keys()) {
    const b = document.createElement('button');
    b.className = 'quiet';
    b.textContent = 'Press ' + input;
    b.id = input === defaultButton(controls) ? 'programPress' : 'programPress-' + input;
    b.disabled = !ready;
    bindSwitch(b, input);
    $('programActions').append(b);
  }
  for (const action of program?.events ?? []) {
    const b = document.createElement('button');
    b.className = 'quiet';
    b.textContent = ref + ' · ' + action;
    b.onclick = () => {
      if (ready && !simulator.testing()) interact(ref, action);
    };
    $('programActions').append(b);
  }
  for (const node of $('programParts').children)
    node.setAttribute('aria-pressed', node.dataset.ref === ref);
  $('programText').textContent =
    program?.script ??
    'No JavaScript program for this part yet. Choose Generate with Claude to draft one.';
  $('programText').scrollTop = 0;
  $('programPins').textContent = [
    ['Input pads', program?.inputs],
    ['Output pads', program?.outputs],
    ['Actions', program?.events],
  ]
    .filter(([, a]) => a?.length)
    .map(([name, a]) => name + '  ' + a.join(', '))
    .join('   ·   ');
  showProgramState();
}
$('programs').onclick = () => {
  releaseAll();
  const { placements, devices: models } = currentBoard.data;
  const refs = Object.keys(placements).filter((ref) => models[ref] || placements[ref].body?.model);
  $('programParts').replaceChildren();
  for (const ref of refs) {
    const b = document.createElement('button');
    b.dataset.ref = ref;
    b.textContent = ref + ' · ' + placements[ref].footprint.split(':').at(-1);
    b.onclick = () => selectProgram(ref);
    $('programParts').append(b);
  }
  selectProgram(refs.includes(selectedPart) ? selectedPart : refs[0]);
  $('programDialog').showModal();
};
$('closePrograms').onclick = () => $('programDialog').close();
$('regenerate').onclick = () => {
  $('programDialog').close();
  assistant.generateProgram(selectedPart);
};
function sampleOutputs(snapshot) {
  devices = sampleDevices(currentBoard.data.devices, snapshot);
  for (const [ref, v] of Object.entries(devices)) {
    const status = $('position-' + ref);
    const summary = Object.entries(v.state)
      .filter(([, value]) => typeof value !== 'object')
      .map(([key, value]) => key + ' ' + JSON.stringify(value))
      .join(' · ');
    status.textContent =
      summary.length > 26 ? summary.split(' · ')[0].slice(0, 26) : summary || 'Digital';
    status.title = summary;
    const screen = $('screen-' + ref);
    screen.hidden = !v.pixels;
    if (v.pixels) screen.parentElement.hidden = false;
    if (v.pixels) {
      screen.width = v.pixels[0].length;
      screen.height = v.pixels.length;
      const ctx = screen.getContext('2d');
      ctx.fillStyle = '#252824';
      ctx.fillRect(0, 0, screen.width, screen.height);
      ctx.fillStyle = '#cbffbc';
      v.pixels.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) if (row[x] === '1') ctx.fillRect(x, y, 1, 1);
      });
    }
    $('outputs-' + ref).textContent = v.outputs.map((n) => v.levels[n] ?? 'Z').join(' ');
  }
  const entries = Object.entries(devices).filter(([ref, d]) => !lamps.has(ref) && d.lights.length);
  for (const [ref, lamp] of lamps) {
    const on = !!devices[ref]?.lit.length;
    lamp.classList.toggle('on', on);
    lamp.setAttribute('aria-label', (lamps.size > 1 ? ref : 'LED') + (on ? ' on' : ' off'));
  }
  if ($('programDialog').open) showProgramState();
  view.outputs(devices);
  if (!$('mechanical').hidden) caseViewer?.outputs(devices);
  $('deviceOutputs').hidden = !entries.length;
  $('deviceOutputs').textContent = entries
    .map(
      ([ref, v]) =>
        ref +
        ' · ' +
        (v.unknown.length
          ? 'Waiting on ' + v.unknown.join(', ')
          : v.lit.slice().sort().join(' ') || 'Off'),
    )
    .join(' · ');
}
function event(e) {
  if (e.t === 'peripheral') {
    sampleOutputs(e.snapshot);
  }
  if (e.t === 'serial' && e.src === 'uart0') serial(e.data);
  if (e.t === 'stat') {
    t = e.time;
    const bits = BigInt('0x' + e.gpio_in.replace(/^0x/i, ''));
    for (const [i, pin] of jumperPins.entries()) {
      const badge = $(i ? 'rightLevel' : 'leftLevel'),
        high = !!(bits & (1n << BigInt(pin)));
      if (badge.textContent !== (high ? 'HIGH' : 'LOW')) {
        badge.textContent = high ? 'HIGH' : 'LOW';
        badge.classList.toggle('high', high);
      }
    }
    if (waiting?.until <= t) {
      waiting = null;
      advance();
    }
    redraw();
  }
  if (e.t === 'edge') {
    simulator.edge(e);
    const trace = pins[e.pin];
    if (!trace) return;
    if (signalPins.has(e.pin) && trace.at(-1).level !== e.level) {
      signalHistory.push(e);
      if (signalHistory.length > 24) signalHistory.shift();
    }
    trace.push(e);
    if (trace.length > 512) trace.shift();
    showLevel(e.pin, e.level);
    if (waiting && e.pin === controls[waiting.ref].gpio && (e.level === 0) === waiting.down)
      waiting.until = e.time + 0.04;
    redraw();
  }
}
function fail(err) {
  const retryPrevious = pending?.image && !!pending.done;
  if (pending?.image) {
    finish(String(err));
    notice('Boot failed. Reset to retry the previous build.', 'bad');
  }
  clearTimeout(watchdog);
  board?.stop();
  status('Stopped', 'error');
  for (const [ref, button] of switches) {
    button.classList.remove('down');
    view.press(false, ref);
  }
  hint.textContent = 'Simulation stopped. Press Reset to try again.';
  log(String(err));
  if (retryPrevious) {
    boot();
    notice('Preview boot failed · Restarted previous firmware', 'bad');
  }
}
function boot(image = lastImage) {
  simulator.reset();
  pulseTime = reportedMode = '';
  reportMode();
  for (const id of ['leftLevel', 'rightLevel']) {
    $(id).textContent = '—';
    $(id).classList.remove('high');
  }
  board?.stop();
  clearTimeout(watchdog);
  t = 0;
  partial = '';
  held = false;
  waiting = null;
  driveQueue = [];
  pressed.clear();
  signalHistory.length = 0;
  signalPins.clear();
  sampleOutputs();
  pins = {};
  for (const ref of lamps.keys()) {
    const pin = controls[ref].gpio;
    pins[pin] = [{ time: 0, level: 0 }];
    showLevel(pin, 0);
  }
  for (const [ref, button] of switches) {
    const pin = controls[ref].gpio;
    pins[pin] = [{ time: 0, level: 1 }];
    showLevel(pin, 1);
    button.classList.remove('down');
    view.press(false, ref);
  }
  hint.innerHTML = defaultHint;
  placeJumper(position);
  for (const d of Object.values(currentBoard.data.devices)) {
    if (!d.program) continue;
    for (const { gpio } of Object.values(d.pins)) {
      if (gpio == null || pins[gpio] || !$('level-' + gpio)) continue;
      if ($('trace-' + gpio)?.dataset.events) signalPins.add(gpio);
      const level = d.program.events?.length ? 1 : 0;
      pins[gpio] = [{ time: 0, level }];
      showLevel(gpio, level);
    }
  }
  if (currentBoard.variant === 'shift' && switches.size)
    hint.textContent =
      'Hold ' +
      defaultButton(controls) +
      ' to shift in the next digit. Release to latch it onto the display.';
  if (Object.values(devices).some((v) => v.actions.includes('cw') && v.actions.includes('ccw')))
    hint.textContent = 'Drag or scroll to turn. Use the panel for other actions.';
  logs.replaceChildren();
  status('Booting');
  redraw();
  watchdog = setTimeout(() => fail('Firmware boot timed out.'), 15000);
  try {
    board = startBoard(event, fail, image, position, controls, currentBoard.data.devices);
  } catch (err) {
    fail(err);
  }
}
function bindSwitch(button, ref) {
  button.onpointerdown = (e) => {
    if (e.button !== 0 || !e.isPrimary || button.disabled) return;
    button.setPointerCapture(e.pointerId);
    press(true, false, ref);
  };
  button.onpointerup =
    button.onpointercancel =
    button.onlostpointercapture =
      (e) => {
        if (e.isPrimary) press(false, false, ref);
      };
  button.onclick = (e) => {
    if (e.detail === 0) {
      press(true, false, ref);
      press(false, false, ref);
    }
  };
}
$('programDialog').onclose = releaseAll;
function releaseAll() {
  for (const ref of pressed) press(false, false, ref);
}
const shortcut = (e) => e.code === 'Space' || (e.code === 'Enter' && e.target === $('switch'));
window.addEventListener('keydown', (e) => {
  if (
    $('simTab').getAttribute('aria-pressed') !== 'true' ||
    $('connections').open ||
    !switches.size ||
    !shortcut(e) ||
    e.ctrlKey ||
    e.altKey ||
    e.metaKey ||
    e.target.closest(
      '.boardSwitch:not(#switch),.partInput,.inputActions,#apiDialog,#programDialog,#assistant,#caseCode,.terminal, #reset, #jp1, .viewTools, .boardTitle, .views',
    )
  )
    return;
  e.preventDefault();
  if (!e.repeat) press(true);
});
window.addEventListener('keyup', (e) => {
  if (shortcut(e) && held) {
    e.preventDefault();
    press(false);
  }
});
window.addEventListener('blur', releaseAll);
window.addEventListener('resize', () => {
  if (pins) redraw();
});
let editor, worker, original, activeSource, lastImage, pending, buildTimer, trial;
$('reset').onclick = () => boot();
$('clear').onclick = () => {
  logs.replaceChildren();
  simulator.reset();
};
$('hideNotice').onclick = () => ($('notice').hidden = true);
function notice(text, cls = '') {
  $('result').textContent = text;
  $('notice').className = cls;
  $('notice').hidden = false;
  $('hideNotice').hidden = cls === 'busy';
}
function tab(source) {
  logs.hidden = $('port').hidden = $('clear').hidden = source;
  $('editor').hidden = $('download').hidden = $('restore').hidden = !source;
  $('sourceTab').setAttribute('aria-pressed', source);
  $('serialTab').setAttribute('aria-pressed', !source);
  if (!source) logs.scrollTop = logs.scrollHeight;
  else editor?.layout();
}
$('sourceTab').onclick = () => tab(true);
$('serialTab').onclick = () => tab(false);
function update() {
  if (!editor) return;
  const dirty = editor.getValue() !== activeSource;
  $('change').textContent = pending
    ? 'Building locally…'
    : trial
      ? 'Claude preview · Read only'
      : dirty
        ? 'Unbuilt changes'
        : 'In sync';
  $('sourceTab').classList.toggle('dirty', dirty);
  $('restore').disabled = editor.getValue() === original || !!pending || !!trial;
  $('build').disabled = $('reset').disabled = !!pending;
  setBoardBusy(loadingBoard);
}
function finish(error) {
  const job = pending;
  clearTimeout(buildTimer);
  pending = null;
  editor?.updateOptions({ readOnly: !!trial });
  update();
  job?.done?.(error, job.warnings);
}
function diagnostics(text) {
  const markers = [];
  for (const m of text.matchAll(/main\.c:(\d+):(\d+): (.*?)(?:error|warning): ([^\n]+)/g)) {
    const row = +m[1],
      col = +m[2];
    markers.push({
      startLineNumber: row,
      endLineNumber: row,
      startColumn: col,
      endColumn: col + 1,
      message: m[4],
      severity: m[0].includes('warning:')
        ? monaco.MarkerSeverity.Warning
        : monaco.MarkerSeverity.Error,
    });
  }
  monaco.editor.setModelMarkers(editor.getModel(), 'clang', markers);
  if (markers.length) editor.revealLineInCenterIfOutsideViewport(markers[0].startLineNumber);
}
function buildError(message) {
  const manual = !pending?.done;
  finish(message);
  tab(true);
  if (manual) diagnostics(message);
  notice('Build failed · Previous firmware unchanged\n' + message.trim(), 'bad');
}
function disposeCompiler(msg) {
  worker?.terminate();
  worker = null;
  buildError(msg);
}
function build() {
  if (!editor || pending || loadingBoard || trial || simulator.testing()) return;
  startBuild(editor.getValue());
}
function startBuild(source, done) {
  pending = { start: performance.now(), source, done };
  editor.updateOptions({ readOnly: true });
  update();
  diagnostics('');
  notice('Preparing build…', 'busy');
  buildTimer = setTimeout(() => disposeCompiler('Build timed out. Try a smaller program.'), 90000);
  try {
    if (!worker) {
      worker = new Worker(new URL('./compiler/build.js', import.meta.url), { type: 'module' });
      worker.onerror = (e) => disposeCompiler(e.message || 'Compiler worker could not start.');
      worker.onmessage = ({ data }) => {
        if (!pending) return;
        if (data.stage) return notice(data.stage, 'busy');
        clearTimeout(buildTimer);
        if (data.error) return buildError(data.error);
        pending.image = data.image;
        pending.warnings = data.warnings;
        if (!pending.done) diagnostics(data.warnings);
        notice('Starting ESP32-S3…', 'busy');
        boot(data.image);
      };
    }
    worker.postMessage({ source, pullups: pullupPins(currentBoard?.data) });
  } catch (e) {
    disposeCompiler(e.message);
  }
}
$('build').onclick = build;
async function setup() {
  const response = await fetch(exampleSource || 'main.c');
  if (!response.ok) throw Error('Cannot load main.c');
  original = await response.text();
  activeSource = exampleSource ? null : original;
  window.require.config({ paths: { vs: new URL('./monaco/vs', import.meta.url).href } });
  await new Promise((resolve, reject) =>
    window.require(['vs/editor/editor.main'], resolve, reject),
  );
  const monoFamily = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim();
  await document.fonts.load('14px ' + monoFamily).catch(() => {});
  monaco.editor.defineTheme('bench', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'comment', foreground: 'aca89b' },
      { token: 'number', foreground: 'f2b38e' },
      { token: 'keyword', foreground: 'aecbe3' },
      { token: 'string', foreground: 'c8d8a9' },
    ],
    colors: {
      'editor.background': '#252522',
      'editor.lineHighlightBackground': '#30302c',
      'editor.foreground': '#f2efe7',
      'editorLineNumber.foreground': '#999789',
      'editorLineNumber.activeForeground': '#e1dbce',
      'editor.selectionBackground': '#694233',
    },
  });
  const model = monaco.editor.createModel(original, 'c', monaco.Uri.parse('file:///main.c'));
  editor = monaco.editor.create($('editor'), {
    model,
    theme: 'bench',
    ariaLabel: 'Firmware main.c',
    automaticLayout: true,
    minimap: { enabled: false },
    scrollBeyondLastLine: false,
    stickyScroll: { enabled: false },
    fontSize: 14,
    lineHeight: 22,
    lineNumbersMinChars: 3,
    tabSize: 4,
    fontFamily: monoFamily,
    padding: { top: 10, bottom: 12 },
    overviewRulerBorder: false,
    renderLineHighlight: 'line',
    scrollbar: { alwaysConsumeMouseWheel: false },
    folding: true,
    wordWrap: 'on',
    links: false,
  });
  editor.onDidChangeModelContent(() => {
    diagnostics('');
    $('notice').hidden = true;
    update();
  });
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, build);
  $('restore').onclick = () => {
    editor.pushUndoStop();
    editor.executeEdits('restore', [{ range: model.getFullModelRange(), text: original }]);
    editor.pushUndoStop();
    editor.setPosition({ lineNumber: 1, column: 1 });
    editor.setScrollTop(0);
  };
  $('download').onclick = (e) => {
    const url = URL.createObjectURL(new Blob([editor.getValue()], { type: 'text/plain' }));
    e.currentTarget.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  };
  update();
}

// The C program and the PCB are independent inputs. A wiring change reboots
// the same binary, leaving any unsaved Monaco edits untouched.
function pullupPins(data) {
  const pins = Object.values(data?.devices ?? {}).flatMap((d) =>
    d.program.inputs.map((n) => d.pins[n]),
  );
  return [...new Set(pins.filter((p) => p.pullup && p.gpio != null).map((p) => p.gpio))].sort(
    (a, b) => a - b,
  );
}
// The emulator consumes pin bindings and peripheral programs, independent
// of pad coordinates, tracks and substrate geometry.
function electricalState({ controls, devices }) {
  return JSON.stringify([controls, devices], (key, value) =>
    key === 'center' ? undefined : value,
  );
}
function useBoard(data, name, variant = 'A', edited = false, standalone = false) {
  const keepRunning = edited && electricalState(currentBoard.data) === electricalState(data);
  const rebind =
    lastImage && activeSource && pullupPins(currentBoard?.data).join() !== pullupPins(data).join();
  currentBoard = { data, name, variant, standalone };
  assistant.boardChanged(data);
  controls = data.controls;
  if (keepRunning) {
    $('wiringLabel').textContent = 'KiCad wiring · edited';
    $('originalBoard').hidden = false;
    view.outputs(devices);
    return;
  }
  header = jumperOf(controls);
  for (const node of [jp, ...document.querySelectorAll('.jpTitle,.jpSignals')])
    node.hidden = !header;
  const [left, , right] = header?.pins ?? [];
  jumperPins = header ? [left.gpio, right.gpio] : [];
  if (header) {
    $('jumperName').textContent = header.ref + ' jumper';
    jp.setAttribute('aria-label', $('jumperName').textContent);
    $('leftGPIO').textContent = 'GPIO ' + left.gpio;
    $('rightGPIO').textContent = 'GPIO ' + right.gpio;
  }
  ({ switches, lamps, traces } = mountControls(controls, bindSwitch));
  $('boardFile').textContent = name;
  $('paths').replaceChildren();
  function row(part, signal, path) {
    const tr = document.createElement('tr');
    for (const value of [
      part,
      path + ' → ' + data.module + '.' + signal.pad,
      'GPIO ' + signal.gpio,
    ]) {
      const cell = document.createElement('td');
      cell.textContent = value;
      tr.append(cell);
    }
    $('paths').append(tr);
  }
  for (const ref of switches.keys()) row(ref, controls[ref], controls[ref].net);
  for (const [ref, device] of Object.entries(data.devices)) {
    if (lamps.has(ref)) continue;
    for (const [n, pin] of Object.entries(device.pins)) {
      if (pin.gpio != null)
        row(
          ref + '.' + n,
          pin,
          [pin.net + (pin.pullup ? ' (pull-up ' + pin.pullup + ')' : ''), pin.series, pin.upstream]
            .filter(Boolean)
            .join(' → '),
        );
      else {
        const tr = $('paths').insertRow();
        for (const text of [
          ref + '.' + n,
          pin.net || 'No net',
          pin.output
            ? 'Output'
            : pin.driver
              ? 'From ' + pin.driver
              : pin.unresolved
                ? 'Unresolved'
                : pin.level
                  ? '3.3 V'
                  : 'GND',
        ])
          tr.insertCell().textContent = text;
      }
    }
  }
  mountInputs(data, (ref, action) => {
    if (ready && !simulator.testing()) interact(ref, action);
  });
  $('programs').disabled = !Object.keys(data.devices).length;
  const modeled = Object.keys(data.devices).filter((ref) => !lamps.has(ref));
  const groups = [
    switches.size && (switches.size === 1 ? 'Button' : 'Buttons'),
    lamps.size && (lamps.size === 1 ? 'LED' : 'LEDs'),
  ].filter(Boolean);
  $('benchTitle').textContent =
    variant === 'shift'
      ? 'Shift register & display'
      : modeled.length === 1
        ? data.placements[modeled[0]].footprint.split(':').at(-1)
        : modeled.length
          ? 'Connected components'
          : groups.join(' & ') || 'Simulator';
  for (const ref of lamps.keys()) {
    const lamp = controls[ref];
    const ohms = /^\d+(\.\d+)?$/.test(lamp.resistance) ? lamp.resistance + ' Ω' : lamp.resistance;
    row(ref, lamp, [lamp.terminal, lamp.series + ' (' + ohms + ')', lamp.net].join(' → '));
  }
  if (header) {
    row(header.ref + '.1', left, left.net);
    row(header.ref + '.3', right, right.net);
  }
  const grounded = [...switches.keys(), ...(header ? [header.ref + '.2'] : [])];
  $('wiringNote').textContent = [
    grounded.length ? 'Grounded at ' + data.ground + ' · ' + grounded.join(', ') + '.' : '',
    ...Array.from(lamps.keys(), (ref) => ref + ' is active ' + controls[ref].active + '.'),
    'Paths follow pad nets, without checking copper continuity.',
  ]
    .filter(Boolean)
    .join(' ');
  $('originalBoard').hidden = data === originalBoard;
  $('sampleBoard').hidden = variant === 'B';
  $('wiringLabel').textContent =
    data === originalBoard
      ? 'KiCad wiring'
      : variant === 'B'
        ? 'KiCad wiring · Rev B'
        : 'KiCad wiring · local';
  if (variant === 'display' || variant === 'encoder-start')
    $('wiringLabel').textContent = 'KiCad wiring · Display';
  if (variant === 'shift') $('wiringLabel').textContent = 'KiCad wiring · Shift register';
  if (variant === 'encoder') $('wiringLabel').textContent = 'KiCad wiring · Encoder';
  if (edited) $('wiringLabel').textContent = 'KiCad wiring · edited';
  $('reset').disabled = false;
  // Preserve the last built program, including when the editor has unsaved edits.
  if (rebind) startBuild(activeSource);
  else boot();
}

const dialog = $('connections');
$('wiring').onclick = () => {
  releaseAll();
  $('boardFeedback').hidden = true;
  dialog.showModal();
};
$('closeWiring').onclick = () => dialog.close();
$('loadBoard').onclick = () => $('pcbFile').click();
function setBoardBusy(busy) {
  loadingBoard = busy;
  for (const id of ['loadBoard', 'originalBoard', 'sampleBoard'])
    $(id).disabled = busy || !!pending || !!trial;
  $('build').disabled = busy || !!pending || !!trial || !editor;
  $('mechTab').disabled = $('pcbTab').disabled = busy || !!pending || !!trial || !currentBoard;
  $('schTab').disabled = $('pcbTab').disabled || !!currentBoard?.standalone;
  $('schTab').title = currentBoard?.standalone ? 'This PCB was opened without a schematic.' : '';
}
async function readPCB(name) {
  const response = await fetch('model/' + name, { cache: 'no-store' });
  if (!response.ok) throw Error('Cannot load ' + name);
  const data = inferBoard(await response.text());
  data.geometry = await bundledLayout(data.source, name.replace(/\.kicad_pcb$/, ''));
  return data;
}
function validateLayout(revision) {
  if (!revision.size.every((n) => Number.isFinite(n) && n > 0 && n <= 250))
    throw Error('The simulator supports board dimensions up to 250 mm.');
  if (revision.geometry) {
    const outlines = revision.geometry.find((g) => g.$ === 'board')?.outline;
    if (outlines?.length !== 1 || !outlines[0].outline.length)
      throw Error('Use a single closed board outline.');
    const { outline, holes = [] } = outlines[0];
    for (const f of revision.geometry.filter((g) => g.$ === 'footprint')) {
      if (!inside(f.pos, outline) || holes.some((h) => inside(f.pos, h)))
        throw Error('Place ' + f.ref + ' inside the board outline before running it.');
    }
  }
  for (const [ref, pose] of Object.entries(revision.placements)) {
    if (pose.layer !== 'F.Cu' || ![pose.x, pose.z, pose.angle].every(Number.isFinite))
      throw Error('Expected a valid front-side placement for ' + ref + '.');
    if (
      !pose.body &&
      !Object.hasOwn(meshes.footprints, pose.footprint) &&
      !pose.footprint.startsWith('MountingHole:')
    )
      throw Error('Missing 3D model for ' + ref + ' (' + pose.footprint + ').');
  }
}
async function switchBoard(variant, file) {
  if (loadingBoard || pending || trial) return;
  const name = file?.name ?? (variant === 'B' ? 'Bench-01-B.kicad_pcb' : 'Bench-01.kicad_pcb');
  setBoardBusy(true);
  $('boardFeedback').hidden = true;
  try {
    if (file?.size > 8 * 1024 * 1024) throw Error('Board exceeds 8 MiB.');
    const revision = file
      ? inferBoard(await file.text())
      : variant === 'A'
        ? originalBoard
        : await readPCB(name);
    validateLayout(revision);
    if (file) {
      const programs = Object.entries(revision.devices)
        .filter(
          ([ref]) =>
            revision.placements[ref].embedded || revision.placements[ref].body?.model?.program,
        )
        .map(([ref]) => ref);
      if (
        programs.length &&
        !confirm(
          'Run the embedded digital simulation for ' +
            programs.join(', ') +
            ' in the QuickJS sandbox? Cancel to keep the current board.',
        )
      )
        return;
      if ($('device').dataset.view === 'render')
        throw Error('Loading a custom layout requires WebGL 2.');
      $('boardFeedback').classList.add('reading');
      $('boardFeedback').textContent = 'Reading the board geometry in KiCad…';
      $('boardFeedback').hidden = false;
      revision.geometry = await layoutFromFile(revision.source);
      validateLayout(revision);
    }
    const activate = await view.prepare(variant, revision);
    if (!dialog.open) return;
    if (!pcb.release()) return;
    activate();
    useBoard(revision, name, variant, false, !!file);
    dialog.close();
  } catch (err) {
    $('boardFeedback').textContent = 'Board unchanged. ' + err.message;
    $('boardFeedback').hidden = false;
  } finally {
    $('boardFeedback').classList.remove('reading');
    setBoardBusy(false);
  }
}
$('originalBoard').onclick = () => switchBoard('A');
$('sampleBoard').onclick = () => switchBoard('B');
$('pcbFile').onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (file) switchBoard('A', file);
};

// The preview has its own Monaco model. Discard restores the editor's undo
// stack and its unbuilt edits independently of the last working binary.
function stageFirmware(source) {
  trial ??= {
    model: editor.getModel(),
    view: editor.saveViewState(),
    image: lastImage,
    activeSource,
  };
  const previous = editor.getModel();
  editor.setModel(monaco.editor.createModel(source, 'c'));
  if (previous !== trial.model) previous.dispose();
  const diff = sourceDiff(trial.model.getValue(), source);
  tab(true);
  editor.revealLineInCenter(Math.min(diff.line, editor.getModel().getLineCount()));
  $('fwRemoved').textContent = diff.removed.map((s) => '− ' + s).join('\n');
  $('fwAdded').textContent = diff.added.map((s) => '+ ' + s).join('\n');
  $('fwTitle').textContent =
    diff.removed.length || diff.added.length ? 'main.c · Line ' + diff.line : 'main.c · Rebuild';
}
function reviewFirmware(apply) {
  if (!trial || pending) return false;
  const before = trial,
    preview = editor.getModel(),
    source = preview.getValue();
  trial = null;
  editor.setModel(before.model);
  preview.dispose();
  editor.updateOptions({ readOnly: false });
  editor.restoreViewState(before.view);
  if (apply) {
    const diff = sourceDiff(before.model.getValue(), source);
    editor.pushUndoStop();
    editor.executeEdits('claude', [{ range: before.model.getFullModelRange(), text: source }]);
    editor.pushUndoStop();
    editor.revealLineInCenter(Math.min(diff.line, before.model.getLineCount()));
    notice('Applied main.c · Running on ESP32-S3');
  } else {
    lastImage = before.image;
    activeSource = before.activeSource;
    boot();
    notice('Discarded preview · Restarted previous firmware');
  }
  update();
  return true;
}
function buildPreview(next, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    function cancel() {
      const started = !!pending?.image;
      worker?.terminate();
      worker = null;
      finish('Build stopped.');
      if (started) boot();
      notice('Build stopped · Previous firmware unchanged');
    }
    signal.addEventListener('abort', cancel, { once: true });
    startBuild(next, (error, warnings) => {
      signal.removeEventListener('abort', cancel);
      if (error) reject(Error(error.slice(0, 2400)));
      else resolve(warnings?.slice(0, 1500) || '');
    });
  });
}
const simulator = createFirmwareTools({
  state() {
    const indicators = Object.fromEntries(
      [...lamps.keys()].map((ref) => [
        ref,
        {
          gpio: controls[ref].gpio,
          level: pins?.[controls[ref].gpio]?.at(-1)?.level,
          lit: !!devices[ref]?.lit.length,
        },
      ]),
    );
    const levels = Object.fromEntries(
      [...switches.keys()].map((ref) => [ref, pins?.[controls[ref].gpio]?.at(-1).level]),
    );
    return {
      board,
      time: t,
      levels,
      indicators,
      buttonDown: held || !!waiting || !!driveQueue?.length,
      running: ready,
      ready: !!editor && !pending && !loadingBoard,
      summary: {
        time: t,
        board: currentBoard?.name,
        unrouted: currentBoard?.data.unrouted,
        controls,
        devices,
        preview: !!trial,
        shunt: header ? position : null,
        jumperLevels: header ? [$('leftLevel').textContent, $('rightLevel').textContent] : [],
        levels,
        indicators,
        mode: reportedMode,
        get recentEdges() {
          return Object.keys(pins)
            .map(Number)
            .flatMap((pin) =>
              pins[pin]
                .filter((e) => e.t === 'edge' && e.time >= t - 5)
                .slice(-12)
                .map((e) => ({ gpio: pin, level: e.level, time: e.time })),
            )
            .sort((a, b) => a.time - b.time);
        },
      },
    };
  },
  read: () => ({
    source: editor.getValue(),
    version: editor.getModel().id + ':' + editor.getModel().getVersionId(),
    inSync: editor.getValue() === activeSource,
    preview: !!trial,
  }),
  build: buildPreview,
  interact,
  drive: (down, ref) => press(down, true, ref),
  jumper(side) {
    if (!header) throw Error('This board has no jumper.');
    placeJumper(side);
    driveQueue.push({ position });
    advance();
  },
});

const demo = new URLSearchParams(location.search).get('demo');
const exampleSource =
  demo === 'shift'
    ? 'model/shift.c'
    : demo === 'encoder'
      ? 'model/encoder.c'
      : ['display', 'encoder-start'].includes(demo)
        ? 'model/counter.c'
        : null;
const revBDemo = demo === 'rev-b';
let mechanical, caseViewer, opening;
function draftBoard({ source, geometry, outlineClosed, unrouted }) {
  if (outlineClosed === false) throw Error('Close the board outline before running this revision.');
  const revision = inferBoard(source);
  revision.geometry = geometry;
  revision.unrouted = unrouted;
  validateLayout(revision);
  return revision;
}
const assistant = attachAssistant({
  sheet: () => pcb.sheet,
  openPCB: (signal) => pcb.live(signal),
  latestPCB: () => pcb.snapshot(),
  matchesPCB: (source, data) => pcb.matches(source, data),
  async inspectBoard(signal) {
    signal.throwIfAborted();
    const latest = pcb.snapshot(true);
    return view.inspect(latest ? draftBoard(latest) : currentBoard.data);
  },
  simulator,
  reviewFirmware,
  hasTrial: () => !!trial,
  current: () => currentBoard,
  async syncSimulator(signal, reveal) {
    if (!currentBoard || loadingBoard) throw Error('Wait for the board operation to finish.');
    const summary = await pcb.synchronize();
    signal.throwIfAborted();
    if (reveal) pcb.showSimulator();
    // Electrical edits may rebuild the last binary to bind new pull-ups.
    const start = performance.now();
    while (pending || (!ready && !$('run').classList.contains('error'))) {
      if (performance.now() - start > 25000)
        throw Error('Simulator still starting. Retry this tool shortly.');
      await new Promise((resolve) => setTimeout(resolve, 40));
      signal.throwIfAborted();
    }
    return summary;
  },
  viewer: () => caseViewer,
  context: () =>
    !$('schWorkspace').hidden
      ? 'Bench-01.kicad_sch'
      : $('mechanical').hidden
        ? currentBoard?.name || 'Bench 01'
        : $('caseSource').textContent,
  async openDesign() {
    if (!currentBoard || pending || loadingBoard)
      throw Error('Wait for the board to finish loading.');
    if ($('mechanical').hidden) {
      if ($('mechTab').disabled) throw Error('Finish the current board operation first.');
      $('mechTab').click();
      const start = performance.now();
      while ($('mechanical').hidden) {
        if (!$('pcbMessage').hidden || performance.now() - start > 12000)
          throw Error('Finish the KiCad edit and try again.');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    await opening;
    if (!caseViewer || !$('caseLoading').hidden) throw Error('The 3D view is unavailable.');
    return caseViewer;
  },
});
const pcb = createPCBEditor({
  current: () => currentBoard,
  beforeOpen: releaseAll,
  onReturn: () => {
    editor?.layout();
    redraw();
  },
  design(preview) {
    opening = loadDesign(preview);
  },
  async run(snapshot, preview = false) {
    const revision = draftBoard(snapshot);
    const { unrouted } = snapshot;
    const { variant, name } = currentBoard;
    if (preview) return revision;
    if (loadingBoard || pending || trial || simulator.testing())
      throw Error('Finish the current firmware operation before updating the board.');
    if ($('device').dataset.view !== '3d')
      throw Error('Applying board edits requires the WebGL 2 viewer.');
    const activate = await view.prepare(variant, revision);
    const previous = board;
    activate();
    useBoard(revision, name, variant, true, currentBoard.standalone);
    const summary = Number.isInteger(unrouted)
      ? unrouted + ' unrouted connection' + (unrouted === 1 ? '' : 's')
      : 'GPIO connections refreshed';
    const detail = '3D board rebuilt · ' + summary + '. Simulation uses pad nets.';
    if (!pending) notice('KiCad · ' + detail, unrouted ? 'warn' : '');
    return (
      detail +
      ' ' +
      (previous === board && !pending
        ? 'Kept ESP32 running.'
        : 'Wiring or program changed. Restarted ESP32.')
    );
  },
});

async function loadDesign(preview) {
  assistant.boardChanged(preview || currentBoard.data);
  $('caseSource').textContent = (preview ? 'KiCad preview · ' : '') + currentBoard.name;
  $('caseExport').disabled = true;
  try {
    mechanical ??= import('./mechanical.js').then((m) =>
      m.createMechanical((down, ref) => press(down, false, ref)),
    );
    caseViewer = await mechanical;
    if (!$('mechanical').hidden) {
      await caseViewer.show(preview || currentBoard.data, position, !preview);
      caseViewer.outputs(devices);
    }
  } catch (error) {
    mechanical = null;
    $('caseLoading').hidden = false;
    $('caseLoading').textContent = 'Cannot build enclosure. ' + error.message;
    console.error(error);
  }
  assistant.boardChanged(preview || currentBoard.data);
}

async function initialize() {
  originalBoard = await readPCB('Bench-01.kicad_pcb');
  view = mountBoard(originalBoard);
  $('wiring').disabled = false;
  if (revBDemo || exampleSource) {
    const variant = revBDemo ? 'B' : demo;
    const name = 'Bench-01-' + variant + '.kicad_pcb',
      revision = await readPCB(name);
    const activate = await view.prepare(variant, revision);
    activate();
    useBoard(revision, name, variant);
  } else useBoard(originalBoard, 'Bench-01.kicad_pcb');
  $('mechTab').disabled = $('schTab').disabled = $('pcbTab').disabled = false;
  await setup().catch((e) => {
    notice('Editor failed to load. ' + e.message, 'bad');
    tab(false);
  });
  if (exampleSource) build();
}
initialize().catch((err) => {
  status('Board error', 'error');
  $('loadingBoard').textContent = err.message;
  hint.textContent = 'Check the KiCad file and reload.';
});

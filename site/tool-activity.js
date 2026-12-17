// Only display tool requests and their browser results. Partial input is for
// preview only. The adapters still own parsing, validation and dispatch.
function node(tag, cls, text = '') {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
}
const pretty = (value) => JSON.stringify(value, null, 2);
function requestText(args) {
  if (
    Array.isArray(args.edits) &&
    args.edits.length &&
    args.edits.every((e) => typeof e?.find === 'string' && typeof e.replace === 'string')
  ) {
    return args.edits
      .map(
        (e) => '− ' + e.find.replaceAll('\n', '\n− ') + '\n+ ' + e.replace.replaceAll('\n', '\n+ '),
      )
      .join('\n\n');
  }
  const { script, ...rest } = args;
  if (typeof script === 'string')
    return (Object.keys(rest).length ? pretty(rest) + '\n\n' : '') + script;
  if (typeof args.program?.script === 'string') {
    const { script, ...program } = args.program;
    const { program: original, ...meta } = args;
    return pretty(Object.keys(program).length ? { ...meta, program } : meta) + '\n\n' + script;
  }
  return Object.keys(args).length ? pretty(args) : 'No arguments';
}
function partialText(raw) {
  // A script may span hundreds of JSON deltas. Decode complete escapes for
  // readability, leaving the original input stream entirely untouched.
  const match = /"(?:script|replace)"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(raw);
  if (match)
    try {
      return JSON.parse('"' + match[1] + '"');
    } catch {}
  return raw;
}
function outputText(text) {
  if (text.length > 100000) return text.slice(0, 100000) + '\n… Result truncated for display';
  try {
    const data = JSON.parse(text);
    if (typeof data?.source === 'string') {
      const { source, ...rest } = data;
      return pretty(rest) + '\n\n' + source;
    }
    if (data && typeof data === 'object') return pretty(data);
  } catch {}
  return text;
}

function makeStep(log, name, scroll) {
  const root = node('details', 'toolStep');
  const head = node('summary', 'tool waiting');
  const drafting = {
    build_enclosure: 'Writing enclosure code',
    build_firmware: 'Editing firmware',
    execute_pcb_script: 'Writing PCB script',
    execute_schematic_script: 'Writing schematic script',
    check_pcb_routing: 'Preparing routing check',
    create_footprint: 'Drawing footprint',
    create_component_program: 'Writing simulation code',
    create_component_model: 'Building 3D model',
  };
  const label = node(
    'span',
    'stepLabel',
    Object.hasOwn(drafting, name) ? drafting[name] : 'Preparing tool call',
  );
  const time = node('span', 'stepTime');
  const body = node('div', 'stepBody');
  body.setAttribute('aria-live', 'off');
  const method = node('code', 'stepMethod', name);
  const request = node('pre', 'stepInput');
  const stage = node('div', 'stepStage', 'Receiving arguments…');
  head.append(label, time);
  body.append(method, request, stage);
  root.append(head, body);
  root.open = true;
  log.append(root);
  scroll();
  const started = performance.now();
  let raw = '',
    frame = 0;
  const tick = () => {
    const seconds = Math.floor((performance.now() - started) / 1000);
    time.textContent = seconds ? seconds + 's' : '';
  };
  function append(chunk) {
    raw += chunk;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const follow = request.scrollHeight - request.scrollTop - request.clientHeight < 20;
      request.textContent = partialText(raw);
      stage.textContent = 'Receiving arguments · ' + raw.length.toLocaleString() + ' characters';
      if (follow) request.scrollTop = request.scrollHeight;
      scroll();
    });
  }
  function run(args, caption) {
    cancelAnimationFrame(frame);
    label.textContent = caption;
    request.textContent = requestText(args);
    stage.textContent = 'Running…';
    scroll();
  }
  function finish(content, error, interrupted) {
    cancelAnimationFrame(frame);
    tick();
    if (interrupted) {
      label.textContent = 'Interrupted · ' + name.replaceAll('_', ' ');
      request.textContent = partialText(raw) || request.textContent;
    }
    head.className = 'tool' + (error ? ' issue' : interrupted ? ' interrupted' : '');
    stage.remove();
    root.open = false;
    // Keep long results and image decoding off the hot path.
    root.addEventListener('toggle', function expand() {
      if (!root.open) return;
      root.removeEventListener('toggle', expand);
      request.scrollTop = 0;
      if (!content?.length) return;
      body.append(node('div', 'stepStage', error ? 'Error' : 'Result'));
      for (const item of content) {
        if (item.type === 'text') body.append(node('pre', 'stepResult', outputText(item.text)));
        if (item.type === 'image' && item.mimeType === 'image/png') {
          const img = node('img', 'stepImage');
          img.alt = name.replaceAll('_', ' ') + ' result';
          img.src = 'data:image/png;base64,' + item.data;
          body.append(img);
        }
      }
    });
    scroll();
  }
  function trace(text) {
    body.append(node('pre', 'stepResult', text));
  }
  return {
    name,
    label,
    append,
    run,
    tick,
    finish,
    trace,
    remove() {
      cancelAnimationFrame(frame);
      root.remove();
    },
  };
}

export function toolActivity(log, scroll) {
  const pending = new Map();
  function input({ id, name, chunk }) {
    if (!pending.has(id)) pending.set(id, makeStep(log, name, scroll));
    if (chunk) pending.get(id).append(chunk);
  }
  function begin({ name, id, args }, caption) {
    // The local MCP bridge assigns a fresh result ID. Pair its requests
    // with streamed calls in arrival order within the same tool name.
    const key = pending.has(id) ? id : ([...pending].find(([, s]) => s.name === name)?.[0] ?? id);
    const step = pending.get(key) ?? makeStep(log, name, scroll);
    pending.set(key, step);
    step.run(args, caption);
    return {
      label: step.label,
      trace: step.trace,
      finish(content, error) {
        pending.delete(key);
        step.finish(content, error, false);
      },
    };
  }
  return {
    input,
    begin,
    get active() {
      return pending.size > 0;
    },
    tick() {
      for (const step of pending.values()) step.tick();
    },
    // A deferred batch never ran. Leave the next step in the review card.
    defer() {
      for (const step of pending.values()) step.remove();
      pending.clear();
    },
    stop() {
      for (const step of pending.values()) step.finish(null, false, true);
      pending.clear();
    },
  };
}

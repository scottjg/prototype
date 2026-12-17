import { disposeFrame, openKiCad } from './kicad-frame.js';
// One lazily created, same-origin KiCad runtime. Switching views keeps its
// virtual files, selection, camera and undo stack alive.
import { createSchematic } from './schematic-editor.js';
const $ = (id) => document.getElementById(id);
export function createPCBEditor({ current, beforeOpen, onReturn, run, design }) {
  const sheet = createSchematic({ current, show, syncSource, stagePCB, replacePCB, previewPCB });
  const panel = $('pcbWorkspace'),
    loading = $('pcbLoading'),
    message = $('pcbMessage');
  const tools = [$('pcbFit'), $('pcbExport')];
  let frame,
    preview,
    synced,
    syncing,
    staging = false,
    ready = false,
    request = null,
    timer,
    alertTimer,
    scroll = 0;
  const send = (type, message) =>
    frame.contentWindow.postMessage({ type, message }, location.origin);
  function notify(text, error = false) {
    clearTimeout(alertTimer);
    message.querySelector('span').textContent = text;
    message.classList.toggle('error', error);
    message.hidden = false;
    if (!error) alertTimer = setTimeout(() => (message.hidden = true), 4200);
  }
  message.querySelector('button').onclick = () => (message.hidden = true);
  function enable() {
    for (const button of tools) button.disabled = !ready || !!request || !!preview;
    $('simTab').disabled = !!request;
    $('schTab').disabled = !!request || !!current()?.standalone;
    $('mechTab').disabled = !!request || !current();
  }
  function failed(reason) {
    clearTimeout(timer);
    ready = false;
    request = null;
    enable();
    loading.hidden = false;
    $('pcbProgress').textContent = 'KiCad could not start';
    $('pcbDetails').textContent = reason;
    $('pcbRetry').hidden = false;
    loading.classList.add('failed');
  }
  function reset() {
    clearTimeout(timer);
    clearTimeout(alertTimer);
    disposeFrame(frame);
    frame = null;
    synced = null;
    ready = false;
    request = null;
    enable();
    message.hidden = true;
  }
  function start() {
    reset();
    loading.hidden = false;
    loading.classList.remove('failed');
    $('pcbRetry').hidden = true;
    $('pcbProgress').textContent = 'Starting KiCad…';
    $('pcbDetails').textContent = 'KiCad 10 · PCBJam WebAssembly';
    frame = document.createElement('iframe');
    frame.title = 'KiCad PCB Editor';
    frame.src = 'kicad/index.html';
    $('pcbFrame').append(frame);
    timer = setTimeout(
      () => failed('The editor timed out. Check WebGL and WebAssembly JSPI support.'),
      90000,
    );
  }
  function show(next, preview) {
    const edit = next === 'pcb',
      schematic = next === 'sch',
      mechanical = next === 'mech';
    if ($(next + 'Tab').getAttribute('aria-pressed') === 'true') return;
    if ($('simTab').getAttribute('aria-pressed') === 'true') scroll = window.scrollY;
    beforeOpen();
    for (const key of ['sim', 'sch', 'pcb', 'mech'])
      $(key + 'Tab').setAttribute('aria-pressed', String(next === key));
    panel.hidden = !edit;
    $('mechanical').hidden = !mechanical;
    $('schWorkspace').hidden = !schematic;
    document.body.classList.toggle('editing', edit || schematic);
    document.body.classList.toggle('schematic', schematic);
    document.body.classList.toggle('designing', mechanical);
    window.scrollTo(0, next === 'sim' ? scroll : 0);
    if (edit) {
      $('pcbName').textContent = current().name;
      if (frame) frame.contentWindow.focus();
      else if (!staging) start();
    } else if (schematic) sheet.open();
    else if (mechanical) design(preview);
    else onReturn();
  }
  function read(action) {
    if (!ready || request || preview) return;
    request = action;
    enable();
    timer = setTimeout(() => {
      request = null;
      enable();
      notify('No response from KiCad. Finish the active tool and try again.', true);
    }, 12000);
    send('bench-read', action === 'download' ? 'download' : 'run');
  }
  function download(source) {
    const url = URL.createObjectURL(new Blob([source], { type: 'application/octet-stream' }));
    const a = document.createElement('a');
    a.download = current().name.replace(/\.kicad_pcb$/i, '') + '-edited.kicad_pcb';
    a.href = url;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  $('schTab').onclick = () => show('sch');
  $('pcbTab').onclick = () => show('pcb');
  // Read only the committed editor. A staged schematic update has its own
  // iframe, which must never become the simulator source before approval.
  function snapshot(render = false) {
    if (!ready) return null;
    const result = frame.contentWindow.benchPCB.snapshot(render);
    // Simulator geometry may outlive a replaced editor.
    return render ? structuredClone(result) : result;
  }
  async function refresh() {
    if (!ready) return;
    if (request) throw Error('Wait for KiCad to finish reading the board.');
    const target = frame;
    await target.contentWindow.benchPCB.whenIdle();
    if (target !== frame) throw Error('The PCB session changed. Retry the simulator operation.');
    if (snapshot().source === synced?.source) return;
    const next = snapshot(true);
    const summary = await run(next);
    synced = { source: next.source, data: current().data };
    message.hidden = true;
    return summary;
  }
  function synchronize() {
    syncing ??= refresh().finally(() => (syncing = null));
    return syncing;
  }
  $('simTab').onclick = async () => {
    if ($('simTab').getAttribute('aria-pressed') === 'true') return;
    const tab = document.querySelector('.views [aria-pressed="true"]');
    try {
      await synchronize();
      if (!tab || tab.getAttribute('aria-pressed') === 'true') show('sim');
    } catch (err) {
      show('pcb');
      notify('Simulator unchanged. ' + err.message, true);
    }
  };
  $('mechTab').onclick = () => {
    if (!ready || preview) return show('mech');
    try {
      if (snapshot().source === synced?.source) show('mech');
      else read('preview');
    } catch (err) {
      show('pcb');
      notify(err.message, true);
    }
  };
  $('pcbExport').onclick = () => read('download');
  $('pcbRetry').onclick = start;
  function liveBounds(target) {
    const edges = target.contentWindow.benchPCB
      .snapshot(true)
      .geometry.find((g) => g.$ === 'board')?.outline;
    if (edges?.length !== 1) return current().data;
    const xs = edges[0].outline.map((p) => p[0]),
      ys = edges[0].outline.map((p) => p[1]);
    const origin = [Math.min(...xs), Math.min(...ys)];
    return { origin, size: [Math.max(...xs) - origin[0], Math.max(...ys) - origin[1]] };
  }
  function fitBoard() {
    const { origin, size } = liveBounds(frame);
    // Center on the physical board. The antenna keepout extends far beyond it.
    send(
      'bench-fit',
      [origin[0] + size[0] / 2, origin[1] + size[1] / 2, size[0] * 0.56, size[1] * 0.6].map(
        (x) => x * 1e6,
      ),
    );
  }
  $('pcbFit').onclick = () => {
    try {
      fitBoard();
    } catch (e) {
      notify(e.message, true);
    }
  };
  window.addEventListener('message', async (e) => {
    if (!frame || e.source !== frame.contentWindow || e.origin !== location.origin) return;
    const { type, message: text } = e.data || {};
    switch (type) {
      case 'pcb-init':
        openKiCad(frame, current().data.source);
        break;
      case 'pcb-progress':
        $('pcbProgress').textContent = text;
        break;
      case 'pcb-error':
        failed(text);
        break;
      case 'pcb-ready':
        clearTimeout(timer);
        ready = true;
        enable();
        loading.hidden = true;
        // KiCad normalizes the input file on first save. A round trip with
        // no edits should leave the original project and running MCU alone.
        try {
          synced = { source: snapshot().source, data: current().data };
        } catch {
          synced = null;
        }
        if (!panel.hidden) {
          fitBoard();
          frame.contentWindow.focus();
        }
        break;
      case 'pcb-save':
        notify('Saved in this tab. Download a copy to keep your edits.');
        break;
      case 'pcb-rejected':
        clearTimeout(timer);
        request = null;
        enable();
        notify(text, true);
        break;
      case 'pcb-result':
        if (!request) return;
        clearTimeout(timer);
        try {
          if (request === 'download') download(text.source);
          else if (request === 'preview') {
            const preview = await run(text, true);
            message.hidden = true;
            show('mech', preview);
          }
        } catch (error) {
          notify('Cannot preview. ' + error.message, true);
        } finally {
          request = null;
          enable();
        }
    }
  });
  // When the PCB hasn't been opened there are no manual edits or undo
  // history to preserve. Read the project file and boot only the candidate.
  async function syncSource(signal) {
    if (staging || request || $('pcbTab').disabled)
      throw Error('Finish the current board operation first.');
    if (!frame) return () => (frame ? null : current().data.source);
    const target = frame,
      pcb = await editor.live(signal);
    await pcb.whenIdle(signal);
    return () => (target === frame ? pcb.snapshot(false).source : null);
  }
  function stagePCB() {
    if (frame) return;
    staging = true;
    loading.hidden = false;
    loading.classList.remove('failed');
    $('pcbProgress').textContent = 'Preparing PCB preview…';
    $('pcbRetry').hidden = true;
    show('pcb');
    return (reviewed) => {
      staging = false;
      if (!frame && !panel.hidden) {
        if (reviewed)
          start(); // Discarded a visible preview. Open the original.
        else show('sch');
      }
    };
  }
  function previewPCB(candidate) {
    if (request || preview) throw Error('Finish the current board operation first.');
    show('pcb');
    preview = candidate;
    loading.hidden = true;
    if (frame) frame.inert = true;
    enable();
    candidate.style.opacity = '1';
    $('pcbBanner').hidden = false;
    const {
      origin: [x, y],
      size: [w, h],
    } = liveBounds(candidate);
    candidate.contentWindow.postMessage(
      {
        type: 'bench-fit',
        message: [x + w * 0.64, y + h / 2, w * 0.72, h * 0.62].map((n) => n * 1e6),
      },
      location.origin,
    );
    return () => {
      if (preview !== candidate) return;
      preview = null;
      if (frame) frame.inert = false;
      enable();
      $('pcbBanner').hidden = true;
    };
  }
  function replacePCB(candidate) {
    if (request) throw Error('Finish the current board operation first.');
    reset();
    frame = candidate;
    frame.removeAttribute('style');
    frame.inert = false;
    frame.title = 'KiCad PCB Editor';
    ready = true;
    loading.hidden = true;
    enable();
    show('pcb');
    requestAnimationFrame(() => {
      const {
        origin: [x, y],
        size: [w, h],
      } = liveBounds(frame);
      send(
        'bench-fit',
        [x + w * 0.64, y + h / 2, w * 0.72, h * 0.62].map((n) => n * 1e6),
      );
    });
  }
  const editor = {
    sheet,
    snapshot,
    synchronize,
    showSimulator: () => show('sim'),
    matches(source, data) {
      // The initial editor serialization and original project are equivalent.
      return source === data.source || (source === synced?.source && data === synced?.data);
    },
    async live(signal) {
      if (staging || $('pcbTab').disabled || request)
        throw Error('Finish the current board operation first.');
      if (panel.hidden) show('pcb');
      const opening = frame;
      const deadline = performance.now() + 90000;
      while (!ready) {
        signal?.throwIfAborted();
        if (
          opening !== frame ||
          loading.classList.contains('failed') ||
          performance.now() > deadline
        )
          throw Error('Wait for KiCad to finish loading and try again.');
        await new Promise((resolve) => setTimeout(resolve, 60));
      }
      signal?.throwIfAborted();
      if (panel.hidden || request || !frame.contentWindow.benchPCB)
        throw Error('Return to the PCB editor and try again.');
      return frame.contentWindow.benchPCB;
    },
    release() {
      if (
        (ready || sheet.active()) &&
        !confirm(
          'Switch projects and close the current KiCad sessions? Download any schematic and board edits first.',
        )
      )
        return false;
      sheet.reset();
      reset();
      return true;
    },
  };
  return editor;
}

// Open an uploaded file in its own short-lived runtime. A failed or cancelled
// import must not overwrite the active editor's undo stack or unsaved edits.
export function layoutFromFile(source, { edit, signal } = {}) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const frame = document.createElement('iframe');
    frame.src = 'kicad/index.html';
    frame.inert = true;
    // WebKit suspends KiCad's frame loop in offscreen frames. The WASM
    // runtime can still open a board there, but queued edits never run.
    // Keep the disposable editor in view without painting or accepting input.
    frame.style.cssText =
      'position:fixed;inset:0;width:min(100vw,1200px);height:min(100vh,800px);opacity:0;border:0;pointer-events:none';
    const timer = setTimeout(() => finish(null, 'KiCad timed out reading this file.'), 45000);
    const cancel = () => finish(null, 'KiCad preview cancelled.');
    signal?.addEventListener('abort', cancel, { once: true });
    function finish(records, error) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      window.removeEventListener('message', receive);
      disposeFrame(frame);
      if (error) reject(Error(error));
      else resolve(records);
    }
    async function receive(e) {
      if (e.origin !== location.origin || e.source !== frame.contentWindow) return;
      const { type, message } = e.data || {};
      const send = (type, message) =>
        frame.contentWindow.postMessage({ type, message }, location.origin);
      if (type === 'pcb-init') openKiCad(frame, source);
      if (type === 'pcb-ready') {
        if (!edit) send('bench-geometry');
        else
          try {
            // Rehearse the same native transaction on a disposable copy.
            const editor = frame.contentWindow.benchPCB;
            const count = await editor.translate({
              ...edit,
              source: editor.snapshot(false).source,
            });
            finish(
              edit.resize || edit.layout?.additive ? structuredClone(editor.snapshot(true)) : count,
            );
          } catch (err) {
            const message =
              err.name === 'TimeoutError'
                ? 'KiCad preview timed out. The open board was not edited. Keep the tab visible and retry.'
                : err.message;
            finish(null, message);
          }
      }
      if (type === 'pcb-geometry') finish(message);
      if (type === 'pcb-error' || type === 'pcb-rejected') finish(null, message);
    }
    window.addEventListener('message', receive);
    document.body.append(frame);
  });
}

// Keep initial page load independent of the WASM editor. A cache entry is
// usable only for the exact .kicad_pcb bytes it was generated from.
export async function bundledLayout(source, name) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
  const hash = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('');
  try {
    const res = await fetch('model/' + name + '.layout.gz');
    if (res.ok) {
      const stream = res.body.pipeThrough(new DecompressionStream('gzip'));
      const cache = await new Response(stream).json();
      if (cache.hash === hash) return cache.records;
    }
  } catch (err) {
    console.warn('Rebuilding board geometry', err);
  }
  return layoutFromFile(source);
}

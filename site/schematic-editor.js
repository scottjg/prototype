import { disposeFrame, openKiCad } from './kicad-frame.js';
import { prepareSheet, readSheet, editSheet, verifySheet, syncBoard } from './schematic.mjs';
import { runSheet } from './cad-runner.mjs';
const $ = (id) => document.getElementById(id);
function loadFrame(source, sch, signal, { retry = false, progress } = {}) {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.title = sch ? 'KiCad schematic editor' : 'PCB update preview';
    frame.inert = true;
    frame.style.opacity = '0';
    frame.src = 'kicad/index.html' + (sch ? '?schematic' : '');
    // A PCB preview follows an open editor, so the engine is already warm.
    // Watch for a stalled stage, not a total wall-clock limit on the workflow.
    let timer,
      stage = 'Loading editor…';
    function arm() {
      clearTimeout(timer);
      if (document.hidden) return; // wx needs animation frames to make progress
      timer = setTimeout(
        () =>
          finish(new DOMException(frame.title + ' stalled during “' + stage + '”', 'TimeoutError')),
        sch ? 100000 : retry ? 45000 : 15000,
      );
    }
    const cancel = () => finish(signal.reason);
    function finish(error) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      document.removeEventListener('visibilitychange', arm);
      window.removeEventListener('message', receive);
      if (error) {
        disposeFrame(frame);
        reject(error);
      } else resolve(frame);
    }
    function receive(e) {
      if (e.origin !== location.origin || e.source !== frame.contentWindow) return;
      const { type, message } = e.data || {};
      if (type === 'pcb-init') openKiCad(frame, source);
      if (type === 'pcb-progress') {
        stage = message;
        arm();
        progress?.((retry ? 'Retrying PCB preview · ' : 'PCB preview · ') + stage);
      }
      if (type === 'pcb-ready') finish();
      if (type === 'pcb-error')
        finish(Object.assign(Error(message), { retryable: e.data.retryable === true }));
    }
    signal?.addEventListener('abort', cancel, { once: true });
    window.addEventListener('message', receive);
    document.addEventListener('visibilitychange', arm);
    arm();
    $(sch ? 'schFrame' : 'pcbFrame').append(frame);
    if (signal?.aborted) cancel();
  });
}
const api = (frame) => frame.contentWindow.benchSheet;
// The synchronization baseline can outlive the editor that created it.
// Its net arrays must belong to the host, or they retain the old window.
const capture = (frame, spec) => readSheet(structuredClone(api(frame).snapshot()), spec);
function download(source) {
  const link = document.createElement('a');
  link.download = 'Bench-01-edited.kicad_sch';
  link.href = URL.createObjectURL(new Blob([source], { type: 'text/plain' }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
export function createSchematic({ current, show, syncSource, stagePCB, replacePCB, previewPCB }) {
  let frame,
    opening,
    baseline,
    preview,
    sync,
    controller,
    revision = 0;
  const library = new Map();
  const status = (text) => {
    $('schStatus').hidden = !text;
    $('schStatus').textContent = text;
  };
  function buttons() {
    $('schFit').disabled = !frame;
    $('schExport').disabled = !frame || !!preview;
    $('schSync').disabled = $('schExport').disabled || !!sync;
    $('schBanner').hidden = !preview;
  }
  function fit(target = preview || frame, rect) {
    if (!target?.isConnected) return;
    const a3 = api(target).snapshot().source.includes('(paper "A3")');
    api(target).fit(rect || (a3 ? [210, 148.5, 216, 154] : [148.5, 105, 152, 109]));
  }
  function open() {
    if (frame || opening) return;
    if (current()?.standalone) {
      status('This PCB was opened without a schematic.');
      return;
    }
    const stamp = revision;
    controller = new AbortController();
    const { signal } = controller;
    buttons();
    status('Opening KiCad schematic…');
    opening = (async () => {
      const response = await fetch(
        'model/Bench-01' +
          (current().variant === 'shift'
            ? '-shift'
            : current().variant === 'encoder'
              ? '-encoder'
              : ['display', 'encoder-start'].includes(current().variant)
                ? '-display'
                : current().variant === 'B'
                  ? '-B'
                  : '') +
          '.kicad_sch',
        { signal },
      );
      if (!response.ok) throw Error('Missing project schematic.');
      const source = prepareSheet(await response.text());
      const loaded = await loadFrame(source, true, signal);
      try {
        await api(loaded).whenIdle(signal);
        baseline = capture(loaded);
        frame = loaded;
        frame.style.opacity = '1';
        frame.inert = false;
        status('');
        buttons();
      } catch (e) {
        disposeFrame(loaded);
        throw e;
      }
    })()
      .catch((e) => {
        if (revision === stamp) status(e.message + ' Reopen this tab to retry.');
      })
      .finally(() => {
        if (revision === stamp) opening = null;
      });
  }
  async function read(spec, signal) {
    if ($('schTab').disabled)
      throw Error(
        'Schematic unavailable. Use a bundled Claude CAD project and finish pending edits first.',
      );
    show('sch');
    open();
    await opening;
    if (!frame || preview) throw Error('Open the schematic and finish any preview first.');
    await api(frame).whenIdle(signal);
    status('');
    return capture(frame, spec);
  }
  async function propose(sheet, script, spec, signal) {
    if ($('schTab').disabled || !sheet || !frame || preview)
      throw Error('Call get_schematic first.');
    show('sch');
    const original = frame;
    function fresh() {
      if (frame !== original || api(frame).snapshot().source !== sheet.source)
        throw Error('Schematic changed. Read it again.');
    }
    // Reopening a sheet can briefly start a KiCad view tool after the read.
    // Wait for it to settle without interrupting manual edits.
    const native = api(original);
    await native.whenIdle(signal);
    fresh();
    const { ops } = await runSheet({ board: sheet.report, script }, signal);
    await native.whenIdle(signal);
    fresh();
    const plan = editSheet(sheet, ops, spec);
    const candidate = await loadFrame(plan.updated, true, signal);
    try {
      await api(candidate).whenIdle(signal);
      const after = capture(candidate);
      verifySheet(plan, after);
      fresh();
      fit(candidate, plan.focus);
      preview = candidate;
      preview.style.opacity = '1';
      frame.inert = true;
      buttons();
      return {
        ...plan,
        finish(apply) {
          if (preview !== candidate) throw Error('Schematic preview expired.');
          try {
            if (apply) {
              fresh();
              if (api(candidate).snapshot().source !== after.source)
                throw Error('Schematic preview changed. Retry the edit.');
              disposeFrame(frame);
              frame = candidate;
              for (const [uid, p] of library) if (plan.removed.includes(p.ref)) library.delete(uid);
              for (const p of plan.added) library.set(p.uid, p);
            }
          } finally {
            if (frame !== candidate) disposeFrame(candidate);
            preview = null;
            frame.inert = false;
            buttons();
          }
        },
      };
    } catch (e) {
      disposeFrame(candidate);
      throw e;
    }
  }
  $('schFit').onclick = () => {
    try {
      fit();
      status('');
    } catch (e) {
      status(e.message);
    }
  };
  $('schExport').onclick = () => {
    try {
      download(api(frame).snapshot().source);
      status('');
    } catch (e) {
      status(e.message);
    }
  };
  // Both the toolbar and Claude stage a complete update in a separate
  // KiCad instance. Only accepting the verified copy advances the baseline.
  async function prepareSync(signal, progress) {
    if (sync) throw Error('Finish the current PCB update first.');
    const stamp = revision;
    const sheet = await read(null, signal),
      original = frame;
    const readPCB = await syncSource(signal);
    const old = readPCB();
    if (!old) throw Error('The PCB session changed. Start a new update.');
    const plan = syncBoard(old, baseline, sheet, library);
    let candidate, hide, verified, endStage;
    function check() {
      signal.throwIfAborted();
      if (
        stamp !== revision ||
        frame !== original ||
        preview ||
        api(frame).snapshot().source !== sheet.source ||
        readPCB() !== old
      )
        throw Error('The design changed. Start a new update.');
    }
    function close() {
      signal.removeEventListener('abort', close);
      hide?.();
      disposeFrame(candidate);
      candidate = null;
      if (sync === close) {
        sync = null;
        endStage?.(!!hide && stamp === revision);
        buttons();
      }
    }
    check();
    if (sync) throw Error('Finish the current PCB update first.');
    sync = close;
    buttons();
    signal.addEventListener('abort', close, { once: true });
    try {
      endStage = stagePCB();
      try {
        candidate = await loadFrame(plan.updated, false, signal, { progress });
      } catch (error) {
        if (error.name !== 'TimeoutError' && !error.retryable) throw error;
        // Retry only the disposable copy, before any edit or approval.
        // An early worker failure can arrive while wx is still handling
        // the tab switch. Let that settle before checking the live sheet.
        signal.throwIfAborted();
        await api(original).whenIdle(signal);
        check();
        progress?.('Restarting the stalled PCB preview…');
        candidate = await loadFrame(plan.updated, false, signal, { progress, retry: true });
      }
      check();
      const pcb = candidate.contentWindow.benchPCB;
      await pcb.whenIdle(signal);
      if (plan.removed) {
        await pcb.refill();
        // Repainting after refill briefly activates KiCad's viewport tool.
        // Placement reads the preview synchronously and requires an idle editor.
        await pcb.whenIdle(signal);
      }
      function verify() {
        check();
        const result = pcb.snapshot(false);
        plan.checkResult(result.source);
        verified = result.source;
        return result.unrouted;
      }
      return {
        changes: plan.changes,
        added: plan.added,
        editor: pcb,
        unrouted: verify(),
        showPreview() {
          const count = verify();
          hide = previewPCB(candidate);
          return count;
        },
        finish(apply) {
          try {
            if (!apply) return;
            check();
            if (!candidate || pcb.snapshot(false).source !== verified)
              throw Error('PCB preview changed. Retry the update.');
            hide?.();
            hide = null;
            replacePCB(candidate);
            candidate = null;
            baseline = sheet;
          } finally {
            close();
          }
        },
      };
    } catch (e) {
      close();
      throw e;
    }
  }
  const dialog = $('syncDialog');
  let pending;
  $('syncCancel').onclick = () => dialog.close();
  dialog.onclose = () => {
    pending?.abort();
    pending = null;
    $('syncApply').onclick = null;
  };
  $('schSync').onclick = async () => {
    const apply = $('syncApply'),
      details = $('syncDetails');
    pending = new AbortController();
    const { signal } = pending;
    apply.disabled = true;
    details.textContent = 'Checking the live schematic and PCB…';
    dialog.showModal();
    try {
      const plan = await prepareSync(signal);
      const note = plan.added.length
        ? 'New footprints will be staged beside the board. After updating, ask Claude to place and route the synced parts. '
        : '';
      details.textContent =
        plan.changes.join('\n') +
        '\n\n' +
        note +
        plan.unrouted +
        ' unrouted. Updating reloads the board and clears its KiCad undo history. Download a copy first if needed.';
      apply.disabled = false;
      apply.onclick = () => {
        try {
          plan.finish(true);
          dialog.close();
        } catch (e) {
          details.textContent = e.message;
          apply.disabled = true;
        }
      };
    } catch (e) {
      if (!signal.aborted) details.textContent = e.message;
    }
  };
  return {
    open,
    read,
    propose,
    prepareSync,
    active: () => !!frame || !!opening,
    reset() {
      revision++;
      sync?.();
      controller?.abort();
      pending?.abort();
      library.clear();
      disposeFrame(frame);
      disposeFrame(preview);
      frame = preview = opening = baseline = null;
      buttons();
    },
  };
}

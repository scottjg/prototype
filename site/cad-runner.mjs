// A separate worker per build gives both the script and the native geometry
// kernel a hard wall-clock limit. The UI never evaluates guest source.
export const runCAD = (payload, signal) =>
  runWorker(new URL('./cad-worker.mjs', import.meta.url), payload, signal, 'CAD');
export const runPCB = (payload, signal) =>
  runWorker(new URL('./pcb-worker.mjs', import.meta.url), payload, signal, 'PCB');

function runWorker(url, payload, signal, kind, waitForReady = false) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    let worker,
      timer,
      settled = false,
      starting = waitForReady;
    function finish(error, result) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker?.terminate();
      signal?.removeEventListener('abort', cancel);
      if (error && starting) error.startupFailed = true;
      if (error) reject(error);
      else resolve(result);
    }
    const cancel = () => finish(new DOMException('Build cancelled.', 'AbortError'));
    function send() {
      starting = false;
      clearTimeout(timer);
      timer = setTimeout(
        () =>
          finish(Error(kind + ' build timed out after 6 seconds. Reduce the geometry complexity.')),
        6000,
      );
      try {
        worker.postMessage(payload);
      } catch (error) {
        finish(error);
      }
    }
    try {
      worker = new Worker(url, { type: 'module', name: kind });
    } catch (err) {
      finish(Error(err.message));
      return;
    }
    if (starting)
      timer = setTimeout(() => finish(Error(kind + ' sandbox startup timed out.')), 6000);
    signal?.addEventListener('abort', cancel, { once: true });
    worker.onerror = (event) => {
      event.preventDefault();
      finish(
        Error(
          event.message ||
            (starting
              ? 'Could not load the ' + kind + ' worker.'
              : kind + ' worker stopped during execution.'),
        ),
      );
    };
    worker.onmessageerror = () => finish(Error('Unable to read ' + kind + ' output.'));
    worker.onmessage = ({ data }) => {
      if (settled) return;
      if (data.error) return finish(Error(data.error));
      if (starting) {
        if (data.ready !== true) return finish(Error('Missing worker startup acknowledgement.'));
        send();
      } else finish(null, data);
    };
    if (!starting) send();
  });
}
export const runComponent = (payload, signal) =>
  runWorker(new URL('./component-worker.mjs', import.meta.url), payload, signal, 'Component');
export const runFootprint = (payload, signal) =>
  runWorker(new URL('./footprint-worker.mjs', import.meta.url), payload, signal, 'Footprint');
async function runReadyWorker(kind, url, payload, signal, firstURL = url) {
  const start = (src) => runWorker(src, payload, signal, kind, true);
  try {
    return await start(firstURL);
  } catch (first) {
    // Never replay guest execution, validation errors, cancellation or edits.
    if (signal?.aborted || !first.startupFailed) throw first;
    url.searchParams.set('retry', crypto.randomUUID());
    try {
      return await start(url);
    } catch (second) {
      if (signal?.aborted || !second.startupFailed) throw second;
      throw Error(
        'The ' +
          kind.toLowerCase() +
          ' sandbox could not initialize after two attempts. ' +
          second.message,
      );
    }
  }
}
export const runSheet = (payload, signal) =>
  runReadyWorker('Schematic', new URL('./schematic-worker.mjs', import.meta.url), payload, signal);

// Static builds preload the standalone router with this module. The local
// development server uses source modules, and both can retry via the file URL.
const layoutSource = null;
export async function runLayout(payload, signal) {
  const url = new URL('./pcb-layout-worker.mjs', import.meta.url);
  let local;
  try {
    if (layoutSource)
      local = URL.createObjectURL(new Blob([layoutSource], { type: 'text/javascript' }));
    return await runReadyWorker('Layout', url, payload, signal, local);
  } finally {
    if (local) URL.revokeObjectURL(local);
  }
}

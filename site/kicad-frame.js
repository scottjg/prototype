// The schematic, PCB and temporary previews use the same PCBJam binary.
// Keep immutable resources in the host tab, never a reference to a child
// window. Each frame still has its own memory, filesystem and undo stack.
let engine;
async function loadEngine() {
  const get = async (name) => {
    const response = await fetch(new URL('./kicad/' + name, import.meta.url), {
      signal: AbortSignal.timeout(90000),
    });
    if (!response.ok) throw Error('Could not load ' + name + ' (HTTP ' + response.status + ').');
    return response;
  };
  const bytes = async (name) => new Uint8Array(await (await get(name)).arrayBuffer());
  const [module, script, icons] = await Promise.all([
    get('kicad_editor.wasm').then(async (response) =>
      response.headers.get('content-type') === 'application/wasm'
        ? WebAssembly.compileStreaming(response)
        : WebAssembly.compile(await response.arrayBuffer()),
    ),
    get('kicad_editor.js').then(async (response) => {
      // The pinned Emscripten build has no Module option for the initial
      // pool. Cap eager startup in the tab copy, leaving on-demand growth
      // and the checksummed vendor files intact.
      const source = await response.text();
      const pool = 'var pthreadPoolSize = navigator.hardwareConcurrency * 2 + 8;';
      if (!source.includes(pool)) throw Error('Unexpected KiCad worker pool configuration.');
      return new Blob([source.replace(pool, 'var pthreadPoolSize = 4;')], {
        type: 'text/javascript',
      });
    }),
    bytes('images.tar.gz'),
  ]);
  // Emscripten also loads its script in each pthread. A tab-owned blob
  // avoids dozens of authenticated requests per instance on the demo site.
  return { module, scriptURL: URL.createObjectURL(script), icons };
}
function getEngine() {
  return (engine ??= loadEngine().catch((error) => {
    engine = null;
    throw error;
  }));
}
export function openKiCad(frame, source) {
  frame.contentWindow.benchOpen(source, getEngine);
}

// Only for discarded or replaced editors. Switching tabs keeps both live.
export function disposeFrame(frame) {
  if (!frame?.isConnected || frame.dataset.disposing) return;
  const dispose = frame.contentWindow?.disposeKiCad;
  if (!dispose) {
    frame.remove();
    return;
  }
  frame.dataset.disposing = 'true';
  frame.inert = true;
  frame.style.opacity = '0';
  // JSPI needs the iframe's microtask queue to finish unwinding. Detach
  // on the next task even if the engine failed during load or cancellation.
  setTimeout(() => frame.remove(), 0);
  dispose();
}

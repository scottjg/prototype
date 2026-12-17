import { gpioSource } from './gpio.mjs';
import { link, imageFor } from './compile.mjs';
async function get(name) {
  const response = await fetch(name);
  if (!response.ok) throw Error('Cannot load ' + name);
  return response;
}
let tools;
self.onmessage = async ({ data: { source, pullups } }) => {
  try {
    if (!tools) {
      postMessage({ stage: 'Loading compiler…' });
      tools = await Promise.all([
        get('clang.wasm.gz').then(async (r) => {
          // Some static hosts automatically decode .gz assets.
          const data = await r.arrayBuffer();
          if (new Uint8Array(data)[0] === 0) return WebAssembly.compile(data);
          const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'));
          return WebAssembly.compileStreaming(
            new Response(stream, { headers: { 'Content-Type': 'application/wasm' } }),
          );
        }),
        get('sdk.json').then((r) => r.json()),
        get('runtime.bin').then((r) => r.arrayBuffer()),
      ]);
    }
    const [compiler, sdk, runtime] = tools;
    postMessage({ stage: 'Compiling main.c…' });
    const warnings = [];
    const elf = link(compiler, sdk, gpioSource(source, pullups), warnings);
    const image = await imageFor(elf, sdk, runtime);
    postMessage({ image, warnings: warnings.join('\n') }, [image]);
  } catch (error) {
    postMessage({ error: error.message || String(error) });
  }
};

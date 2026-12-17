// Run with NODE_PATH pointing to the pinned development dependencies in README.
const fs = require('node:fs'),
  path = require('node:path');
const out = path.resolve(__dirname, '../site/vendor');
const variant = '@jitl/quickjs-singlefile-browser-release-sync';
const dir = path.dirname(require.resolve(variant));
require('esbuild').buildSync({
  stdin: {
    contents: `import variant from "${variant}";
    import {newQuickJSWASMModuleFromVariant} from "quickjs-emscripten-core";
    export const quickJS=()=>newQuickJSWASMModuleFromVariant(variant);`,
    resolveDir: dir,
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  outfile: path.join(out, 'quickjs.js'),
});
fs.copyFileSync(path.resolve(dir, '../LICENSE'), path.join(out, 'QUICKJS-LICENSE.txt'));
// Manifold 3.3.2 declares 16 MiB initial, 4 GiB maximum. For guest CAD
// reduce only the declared max to 2048 x 64 KiB pages (128 MiB). Keep
// the LEB128 field width fixed. Fail on changes to the vendor layout.
const wasm = fs.readFileSync(path.join(out, 'manifold.wasm'));
const header = Buffer.from([5, 7, 1, 1, 128, 2, 128, 128, 4]);
const start = wasm.indexOf(header);
if (start < 0 || wasm.lastIndexOf(header) !== start) throw Error('Check Manifold memory section');
wasm.set([128, 144, 0], start + 6);
new WebAssembly.Module(wasm);
fs.writeFileSync(path.join(out, 'manifold-cad.wasm'), wasm);

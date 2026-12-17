// Optional initial image for instant boot. Interactive builds run in the page.
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { link, imageFor } from '../site/compiler/compile.mjs';
const read = (path) => fs.readFileSync(new URL('../site/' + path, import.meta.url));
const module = await WebAssembly.compile(gunzipSync(read('compiler/clang.wasm.gz')));
const sdk = JSON.parse(read('compiler/sdk.json'));
const source = read('main.c').toString();
const binary = await imageFor(
  link(module, sdk, source),
  sdk,
  new Uint8Array(read('compiler/runtime.bin')).buffer,
);
fs.writeFileSync(new URL('../site/button_led.bin', import.meta.url), new Uint8Array(binary));

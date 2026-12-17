export function evaluate(Q, guest, script, context) {
  const vm = Q.newContext();
  const end = performance.now() + 800;
  vm.runtime.setMemoryLimit(16 * 1024 * 1024);
  vm.runtime.setMaxStackSize(384 * 1024);
  vm.runtime.setInterruptHandler(() => performance.now() > end);
  const code =
    '"use strict";const {board,params}=' +
    JSON.stringify(context) +
    ';(' +
    guest.toString().replace('/* SCRIPT */', () => script) +
    ')()';
  const result = vm.evalCode(code, 'design.js', { type: 'global' });
  // This worker and its WASM instances are destroyed after one build.
  if (result.error) {
    if (performance.now() > end) throw Error('JavaScript timed out. Check your loops.');
    throw Error(vm.getString(result.error).slice(0, 350) || 'Script failed. Check memory use.');
  }
  if (vm.typeof(result.value) !== 'string') throw Error('Invalid script result.');
  const encoded = vm.getString(result.value);
  if (encoded.length > 256000) throw Error('Program produced too much data.');
  return JSON.parse(encoded);
}

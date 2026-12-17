import { quickJS } from '../site/vendor/quickjs.js';
import { createCircuit } from '../site/peripheral.mjs';
import { sampleDevices } from '../site/component.mjs';
const Q = await quickJS();
export function sampleGPIO(devices, bits) {
  const edges = Array.from({ length: 49 }, (_, i) => [i, i, Number((bits >> BigInt(i)) & 1n)]);
  return sampleDevices(devices, createCircuit(Q, devices)({ edges }));
}

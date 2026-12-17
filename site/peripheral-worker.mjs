import { quickJS } from './vendor/quickjs.js';
import { createCircuit } from './peripheral.mjs';

let tick;
const ready = quickJS();
self.onmessage = async ({ data }) => {
  try {
    const Q = await ready;
    if (data.devices) tick = createCircuit(Q, data.devices);
    const result = tick(data);
    self.postMessage(result.idle ? null : result);
  } catch (e) {
    self.postMessage({ error: String(e.message || e).slice(0, 320) });
  }
};

import { quickJS } from './vendor/quickjs.js';
import { evaluate } from './quickjs-eval.mjs';

// This function is serialized into a guest VM. Its return value is data only.
// The host validates every requested operation against a separate snapshot.
function guest() {
  const ops = [];
  const component = (ref) => {
    const matches = board.footprints.filter((f) => f.ref === ref);
    if (matches.length !== 1) throw Error('Expected one component ' + ref);
    return matches[0];
  };
  function pad(ref, number) {
    const p = component(ref).pads.find((p) => p.number === String(number));
    if (!p) throw Error('No such pad: ' + ref + '.' + number);
    return p.pos.slice();
  }
  function moveBy(ref, dx, dy) {
    const fp = component(ref);
    const shift = ([x, y]) => [x + dx, y + dy];
    fp.pos = shift(fp.pos);
    for (const p of fp.pads) p.pos = shift(p.pos);
    ops.push(['moveBy', ref, dx, dy]);
  }
  function reroute(net, points) {
    ops.push(['reroute', net, points]);
  }
  function trace(net, layer, points, width = 0.2) {
    ops.push(['trace', net, layer, points, width]);
  }
  function via(net, pos, diameter = 0.6) {
    ops.push(['via', net, pos, diameter]);
    return pos.slice();
  }
  function link(net, p, q) {
    ops.push(['link', net, p, q]);
  }
  function toPlane(net, p) {
    ops.push(['plane', net, p]);
  }
  design();
  return JSON.stringify(ops);
  function design() {
    /* SCRIPT */
  }
}

self.onmessage = async ({ data: { board, script, context } }) => {
  try {
    const ops = evaluate(await quickJS(), guest, script, { board });
    if (ops.some((op) => ['trace', 'via', 'link', 'plane'].includes(op?.[0]))) {
      const { planCopper } = await import('./pcb-copper.mjs');
      self.postMessage({ layout: planCopper(context, ops) });
    } else self.postMessage({ ops });
  } catch (err) {
    self.postMessage({ error: String(err.message || err).slice(0, 450) });
  }
};

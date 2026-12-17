function guest() {
  const ops = [];
  const addPart = (ref, names) => ops.push(['part', ref, names]);
  const removePart = (ref) => ops.push(['remove', ref]);
  const led = (ref, variant) => ops.push(['led', ref, variant]);
  const button = (ref, variant) => ops.push(['button', ref, variant]);
  const resistor = (ref, value) => ops.push(['resistor', ref, value]);
  const connect = (net, ...ports) => ops.push(['connect', net, ports]);
  const setValue = (ref, value) => ops.push(['value', ref, value]);
  design();
  return JSON.stringify(ops);
  function design() {
    /* SCRIPT */
  }
}
const message = (err) => String(err?.message || err).slice(0, 450);

// Initialize before accepting a design. A retry must also fetch fresh
// dependency URLs, since the failing module may be a dependency.
async function start() {
  const suffix = self.location.search;
  const [{ quickJS }, { evaluate }] = await Promise.all([
    import('./vendor/quickjs.js' + suffix),
    import('./quickjs-eval.mjs' + suffix),
  ]);
  const engine = await quickJS();
  self.onmessage = ({ data: { board, script } }) => {
    try {
      if (typeof script !== 'string' || !script.trim() || script.length > 16000)
        throw Error('Provide a schematic script up to 16000 characters.');
      const ops = evaluate(engine, guest, script, { board });
      self.postMessage({ ops });
    } catch (err) {
      self.postMessage({ error: message(err) });
    }
  };
  self.postMessage({ ready: true });
}
start().catch((err) =>
  self.postMessage({ error: 'QuickJS initialization failed: ' + message(err) }),
);

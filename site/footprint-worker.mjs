import { footprintSpec, serializeFootprint } from './footprint.mjs';
self.onmessage = ({ data }) => {
  try {
    const spec = footprintSpec(data);
    self.postMessage({ spec, library: serializeFootprint(spec) });
  } catch (err) {
    self.postMessage({ error: err.message });
  }
};

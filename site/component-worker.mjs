import { quickJS } from './vendor/quickjs.js';
import { createProgram } from './peripheral.mjs';
import { evaluate } from './quickjs-eval.mjs';
import { encodeModel, validateModel } from './component.mjs';

// These functions run only inside the disposable QuickJS worker.
function geometry() {
  const { pads, body } = board,
    shapes = [];
  function box(name, pos, size, base, lit = null, radius = 0) {
    shapes.push({ name, pos, size, base, lit, radius });
  }
  function extrude(name, polygon, z, height, base, lit = null) {
    shapes.push({
      name,
      polygon,
      pos: [0, 0, z + height / 2],
      size: [1, 1, height],
      base,
      lit,
      radius: 0,
    });
  }
  function disc(name, x, y, r, z, height, base, lit = null) {
    if (!(r > 0)) throw Error('Invalid disc radius.');
    extrude(
      name,
      Array.from({ length: 24 }, (_, i) => [
        x + r * Math.cos((i * Math.PI) / 12),
        y + r * Math.sin((i * Math.PI) / 12),
      ]),
      z,
      height,
      base,
      lit,
    );
  }
  design();
  return JSON.stringify(shapes);
  function design() {
    /* SCRIPT */
  }
}
self.onmessage = async ({ data: { spec, script, program } }) => {
  try {
    if (typeof script !== 'string' || !script.trim() || script.length > 14000)
      throw Error('Provide a script up to 14,000 characters.');
    const vm = await quickJS();
    let model;
    if (program) {
      if (!spec.model) throw Error('Create a component model first.');
      model = { shapes: spec.model.shapes, program: { ...program, script } };
      const emitters = validateModel(model, spec);
      createProgram(
        vm,
        model.program,
        {},
        model.shapes.map((s) => s.name),
        emitters,
      );
    } else {
      const { pads, body } = spec;
      model = { shapes: evaluate(vm, geometry, script, { board: { pads, body } }) };
    }
    const lights = validateModel(model, spec);
    encodeModel({ ...spec, model });
    self.postMessage({ model, lights });
  } catch (err) {
    self.postMessage({ error: String(err.message || err).slice(0, 450) });
  }
};

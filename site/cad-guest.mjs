// Serialized into QuickJS as source text. No host function handles or object
// references cross the WASM boundary. The output is always treated as untrusted.
export function guestProgram() {
  const ops = [];
  const emit = (kind, ...args) => {
    if (ops.length >= 800) throw Error('CAD operation budget exceeded (800).');
    ops.push([kind, ...args]);
    return new Solid(ops.length - 1);
  };
  const id = (s) => {
    if (!(s instanceof Solid)) throw Error('Expected a solid for each named part.');
    return s.id;
  };
  class Solid {
    constructor(i) {
      this.id = i;
    }
    translate(x = 0, y = 0, z = 0) {
      return emit('translate', this.id, x, y, z);
    }
    rotate(x, y, z) {
      return arguments.length === 1
        ? emit('rotate', this.id, 0, 0, x)
        : emit('rotate', this.id, x, y, z);
    }
    scale(x, y = x, z = x) {
      return emit('scale', this.id, x, y, z);
    }
    mirror(x, y, z) {
      return emit('mirror', this.id, x, y, z);
    }
    union(...others) {
      return union(this, ...others);
    }
    hull(...others) {
      return hull(this, ...others);
    }
    subtract(...others) {
      return emit('subtract', this.id, ...others.map(id));
    }
    intersect(...others) {
      return emit('intersect', this.id, ...others.map(id));
    }
  }
  const box = (w, d, h) => emit('box', w, d, h);
  const cylinder = (r, h, n = 40, r2 = r) => emit('cylinder', r, h, n, r2);
  const sphere = (r, n = 32) => emit('sphere', r, n);
  const roundedBox = (w, d, h, r) => emit('roundedBox', w, d, h, r);
  const slot = (w, d, h) => emit('slot', w, d, h);
  const extrude = (points, h, twist = 0, steps = 1, scale = 1) =>
    emit('extrude', points, h, twist, steps, scale);
  const revolve = (points, n = 48, degrees = 360) => emit('revolve', points, n, degrees);
  const hullPoints = (points) => emit('hullPoints', points);
  const union = (...solids) => emit('union', ...solids.map(id));
  const hull = (...solids) => emit('hull', ...solids.map(id));
  const result = design();
  if (!result || typeof result !== 'object' || result instanceof Solid || Array.isArray(result))
    throw Error('Return named parts, for example {tray, lid}.');
  return JSON.stringify([ops, Object.entries(result).map(([k, s]) => [k, id(s)])]);

  function design() {
    /* SCRIPT */
  }
}

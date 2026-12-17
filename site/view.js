import { buildSubstrate, disposeSubstrate } from './substrate.js';
import { boardGeometry } from './enclosure.mjs';
import { loadAssembly } from './assembly.js';
import { controlsOf, jumperOf } from './controls.mjs';
const el = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
function targets(project, scale, controls, data) {
  function place(id, point, height, width, depth) {
    const [x, y] = project(...point, height);
    const node = typeof id === 'string' ? el(id) : id;
    if (!node) return;
    const style = node.style;
    style.left = x + 'px';
    style.top = y + 'px';
    style.width = width + 'px';
    if (depth) style.height = depth + 'px';
  }
  const targetsByRef = new Map(
    Array.from(el('device').querySelectorAll('[data-control]'), (n) => [n.dataset.control, n]),
  );
  for (const { ref, kind, center } of Object.values(controls)) {
    const body = data?.placements[ref].body;
    if (kind === 'button')
      place(
        targetsByRef.get(ref),
        center,
        body ? body.height + 1.6 : 5.8,
        Math.max(36, scale * (body?.w ?? 6.7)),
      );
    if (kind === 'led')
      place(
        targetsByRef.get(ref),
        center,
        body ? body.height + 1.6 : 10.8,
        scale * (body?.w ?? 4.8),
      );
  }
  if (data)
    for (const [ref, device] of Object.entries(data.devices)) {
      if (!device.program?.events?.length || !el('part-' + ref)) continue;
      const { x, z, body } = data.placements[ref];
      place(
        'part-' + ref,
        [x, z],
        (body?.height ?? 10) + 1.6,
        Math.max(32, scale * Math.min(9, body?.w ?? 6)),
      );
    }
  const header = jumperOf(controls);
  if (!header) return;
  const [start, , end] = header.pins.map((pin) => project(...pin.center, 9));
  el('jp1').style.transform =
    'translate(-50%,-50%) rotate(' + Math.atan2(end[1] - start[1], end[0] - start[0]) + 'rad)';
  place('jp1', header.center, 9, Math.max(57, scale * 10.4), Math.max(33, scale * 4.9));
}

export function mountBoard(data) {
  const device = el('device'),
    state = { pressed: new Set(), side: 'right' };
  let refresh = () => {},
    renderOnly = false,
    inspect;
  async function fallback(controls) {
    if (renderOnly) return;
    renderOnly = true;
    document.querySelector('.viewTools').hidden = true;
    const img = new Image();
    img.alt = 'Bench 01 · top view rendered by KiCad';
    img.src = 'model/top.png';
    await img.decode();
    device.prepend(img);
    // Calibrate the orthographic KiCad render using the opaque board silhouette.
    const tmp = document.createElement('canvas');
    const w = (tmp.width = img.naturalWidth),
      h = (tmp.height = img.naturalHeight);
    const ctx = tmp.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    const solid = (x, y) => data[4 * (x + w * y) + 3] > 150;
    let l = 0,
      r = w - 1,
      t = 0;
    while (l < w && !solid(l, h >> 1)) l++;
    while (r > 0 && !solid(r, h >> 1)) r--;
    while (t < h && !solid(w >> 1, t)) t++;
    const layout = () => {
      const k = Math.min(device.clientWidth / w, device.clientHeight / h),
        scale = (k * (r - l + 1)) / 72;
      targets(
        (x, z) => [
          (device.clientWidth - w * k) / 2 + l * k + x * scale,
          (device.clientHeight - h * k) / 2 + t * k + z * scale,
        ],
        scale,
        controls,
      );
    };
    refresh = layout;
    layout();
    new ResizeObserver(layout).observe(device);
    device.dataset.view = 'render';
    return async (variant) => {
      const next = new Image();
      next.src = variant === 'B' ? 'model/top-B.png' : 'model/top.png';
      await next.decode();
      return () => {
        img.src = next.src;
      };
    };
  }
  async function setup() {
    try {
      const three = await import('./vendor/three.js');
      const canvas = el('pcb');
      const context = canvas.getContext('webgl2', { alpha: true, antialias: true });
      if (!context) throw new Error('No WebGL 2 context');
      const renderer = new three.WebGLRenderer({ canvas, context, alpha: true, antialias: true });
      const createModel = await loadAssembly(three);
      const viewer = assemble(three, renderer, createModel(), data, state);
      // Share the loaded meshes, never the simulator's live transforms.
      // Measuring an unsaved KiCad draft must not apply it to the simulator.
      let copy, shunt;
      inspect = (revision) => {
        copy ??= createModel();
        shunt ??= makeShunt(three);
        const geometry = measureAssembly(three, copy, shunt, revision, state.side);
        return {
          data: revision,
          geometry,
          centers: geometry.anchors,
          boxes: geometry.boxes,
          side: geometry.shuntPosition,
        };
      };
      refresh = viewer.invalidate;
      refresh();
      device.dataset.view = '3d';
      document.querySelector('.viewTools').hidden = false;
      return viewer.prepare;
    } catch (error) {
      console.warn('Using KiCad top render', error);
      return fallback(data.controls);
    }
  }
  const setupTask = setup().catch((err) => {
    console.error(err);
    el('loadingBoard').textContent = 'Could not load board. Reload to retry.';
  });
  return {
    async inspect(revision) {
      await setupTask;
      if (!inspect)
        throw Error(
          '3D component measurements unavailable. Use get_pcb_placement for footprint bounds.',
        );
      return inspect(revision);
    },
    async prepare(variant, revision = data) {
      const load = await setupTask;
      if (!load) throw Error('The assembly could not be loaded.');
      return load(variant, revision);
    },
    press(down, ref) {
      if (down) state.pressed.add(ref);
      else state.pressed.delete(ref);
      refresh();
    },
    outputs(values) {
      state.outputs = values;
      refresh();
    },
    jumper(side) {
      state.side = side;
      refresh();
    },
  };
}

// Use a bounded pool of lights. Every lens still has its own emissive material.
export function indicatorLights(T, scene) {
  const lights = [];
  return (data, outputs, enabled = true) => {
    let count = 0;
    if (enabled)
      for (const [ref, { center }] of controlsOf(data.controls, 'led')) {
        if (!outputs?.[ref]?.lit.length) continue;
        if (!lights[count]) {
          const light = new T.PointLight(0xffa213, 0, 18, 2);
          scene.add(light);
          lights.push(light);
        }
        const light = lights[count++];
        const body = data.placements[ref].body;
        light.position.set(center[0], data.thickness + (body?.height ?? 6.4), center[1]);
        light.intensity = 120;
        if (count === 4) break;
      }
    for (; count < lights.length; count++) lights[count].intensity = 0;
  };
}

function assemble(T, renderer, model, data, state) {
  const scene = new T.Scene(),
    canvas = renderer.domElement,
    device = el('device');
  const camera = new T.OrthographicCamera(-40, 40, 28, -28, 1, 350);
  let header = jumperOf(data.controls);
  const point = (xz, y) => new T.Vector3(xz[0], y, xz[1]);
  const illuminate = indicatorLights(T, scene);
  let substrate = buildSubstrate(T, data);
  positionParts(T, model, data);
  scene.add(model, substrate);
  async function prepare(variant, revision) {
    const next = buildSubstrate(T, revision);
    return () => {
      scene.remove(substrate);
      disposeSubstrate(substrate);
      substrate = next;
      scene.add(substrate);
      data = revision;
      header = jumperOf(data.controls);
      state.pressed.clear();
      lightBoard();
      positionParts(T, model, data);

      transition = null;
      lastSide = state.side;
      setBack(false);
      setZoom(false);
    };
  }
  const sun = new T.DirectionalLight(0xfff7e8, 2.1);
  function lightBoard() {
    const [w, h] = data.size,
      r = Math.max(47, Math.hypot(w, h) / 2 + 5);
    sun.position.set(w / 2 - 31, 85, h / 2 - 38);
    sun.target.position.set(w / 2, 0, h / 2 - 3);
    Object.assign(sun.shadow.camera, {
      left: -r,
      right: r,
      top: r,
      bottom: -r,
      near: 0.1,
      far: 170 + r,
    });
    sun.shadow.camera.updateProjectionMatrix();
  }
  sun.castShadow = true;
  lightBoard();
  sun.shadow.mapSize.set(1536, 1536);
  sun.shadow.bias = -0.00025;
  sun.shadow.normalBias = 0.035;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  const rim = new T.DirectionalLight(0xdbe7ff, 0.95);
  rim.position.set(75, 45, 35);
  scene.add(sun, sun.target, rim, new T.HemisphereLight(0xffffff, 0xd7e0ef, 1.65));
  const rear = new T.DirectionalLight(0xfff7e8, 2.45);
  rear.position.set(-10, -90, -24);
  scene.add(rear);
  // Removable 2.54 mm bridge. The header itself is in the KiCad assembly.
  const shunt = makeShunt(T);
  scene.add(shunt);
  const bridge = (side) =>
    point(header.pins[side === 'left' ? 0 : 2].center, data.thickness + 5.85).lerp(
      point(header.center, data.thickness + 5.85),
      0.5,
    );
  if (header) shunt.position.copy(bridge(state.side));
  let back = false,
    tilt = 0.235,
    turn = -0.055,
    zoom = false,
    drag,
    frame,
    transition,
    lastSide = state.side;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const invalidate = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };
  let w = 0,
    h = 0;
  function draw(now) {
    frame = 0;
    if (!device.clientWidth || !device.clientHeight) return;
    if (w !== device.clientWidth || h !== device.clientHeight) {
      w = device.clientWidth;
      h = device.clientHeight;
      renderer.setPixelRatio(Math.min(2.5, Math.max(1.6, window.devicePixelRatio)));
      renderer.setSize(w, h, false);
    }
    // Allow room for the corners as the board tilts.
    const [width, height] = data.size;
    const extra = Math.abs(Math.sin(turn) * Math.sin(tilt)) * width;
    const scale = zoom
      ? Math.min(w / 35, h / 35)
      : Math.min(w / (width + 6), h / (height + 11 + Math.max(0, extra - 3) * 0.62));
    const center = new T.Vector3(width / 2, 2, height / 2 - 2.55);
    if (zoom) {
      const points = Object.values(data.controls)
        .filter((c) => c.kind !== 'jumper')
        .map((c) => point(c.center, 5));
      if (points.length) new T.Box3().setFromPoints(points).getCenter(center);
    }
    Object.assign(camera, {
      left: -w / (2 * scale),
      right: w / (2 * scale),
      top: h / (2 * scale),
      bottom: -h / (2 * scale),
    });
    camera.position
      .copy(center)
      .add(
        new T.Vector3(
          (back ? -1 : 1) * Math.sin(turn),
          (back ? -1 : 1) * Math.cos(turn) * Math.cos(tilt),
          Math.cos(turn) * Math.sin(tilt),
        ).multiplyScalar(120),
      );
    camera.up.set(0, 0, -1);
    camera.lookAt(center);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    targets(
      (x, z, y) => {
        const v = new T.Vector3(x, y + data.thickness - 1.6, z).project(camera);
        return [((v.x + 1) * w) / 2, ((1 - v.y) * h) / 2];
      },
      scale,
      data.controls,
      data,
    );
    for (const [ref] of controlsOf(data.controls, 'button')) {
      const down = state.pressed.has(ref);
      model.getObjectByName(ref)?.traverse((m) => {
        if (!m.userData.plunger) return;
        m.position.y = (m.userData.restHeight ?? 0) - (down ? 0.00045 : 0);
        m.material.color.set(down ? 0xce4814 : 0xff7828);
      });
    }
    if (state.outputs) displayOutputs(model, state.outputs);
    illuminate(data, state.outputs, !back);
    updateShunt(now);
    renderer.render(scene, camera);
  }
  function updateShunt(now) {
    if (!header) {
      shunt.visible = false;
      return;
    }
    if (lastSide !== state.side) {
      transition = { start: now, prev: lastSide, from: shunt.position.clone() };
      lastSide = state.side;
    }
    const k = transition && !reduced.matches ? Math.min(1, (now - transition.start) / 205) : 1;
    const open = state.side === 'open';
    shunt.visible = !open || k < 1;
    const [first, , last] = header.pins.map((p) => p.center);
    shunt.rotation.y = -Math.atan2(last[1] - first[1], last[0] - first[0]);
    if (k < 1) {
      const lift = open ? k : transition.prev === 'open' ? 1 - k : Math.sin(k * Math.PI);

      const p = clamp((k - 0.28) / 0.44, 0, 1);
      shunt.position.copy(transition.from);
      if (!open) shunt.position.lerp(bridge(state.side), transition.prev === 'open' ? 1 : p);
      shunt.position.y = data.thickness + 5.85 + lift * 6;
      shunt.scale.setScalar(open ? 1 - k : transition.prev === 'open' ? k : 1);
      invalidate();
    } else if (!open) {
      shunt.scale.setScalar(1);
      shunt.position.copy(bridge(state.side));
    }
  }
  function setZoom(value) {
    zoom = value;
    el('zoom').setAttribute('aria-pressed', String(value));
    const action = value ? 'Show whole board' : 'Zoom to controls';
    el('zoom').title = action;
    el('zoom').setAttribute('aria-label', action);
    invalidate();
  }
  function setBack(value) {
    back = value;
    device.classList.toggle('back', back);
    el('flip').setAttribute('aria-pressed', String(back));
    const action = back ? 'Show front of board' : 'Show back of board';
    el('flip').title = action;
    el('flip').setAttribute('aria-label', action);
    invalidate();
  }
  el('flip').onclick = () => setBack(!back);
  el('zoom').onclick = () => setZoom(!zoom);
  el('home').onclick = () => {
    tilt = 0.235;
    turn = -0.055;
    setBack(false);
    setZoom(false);
  };
  canvas.ondblclick = () => setZoom(!zoom);
  canvas.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, tilt, turn };
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    if (!drag || !e.isPrimary) return;
    turn = clamp(drag.turn - (e.clientX - drag.x) * 0.004, -0.38, 0.38);
    tilt = clamp(drag.tilt + (e.clientY - drag.y) * 0.004, -0.23, 0.47);
    invalidate();
  };
  canvas.onlostpointercapture = () => {
    drag = null;
  };
  canvas.addEventListener('webglcontextrestored', invalidate);
  new ResizeObserver(invalidate).observe(device);
  draw(performance.now());
  return { invalidate, prepare };
}

// Board-local X right, Y down, Z up. The GLB uses metres with Y up.
function addShapes(T, group, model) {
  for (const { name, pos, size, base, lit, radius, polygon } of model.shapes) {
    const [w, d, h] = size;
    let geo;
    if (polygon) {
      const path = new T.Shape(polygon.map(([x, y]) => new T.Vector2(x, -y)));
      geo = new T.ExtrudeGeometry(path, { depth: h, bevelEnabled: false });
      geo.rotateX(-Math.PI / 2);
      geo.translate(0, -h / 2, 0);
    } else geo = new T.RoundedBoxGeometry(w, h, d, 2, radius);
    const mesh = new T.Mesh(geo, new T.MeshStandardMaterial({ color: base, roughness: 0.58 }));
    mesh.scale.setScalar(0.001);
    mesh.position.set(pos[0] / 1000, pos[2] / 1000, pos[1] / 1000);
    if (lit) mesh.userData = { channel: name, lit };
    if (model.program) {
      mesh.userData.program = { name, base, pos };
      surfaces.set(mesh, { T });
    }
    mesh.castShadow = !lit;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
}
// The front face of a generated part lies in its local X/Z plane. Use
// planar UVs so the image follows rotations and is clipped by the real face,
// including extruded polygons. All other faces sample a dark border texel.
const surfaces = new WeakMap();
function paintSurface(mesh, rows, tint) {
  const surface = surfaces.get(mesh);
  if (!surface) return;
  const { T } = surface,
    material = mesh.material;
  if (!rows) {
    if (surface.texture) {
      material.emissiveMap = null;
      material.needsUpdate = true;
      surface.texture.dispose();
      surfaces.set(mesh, { T });
    }
    return;
  }
  const width = rows[0].length,
    height = rows.length;
  if (!surface.texture || surface.width !== width || surface.height !== height) {
    surface.texture?.dispose();
    const canvas = document.createElement('canvas');
    canvas.width = width + 2;
    canvas.height = height + 2;
    const context = canvas.getContext('2d');
    const texture = new T.CanvasTexture(canvas);
    texture.magFilter = 1003; // THREE.NearestFilter, omitted from the trimmed bundle
    const geo = mesh.geometry,
      { position, normal } = geo.attributes;
    geo.computeBoundingBox();
    const { min, max } = geo.boundingBox;
    const uv = new T.BufferAttribute(new Float32Array(position.count * 2), 2);
    for (let i = 0; i < position.count; i++) {
      if (normal.getY(i) < 0.999) continue;
      const u = (position.getX(i) - min.x) / (max.x - min.x);
      const v = (max.z - position.getZ(i)) / (max.z - min.z);
      uv.setXY(i, (1 + u * width) / canvas.width, (1 + v * height) / canvas.height);
    }
    geo.setAttribute('uv', uv);
    material.emissiveMap = texture;
    material.needsUpdate = true;
    Object.assign(surface, { width, height, context, texture, last: null });
  }
  material.emissive.set(tint || '#cbffbc');
  const { last, context, texture } = surface;
  if (last && rows.every((row, i) => row === last[i])) return;
  context.fillStyle = '#000';
  context.fillRect(0, 0, width + 2, height + 2);
  context.fillStyle = '#fff';
  rows.forEach((row, y) => {
    for (let x = 0; x < width; x++) if (row[x] === '1') context.fillRect(x + 1, y + 1, 1, 1);
  });
  surface.last = rows;
  texture.needsUpdate = true;
}
export function displayOutputs(model, outputs) {
  for (const [ref, { lit, visuals, pixels, screen }] of Object.entries(outputs)) {
    model.getObjectByName(ref)?.traverse((mesh) => {
      const { channel, lit: color, program } = mesh.userData;
      if (program) {
        const visual = visuals?.[program.name];
        mesh.material.color.set(visual?.color ?? program.base);
        const [[x, y, z], angle] = visual?.pose ?? [[0, 0, 0], 0];
        const [u, v, w] = program.pos;
        const a = (-angle * Math.PI) / 180,
          c = Math.cos(a),
          s = Math.sin(a);
        mesh.position.set((u * c - v * s + x) / 1000, (w + z) / 1000, (u * s + v * c + y) / 1000);
        mesh.rotation.y = -a;
      }
      if (channel || program)
        mesh.material.emissive.set(channel && lit.includes(channel) ? color : 0);
      if (program) paintSurface(mesh, program.name === screen ? pixels : null, color);
    });
  }
}

export function positionParts(T, model, revision) {
  const root = model;
  for (const part of [...root.children]) {
    const next = revision.placements[part.name];
    const generated = part.userData.generated;
    if (
      next &&
      (generated
        ? generated === JSON.stringify(next.body)
        : !next.body && part.userData.footprint === next.footprint)
    )
      continue;
    root.remove(part);
    part.traverse((m) => {
      if (!m.isMesh) return;
      if (generated) {
        surfaces.get(m)?.texture?.dispose();
        m.geometry.dispose();
      }
      if (generated || m.userData.plunger || m.userData.channel) m.material.dispose();
    });
  }
  for (const [ref, { body, footprint }] of Object.entries(revision.placements)) {
    if (body && !model.getObjectByName(ref)) {
      const group = new T.Group();
      group.name = ref;
      group.userData = { generated: JSON.stringify(body) };
      if (body.model) {
        addShapes(T, group, body.model);
        root.add(group);
        continue;
      }
      const w = body.w / 1000,
        d = body.d / 1000,
        h = (body.height || 0.1) / 1000;
      const cap = body.button ? h * 0.3 : 0;
      const base = new T.Mesh(
        new T.RoundedBoxGeometry(w, h - cap, d, 2, 0.00015),
        new T.MeshStandardMaterial({ color: 0x41413f }),
      );
      base.position.y = (h - cap) / 2;
      group.add(base);
      if (cap) {
        const r = Math.min(w, d) * 0.31;
        const key = new T.Mesh(
          new T.RoundedBoxGeometry(r * 2, cap, r * 2, 4, cap / 2),
          new T.MeshStandardMaterial({ color: 0xff7828 }),
        );
        key.position.y = h - cap / 2;
        key.userData = { plunger: true, restHeight: key.position.y };
        group.add(key);
      }
      root.add(group);
    }
    if (!body && !model.getObjectByName(ref)) model.instantiate(footprint, ref);
  }
  // GLB translations use metres. The component origin is on the front
  // surface, while KiCad positions are measured from Edge.Cuts in mm.
  for (const [ref, pose] of Object.entries(revision.placements)) {
    const part = model.getObjectByName(ref);
    if (!part) continue; // mounting hole, represented by a drill
    part.position.set(pose.x / 1000, revision.thickness / 1000, pose.z / 1000);
    part.rotation.set(0, (pose.angle * Math.PI) / 180, 0);
  }
}

// Shared by the mechanical scene and read-only board tools.
export function measureAssembly(T, board, shunt, data, side) {
  positionParts(T, board, data);
  board.updateMatrixWorld(true);
  const bounds = {};
  for (const ref of Object.keys(data.placements)) {
    const part = board.getObjectByName(ref);
    if (part) bounds[ref] = new T.Box3().setFromObject(part, true);
  }
  const header = jumperOf(data.controls);
  if (!header) {
    shunt.visible = false;
    return boardGeometry(data, bounds, null, 'open');
  }
  shunt.visible = side !== 'open';
  const [x, z] = header.pins[side === 'left' ? 0 : 2].center;
  const [a, , b] = header.pins.map((pin) => pin.center);
  shunt.rotation.y = -Math.atan2(b[1] - a[1], b[0] - a[0]);
  shunt.position.set((x + header.center[0]) / 2, data.thickness + 5.85, (z + header.center[1]) / 2);
  return boardGeometry(data, bounds, new T.Box3().setFromObject(shunt, true), side);
}

export function makeShunt(T) {
  const shunt = new T.Group();
  function plastic(w, h, d, c, x, y, z, r = 0.16) {
    const part = new T.Mesh(
      new T.RoundedBoxGeometry(w, h, d, 2, r),
      new T.MeshStandardMaterial({ color: c, roughness: 0.48 }),
    );
    part.position.set(x, y, z);
    part.castShadow = true;
    part.receiveShadow = true;
    shunt.add(part);
  }
  plastic(5.05, 6.45, 2.62, 0x136acd, 0, 0, 0);
  plastic(5.18, 0.65, 2.8, 0x3598ff, 0, 3.04, 0);
  for (const x of [-1.27, 1.27]) {
    plastic(1.24, 0.1, 1.36, 0x092340, x, 3.37, 0, 0.04);
    plastic(0.77, 0.12, 0.65, 0xf6bc53, x, 3.42, 0, 0.04);
  }
  return shunt;
}

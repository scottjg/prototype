import { loadAssembly } from './assembly.js';
import { defaultButton } from './controls.mjs';
import { caseButtons } from './enclosure.mjs';
import { runCAD } from './cad-runner.mjs';
import { finishes, validateProgram, syntax } from './program.mjs';
import * as T from './vendor/three.js';
import { displayOutputs, indicatorLights, measureAssembly, makeShunt } from './view.js';
import { buildSubstrate, disposeSubstrate } from './substrate.js';

const $ = (id) => document.getElementById(id);
const entries = (selector) => Array.from(document.querySelectorAll(selector));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

function meshGeometry({ vertices, indices }) {
  const raw = new T.BufferGeometry();
  raw.setAttribute('position', new T.BufferAttribute(vertices, 3));
  raw.setIndex(new T.BufferAttribute(indices, 1));
  // Preserve hard edges around the seam and ports but smooth curved walls.
  const mesh = T.toCreasedNormals(raw, 0.42);
  raw.dispose();
  return mesh.rotateX(-Math.PI / 2);
}

export async function createMechanical(press) {
  const createModel = await loadAssembly(T);
  const board = createModel(),
    shunt = makeShunt(T);
  const canvas = $('caseCanvas'),
    scene = new T.Scene();
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2.25, Math.max(1.5, devicePixelRatio)));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = T.PCFSoftShadowMap;
  const camera = new T.OrthographicCamera(-60, 60, 60, -60, 0.1, 600);
  const sun = new T.DirectionalLight(0xfff7ea, 1.85);
  sun.position.set(-8, 150, 52);
  sun.target.position.set(36, 0, 18);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, {
    left: -80,
    right: 80,
    top: 85,
    bottom: -85,
    near: 1,
    far: 260,
  });
  sun.shadow.normalBias = 0.035;
  sun.shadow.bias = -0.0002;
  sun.shadow.radius = 4;
  const rim = new T.DirectionalLight(0xe3efff, 1.3);
  rim.position.set(45, 60, -85);
  const floor = new T.Mesh(new T.PlaneGeometry(400, 400), new T.ShadowMaterial({ opacity: 0.09 }));
  const illuminate = indicatorLights(T, scene);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(
    sun,
    sun.target,
    rim,
    new T.HemisphereLight(0xffffff, 0xd4dfde, 1.52),
    floor,
    board,
    shunt,
  );
  const material = new T.MeshStandardMaterial({
    color: 0xd5dedb,
    roughness: 0.51,
    metalness: 0.06,
  });
  const orange = new T.MeshStandardMaterial({ color: 0xf27b32, roughness: 0.45 });
  const lineMat = new T.LineDashedMaterial({
    color: 0x526d63,
    dashSize: 0.95,
    gapSize: 0.9,
    transparent: true,
    opacity: 0.66,
  });
  let data,
    substrate,
    pattern,
    side,
    dims,
    parts = {},
    guides;
  let active = false;
  const buttons = new Map();
  function addButton({ ref, part, height }) {
    const target = document.createElement('button');
    target.className = 'casePress';
    target.hidden = true;
    target.id = ref === defaultButton(data.controls) ? 'casePress' : 'casePress-' + ref;
    target.dataset.ref = ref;
    target.title = 'Press ' + ref + ' · GPIO ' + data.controls[ref].gpio;
    target.setAttribute('aria-label', target.title);
    canvas.after(target);
    const plungers = [];
    board.getObjectByName(ref)?.traverse((m) => {
      if (m.userData.plunger) plungers.push(m);
    });
    const button = { target, part, height, plungers, down: false };
    buttons.set(ref, button);
    function actuate(value) {
      if (button.down === value) return;
      button.down = value;
      for (const cap of plungers)
        cap.position.y = (cap.userData.restHeight || 0) - (value ? 0.0004 : 0);
      press(value, ref);
      schedule();
    }
    button.release = () => actuate(false);
    target.onpointerdown = (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      target.setPointerCapture(e.pointerId);
      actuate(true);
    };
    target.onpointerup = target.onpointercancel = target.onlostpointercapture = button.release;
    target.onclick = (e) => {
      if (e.detail === 0) {
        actuate(true);
        actuate(false);
      }
    };
  }
  function releaseButtons() {
    for (const button of buttons.values()) button.release();
  }
  window.addEventListener('blur', releaseButtons);
  let mode = 'exploded',
    split = 1,
    animation,
    frame,
    drag,
    yaw = 0.49,
    elevation = 0.52,
    zoom = 1;
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(render);
  };
  let params = null,
    report = null,
    bare = true,
    built = null,
    building,
    actual;
  const casePanel = document.querySelector('.casePanel');
  function row(parent, label, value) {
    const line = document.createElement('div'),
      title = document.createElement('span'),
      text = document.createElement('span');
    line.className = 'measureRow';
    title.textContent = label;
    text.textContent = value;
    line.append(title, text);
    $(parent).append(line);
  }
  function clearMeshes() {
    releaseButtons();
    for (const { target } of buttons.values()) target.remove();
    buttons.clear();
    for (const part of Object.values(parts)) {
      scene.remove(part);
      part.geometry.dispose();
    }
    parts = {};
  }
  function presentation() {
    const visible = !bare && !!built && !!report;
    for (const piece of Object.values(parts)) piece.visible = visible;
    $('boardOnly').hidden = !params;
    $('boardOnly').textContent = bare ? 'Restore case' : 'Board only';
    $('boardOnly').setAttribute('aria-pressed', String(bare));
    $('editCode').disabled = false;
    document.querySelector('.caseExport').hidden = !visible;
    casePanel.hidden = !visible;
    $('barePanel').hidden = visible;
    $('caseModes').hidden = !visible;
    $('caseCheck').hidden = !visible;
    $('caseExport').disabled = !visible;
    $('caseSize').textContent =
      (visible ? report.size : [...data.size, data.thickness])
        .map((n) => n.toFixed(1))
        .join(' × ') + ' mm';
    const [w, d] = actual.size;
    const low = [0, 0, 0],
      high = [w, d, data.thickness];
    for (const [a, b] of [
      ...Object.values(actual.boxes),
      ...(visible ? [[built.low, built.high]] : []),
    ]) {
      for (let i = 0; i < 3; i++) {
        low[i] = Math.min(low[i], a[i]);
        high[i] = Math.max(high[i], b[i]);
      }
    }
    dims = {
      width: high[0] - low[0],
      depth: high[1] - low[1],
      top: high[2],
      bottom: low[2],
      center: [(low[0] + high[0]) / 2, (low[1] + high[1]) / 2],
    };
    split = visible && mode === 'exploded' ? 1 : 0;
    animation = null;
    $('caseLoading').hidden = true;
    schedule();
  }
  $('boardOnly').onclick = () => {
    bare = !bare;
    zoom = 1;
    presentation();
    $('boardOnly').dispatchEvent(new Event('change'));
  };
  const snapshot = () => ({
    program: params && structuredClone(params),
    linked: $('follow').checked,
    bare,
    pattern,
    built,
  });
  function restore(state) {
    building?.abort();
    params = state.program && structuredClone(state.program);
    pattern = state.pattern;
    bare = state.bare;
    $('follow').checked = state.linked;
    install(state.built);
    return report;
  }
  async function stage(p, signal) {
    const revision = actual,
      next = validateProgram(p);
    const input = bare || $('follow').checked ? actual : pattern;
    const result = await runCAD({ program: next, board: input, actual }, signal);
    signal?.throwIfAborted();
    if (revision !== actual) throw Error('The board changed. Try again.');
    return restore({
      program: next,
      linked: bare || $('follow').checked,
      bare: false,
      pattern: input,
      built: result,
    });
  }
  function inspect() {
    return {
      data,
      geometry: actual,
      centers: actual.anchors,
      boxes: actual.boxes,
      report: bare ? null : report,
      program: bare || !params ? null : structuredClone(params),
      syntax,
      side,
      linked: $('follow').checked,
    };
  }

  function render(now) {
    frame = 0;
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h || !dims || !guides) return;
    if (animation) {
      const t = Math.min(1, (now - animation.start) / 420);
      split = animation.from + (animation.to - animation.from) * t * t * (3 - 2 * t);
      if (t < 1) schedule();
      else animation = null;
    }
    if (
      canvas.width !== Math.floor(w * renderer.getPixelRatio()) ||
      canvas.height !== Math.floor(h * renderer.getPixelRatio())
    )
      renderer.setSize(w, h, false);
    for (const part of Object.values(parts)) {
      part.position.y = split * part.userData.lift;
      part.castShadow = split < 0.05 && mode !== 'xray';
    }
    for (const { part, down } of buttons.values()) if (part && down) parts[part].position.y -= 0.4;
    floor.material.opacity = 0.1 - split * 0.065;
    guides.visible = split > 0.08;
    guides.scale.y = Math.max(0.001, split);
    floor.visible = elevation > 0 && mode !== 'xray';
    floor.position.y = dims.bottom - 23 * split - 0.05;
    const center = new T.Vector3(
      dims.center[0],
      (dims.top + dims.bottom + 7 * split) / 2,
      dims.center[1],
    );
    const [ax, az] = [Math.abs(Math.sin(yaw)), Math.abs(Math.cos(yaw))];
    const drawnWidth = az * dims.width + ax * dims.depth;
    const drawnHeight =
      (ax * dims.width + az * dims.depth) * Math.abs(Math.sin(elevation)) +
      (dims.top - dims.bottom + 53 * split + 1.3) * Math.cos(elevation);
    const k = Math.min((w - 44) / (drawnWidth + 8), (h - 98) / (drawnHeight + 5)) * zoom;
    camera.position
      .copy(center)
      .add(
        new T.Vector3(
          Math.sin(yaw) * Math.cos(elevation),
          Math.sin(elevation),
          Math.cos(yaw) * Math.cos(elevation),
        ).multiplyScalar(210),
      );
    camera.lookAt(center);
    Object.assign(camera, {
      left: -w / (2 * k),
      right: w / (2 * k),
      top: (h / 2 + 9) / k,
      bottom: (-h / 2 + 9) / k,
    });
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const accessible =
      active && !bare && !!report && mode !== 'exploded' && split === 0 && elevation > 0.17;
    const held = [];
    for (const [ref, button] of buttons) {
      const { target, height } = button;
      target.hidden = !accessible;
      if (!accessible) {
        button.release();
        continue;
      }
      const {
        center: [x, z],
        gpio,
      } = data.controls[ref];
      if (button.down) held.push(ref + ' · GPIO ' + gpio);
      const v = new T.Vector3(x, height, z).project(camera);
      target.style.left = ((1 + v.x) * w) / 2 + 'px';
      target.style.top = ((1 - v.y) * h) / 2 + 'px';
      target.style.width = Math.max(26, 6.5 * k) + 'px';
      target.style.height = Math.max(22, 6.5 * k * Math.sin(elevation)) + 'px';
    }
    let hint = 'Drag to orbit · Scroll to zoom';
    if (!active) hint = 'KiCad preview · Open Simulator to test';
    else if (held.length) hint = held.join(' / ') + ' pressed';
    else if (accessible && buttons.size) hint = 'Press ' + [...buttons.keys()].join(' or ');
    if ($('caseHint').textContent !== hint) $('caseHint').textContent = hint;
    renderer.render(scene, camera);
  }

  function install(result) {
    clearMeshes();
    built = result;
    report = null;
    $('caseFiles').replaceChildren();
    if (!built) {
      presentation();
      return;
    }
    const { solids, low, high, warnings, checks, triangles, operations } = built;
    const bindings = caseButtons(built, data.controls, actual);
    for (const binding of bindings) addButton(binding);
    material.color.set(finishes[params.color]);
    for (const b of colors)
      b.setAttribute('aria-pressed', String(b.dataset.color === finishes[params.color]));
    $('partList').replaceChildren();
    for (const [name, solid] of Object.entries(solids)) {
      const geom = meshGeometry(solid);
      geom.computeBoundingBox();
      const isButton = bindings.some((b) => b.part === name);
      const part = (parts[name] = new T.Mesh(geom, isButton ? orange : material));
      part.userData.lift = isButton
        ? 30
        : (solid.max[2] + solid.min[2]) / 2 > data.thickness + 2
          ? 30
          : -23;
      if (solid.min[2] < 0 && !isButton) part.userData.lift = -23;
      part.receiveShadow = true;
      scene.add(part);
      const btn = document.createElement('button');
      btn.dataset.piece = name;
      btn.textContent = name;
      btn.onclick = () => exportPart(name);
      $('caseFiles').append(btn);
      row('partList', name, (solid.volume / 1000).toFixed(2) + ' cm³');
    }
    const partNames = Object.keys(solids);
    $('partCount').textContent = partNames.length + ' part' + (partNames.length === 1 ? '' : 's');
    const size = high.map((n, i) => +(n - low[i]).toFixed(2));
    const nearest = checks.slice().sort((a, b) => b.overlap - a.overlap || a.gap - b.gap);
    const measurements = nearest.map(({ part, target, gap, overlap }) => [
      part,
      target,
      gap,
      overlap,
    ]);
    report = {
      size,
      warnings,
      operations,
      triangles,
      partNames,
      buttons: bindings,
      volumeMM3: Object.fromEntries(
        Object.entries(solids).map(([k, s]) => [k, Math.round(s.volume)]),
      ),
      measurementColumns: ['part', 'target', 'gapMM', 'intersectionMM3'],
      measurements,
      assumptions:
        'Actual part meshes, PCB outline with mounting holes, estimated component boxes. Port access, fastening, tolerances and motion unverified.',
    };
    $('caseParams').replaceChildren();
    $('parameterSection').hidden = !Object.keys(params.params).length;
    for (const [name, value] of Object.entries(params.params)) {
      const label = document.createElement('label'),
        span = document.createElement('span'),
        field = document.createElement('input');
      label.textContent = name
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replaceAll('_', ' ')
        .replace(/\bclr\b/gi, 'clearance')
        .replace(/\bbtn\b/gi, 'button')
        .replace(/\br$/i, 'radius');
      label.title = 'params.' + name;
      field.type = 'number';
      field.step = 'any';
      field.value = value;
      field.dataset.param = name;
      span.append(field);
      label.append(span);
      $('caseParams').append(label);
    }
    $('caseCheck').classList.toggle('warn', !!warnings.length);
    $('caseCheck').textContent = warnings.length
      ? warnings.length + ' fit warning' + (warnings.length === 1 ? '' : 's')
      : checks.length + ' measurements';
    $('caseWarnings').hidden = !warnings.length;
    $('caseWarnings').textContent = warnings.join('\n');
    $('distances').replaceChildren();
    $('allDistances').replaceChildren();
    $('otherChecks').hidden = nearest.length <= 4;
    nearest.forEach(({ part, target, gap, overlap }, i) =>
      row(
        i < 4 ? 'distances' : 'allDistances',
        part + ' / ' + target,
        overlap > 0.001 ? overlap + ' mm³' : gap + ' mm',
      ),
    );
    $('caseLink').textContent = $('follow').checked
      ? 'Rebuild from current board measurements.'
      : 'Design inputs frozen. Fit checks still use the current PCB.';
    presentation();
  }
  async function rebuild() {
    building?.abort();
    const job = (building = new AbortController());
    if (!params) {
      install(null);
      return;
    }
    if ($('follow').checked) pattern = actual;
    $('caseExport').disabled = true;
    $('caseLoading').textContent = 'Checking fit…';
    $('caseLoading').hidden = false;
    try {
      const result = await runCAD({ program: params, board: pattern, actual }, job.signal);
      if (!job.signal.aborted) install(result);
    } catch (err) {
      if (job.signal.aborted) return;
      $('caseLoading').textContent = 'Rebuild failed. ' + err.message + ' Edit Source to retry.';
      $('caseWarnings').hidden = false;
      $('caseWarnings').textContent = err.message;
      $('caseCheck').textContent = 'Previous geometry';
      $('caseCheck').classList.add('warn');
      report = null;
    }
  }

  function show(revision, jumper, running) {
    const reuse = data === revision && side === jumper && report && built;

    if (data !== revision) {
      const next = buildSubstrate(T, revision);
      if (substrate) {
        scene.remove(substrate);
        disposeSubstrate(substrate);
      }
      substrate = next;
      substrate.castShadow = true;
      scene.add(substrate);
      data = revision;
    }
    releaseButtons();
    side = jumper;
    active = running;
    illuminate(data, null);
    if (reuse) {
      presentation();
      return;
    }
    actual = measureAssembly(T, board, shunt, data, side);
    if (guides) {
      scene.remove(guides);
      guides.geometry.dispose();
    }
    const points = actual.holes.flatMap(({ center: [x, z] }) => [
      new T.Vector3(x, -23, z),
      new T.Vector3(x, 30, z),
    ]);
    guides = new T.LineSegments(new T.BufferGeometry().setFromPoints(points), lineMat);
    guides.computeLineDistances();
    scene.add(guides);
    $('boardStats').replaceChildren();
    row('boardStats', 'Outline', actual.size.join(' × ') + ' mm');
    row('boardStats', 'Thickness', actual.thickness + ' mm');
    row('boardStats', 'Mounting holes', String(actual.holes.length));
    row(
      'boardStats',
      'Highest point',
      Math.max(...Object.values(actual.boxes).map((b) => b[1][2])).toFixed(2) + ' mm',
    );
    return rebuild();
  }

  function setMode(next) {
    mode = next;
    zoom = 1;
    const xray = mode === 'xray';
    material.transparent = xray;
    material.opacity = xray ? 0.26 : 1;
    material.depthWrite = !xray;
    material.needsUpdate = true;

    const to = next === 'exploded' ? 1 : 0;
    if (reduced.matches) {
      split = to;
      animation = null;
    } else animation = { start: performance.now(), from: split, to };
    for (const btn of entries('#caseModes button'))
      btn.setAttribute('aria-pressed', String(btn.dataset.mode === next));
    schedule();
  }
  for (const btn of entries('#caseModes button')) btn.onclick = () => setMode(btn.dataset.mode);
  const colors = entries('#caseColors button');
  for (const btn of colors) {
    btn.style.background = btn.dataset.color;
    btn.onclick = () => {
      params.color = Object.keys(finishes).find((k) => finishes[k] === btn.dataset.color);
      material.color.set(btn.dataset.color);

      for (const b of colors) b.setAttribute('aria-pressed', String(b === btn));
      schedule();
    };
  }
  $('follow').onchange = () => rebuild();

  function changeZoom(factor) {
    zoom = clamp(zoom * factor, 0.6, 3.5);
    schedule();
  }
  $('caseMinus').onclick = () => changeZoom(1 / 1.2);
  $('casePlus').onclick = () => changeZoom(1.2);
  $('caseHome').onclick = () => {
    yaw = 0.49;
    elevation = 0.52;
    zoom = 1;
    schedule();
  };
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      changeZoom(Math.exp(-0.0014 * e.deltaY));
    },
    { passive: false },
  );
  canvas.onpointerdown = (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    drag = { yaw, elevation, x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = (e) => {
    if (!drag || !e.isPrimary) return;
    yaw = drag.yaw - (e.clientX - drag.x) * 0.008;
    elevation = clamp(drag.elevation + (e.clientY - drag.y) * 0.008, -1.56, 1.56);
    schedule();
  };
  canvas.onlostpointercapture = () => {
    drag = null;
  };
  new ResizeObserver(schedule).observe(canvas);
  canvas.addEventListener('webglcontextrestored', schedule);

  function menu(open) {
    $('caseFiles').hidden = !open;
    $('caseExport').setAttribute('aria-expanded', String(open));
  }
  $('caseExport').onclick = () => menu($('caseFiles').hidden);
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.caseExport')) menu(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') menu(false);
  });
  function exportPart(key) {
    // Export a separate Z-up solid in mm. Discard the exploded view offsets
    // and seat the part on the build plane, with the lid upside down.
    const part = new T.Mesh(parts[key].geometry, material);
    part.rotation.x = key === 'lid' ? -Math.PI / 2 : Math.PI / 2;
    const box = new T.Box3().setFromObject(part, true);
    part.position.copy(box.min).negate();
    part.updateMatrixWorld();
    const bytes = new T.STLExporter().parse(part, { binary: true });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([bytes], { type: 'model/stl' }));
    a.download = 'Bench-01-' + key + '.stl';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    menu(false);
  }
  function capture(view) {
    if (!['assembled', 'exploded', 'xray'].includes(view)) throw Error('Unknown view.');
    if (bare) throw Error('Create a case first.');
    if (!canvas.clientWidth || !canvas.clientHeight) throw Error('Open Mechanical to render.');
    setMode(view);
    animation = null;
    split = view === 'exploded' ? 1 : 0;
    yaw = 0.49;
    elevation = 0.52;
    render(performance.now());
    const image = document.createElement('canvas');
    const k = Math.min(1, 800 / Math.max(canvas.width, canvas.height));
    image.width = canvas.width * k;
    image.height = canvas.height * k;
    const ctx = image.getContext('2d');
    ctx.fillStyle = '#eff1ed';
    ctx.fillRect(0, 0, image.width, image.height);
    ctx.drawImage(canvas, 0, 0, image.width, image.height);
    return image.toDataURL().split(',')[1];
  }
  function outputs(values) {
    if (active) {
      displayOutputs(board, values);
      illuminate(data, values);
      schedule();
    }
  }
  return { show, outputs, stage, snapshot, restore, inspect, capture };
}

// The combined PCBJam engine owns this iframe and its virtual filesystem.
// Keep all project files in memory, isolated from other tabs and the host.
(() => {
  const home = '/home/kicad';
  const project = home + '/documents/kicad/10.0/projects/Bench';
  const schematic = location.search === '?schematic';
  const path = project + '/Bench-01.' + (schematic ? 'kicad_sch' : 'kicad_pcb');
  const scratch = home + '/snapshot.kicad_pcb';
  const send = (type, message) => parent.postMessage({ type, message }, location.origin);
  const fail = (err) => send('pcb-error', String(err.message || err));
  // Even hidden footprint fields slow native drag when they contain a whole
  // model. Keep immutable versions for the life of this editor so copies and
  // KiCad undo/redo always refer to their original payload.
  const modelKeys = new Map(),
    modelData = new Map();
  const modelField = /(\(property\s+"Bench model"\s+")([^"]*)"/g;
  function compactModels(source) {
    return source.replace(modelField, (field, prefix, data) => {
      if (!/^[A-Za-z0-9+/=]{1,43000}$/.test(data)) return field;
      let key = modelKeys.get(data);
      if (!key) {
        key = 'cc-model:' + crypto.randomUUID();
        modelKeys.set(data, key);
        modelData.set(key, data);
      }
      return prefix + key + '"';
    });
  }
  function restoreModels(source) {
    return source.replace(modelField, (field, prefix, key) => {
      if (!key.startsWith('cc-model:')) return field;
      const data = modelData.get(key);
      if (!data)
        throw Error('Missing component model. Undo the field edit or reopen the original PCB.');
      return prefix + data + '"';
    });
  }
  let ready = false;
  const waitFor = async (test, ms = 45000) => {
    const until = Date.now() + ms;
    while (!test()) {
      if (Date.now() > until) throw Error('KiCad did not finish opening the board.');
      await new Promise((done) => setTimeout(done, 70));
    }
  };
  // Read the same live BOARD that kicadSaveBoard serializes. KiCad resolves
  // pad stacks, rotations, text strokes, cutouts and arcs into mm polygons.
  function geometry() {
    const records = [];
    let cursor = '',
      total = 0;
    do {
      const chunk = Module.kicadPluginBoardGeometry(
        '{"tracks":true,"zones":true}',
        cursor,
        16,
        512 * 1024,
      );
      total += chunk.length;
      if (total > 16 * 1024 * 1024) throw Error('Board geometry exceeds the preview limit.');
      const [header, ...rows] = chunk.trim().split('\n').map(JSON.parse);
      if (!header.ok)
        throw Error(
          'Cannot read KiCad geometry (' + header.error + '). Finish the edit and retry.',
        );
      cursor = header.next ? JSON.stringify(header.next) : '';
      for (const row of rows) records.push(row);
    } while (cursor);
    return records;
  }
  function snapshot(render) {
    if (!ready || Module.kicadOpenFileBusy?.()) throw Error('KiCad is still opening the board.');
    const dialog = window.wxElementRegistry
      .findAll({ visible: true })
      .find((el) => /Dialog$/.test(el.typeName));
    if (dialog) throw Error('Finish the open KiCad dialog first.');
    try {
      FS.unlink(scratch);
    } catch {}
    Module.kicadSaveBoard(scratch);
    const result = FS.readFile(scratch, { encoding: 'utf8' });
    if (!result.includes('(kicad_pcb')) throw Error('KiCad returned an empty board.');
    const status = JSON.parse(Module.kicadBoardStatus?.() || '{}');
    return {
      source: restoreModels(result),
      geometry: render ? geometry() : null,
      unrouted: status.unrouted,
      outlineClosed: status.outlineClosed,
    };
  }
  // Same-origin Claude CAD host only. Never accept model-provided KiCad item text.
  // Read the exact item KiCad owns, preserving its UUID, pads, fields and angle.
  function checkIdle() {
    if (!ready || Module.kicadCollabBusy())
      throw Error(
        window.frameElement?.inert
          ? 'KiCad is still refreshing the PCB preview. Retry the update from the approved schematic.'
          : 'Finish the active KiCad tool first.',
      );
    if (!schematic && Module.kicadPluginEditVersion?.() !== 1)
      throw Error('This KiCad version cannot edit footprints.');
  }
  async function whenIdle(signal) {
    // Fitting the board after a sidebar resize briefly activates a view tool.
    // Never cancel an actual user operation to get past this check.
    // A preview cannot have a user tool open. Give the native repaint
    // more time there without delaying feedback in the live editor.
    const until = performance.now() + (window.frameElement?.inert ? 5000 : 1200);
    while (Module.kicadCollabBusy() && performance.now() < until) {
      signal?.throwIfAborted();
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    signal?.throwIfAborted();
    checkIdle();
  }
  function footprints() {
    const items = JSON.parse(Module.kicadCollabSnapshotItems()).added;
    const result = new Map();
    for (const { sexpr } of items) {
      if (!sexpr.startsWith('(footprint ')) continue;
      const id = sexpr.match(/^\t\(uuid "([^"]+)"\)/m)?.[1];
      if (id)
        result.set(id, {
          sexpr: restoreModels(sexpr),
          locked: /^\t\(locked(?: yes)?\)/m.test(sexpr),
        });
    }
    return result;
  }
  function relocate(sexpr, from, to) {
    const mm = (n) => Math.round(n * 1e6) / 1e6;
    return sexpr
      .replace(/^\t\(at ([-\d.]+) ([-\d.]+)(?=[ )])/m, '\t(at ' + to.join(' '))
      .replace(
        /(\(point\s+\(at )([-\d.]+) ([-\d.]+)/g,
        (_, prefix, x, y) => prefix + mm(+x + to[0] - from[0]) + ' ' + mm(+y + to[1] - from[1]),
      );
  }
  function shiftedItem(id, from, to) {
    const item = footprints().get(id);
    if (!item || item.locked) throw Error('The footprint is missing or locked.');
    const position = /^\t\(at ([-\d.]+) ([-\d.]+)(?=[ )])/m;
    const match = item.sexpr.match(position);
    if (!match || +match[1] !== from[0] || +match[2] !== from[1] || !to.every(Number.isFinite))
      throw Error('Could not confirm the original footprint position.');
    const sexpr = relocate(item.sexpr, from, to);
    return { sexpr };
  }
  // A plugin edit updates BOARD but may leave the GL canvas parked until
  // the next mouse event. Invalidate the view without refitting or focusing it.
  function repaint() {
    const { cx, cy, scale } = JSON.parse(Module.kicadCollabGetViewport());
    if ([cx, cy, scale].every(Number.isFinite) && scale > 0)
      Module.kicadCollabSetViewport(cx, cy, scale);
  }
  function insertPart(
    { templateId, copy_from, ref, to, pin, ground, points, spec, connections = [], routes = [] },
    upsert,
    added,
    changed,
    serialize,
  ) {
    const items = footprints(),
      original = items.get(templateId);
    const uuid = () => crypto.randomUUID();
    if (spec) {
      const id = uuid();
      const nets = new Map(
        pin
          ? [
              ['1', pin.net],
              ['2', ground],
            ]
          : connections.map((c) => [c.pad, c.net]),
      );
      added.push(id);
      upsert.push({ sexpr: serialize(spec, { ref, to, id, nets, pin }) });
    } else {
      if (
        !original ||
        original.locked ||
        ![ref, copy_from].every((s) => /^[A-Z]+\d+$/.test(s)) ||
        !to.every(Number.isFinite)
      )
        throw Error('Invalid template or placement.');
      // Work from KiCad's canonical live serialization, detaching the copy
      // from the source schematic symbol and regenerating every child UUID.
      const origin = original.sexpr.match(/^\t\(at ([-\d.]+) ([-\d.]+)/m);
      if (!origin) throw Error('Missing template origin.');
      let sexpr = relocate(original.sexpr, origin.slice(1).map(Number), to)
        .replace('(property "Reference" "' + copy_from + '"', '(property "Reference" "' + ref + '"')
        .replace(/^\t\((path|sheetname|sheetfile) .*\n/gm, '')
        .replace(/^\t\(property "Bench source" [\s\S]*?^\t\)\n/m, '')
        .replace(/\(uuid "[\da-f-]+"\)/gi, () => '(uuid "' + uuid() + '")')
        .replace(
          /^\t\(attr ([^\n)]*)\)/m,
          (_, attrs) => '\t(attr ' + attrs.replace(/\s*board_only/g, '') + ' board_only)',
        )
        .replace(
          /^\t\(property "Reference"/m,
          '\t(property "Bench source" "' +
            copy_from +
            '" (at 0 0) (layer "F.Fab") (hide yes) (uuid "' +
            uuid() +
            '") (effects (font (size 1 1))))\n\t(property "Reference"',
        )
        .replace(/^\t\(pad "(\d*)" [\s\S]*?^\t\)/gm, (pad, num) =>
          pad.replace(
            /^\t\t\(net .*\)\n/m,
            pin ? '\t\t(net "' + (num === '1' ? pin.net : ground) + '")\n' : '',
          ),
        );
      const id = sexpr.match(/^\t\(uuid "([^"]+)"\)/m)?.[1];
      if (!id || (!pin && sexpr.includes('(net "')))
        throw Error('Could not isolate the footprint pads.');
      added.push(id);
      upsert.push({ sexpr });
    }
    if (pin) {
      const mcu = items.get(pin.moduleId);
      if (
        !mcu ||
        mcu.locked ||
        !/^unconnected-\(U\d+-IO\d+-Pad\d+\)$/.test(pin.net) ||
        !/^[/\w+-]+$/.test(ground)
      )
        throw Error('Invalid GPIO or ground.');
      const component = mcu.sexpr.replace(/^\t\(pad "(\d+)" [\s\S]*?^\t\)/gm, (pad, num) =>
        num === pin.pad && pad.includes('(net "' + pin.net + '")')
          ? pad.replace('bidirectional+no_connect', 'bidirectional')
          : pad,
      );
      if (component === mcu.sexpr) throw Error('GPIO is no longer available.');
      upsert.push({ sexpr: component });
      changed.push(pin.moduleId);
      routes = points.slice(1).map((end, i) => ({ start: points[i], end, net: pin.net }));
    }
    for (const { start, end, net } of routes) {
      const id = uuid();
      added.push(id);
      upsert.push({
        sexpr:
          '(segment (start ' +
          start.join(' ') +
          ') (end ' +
          end.join(' ') +
          ') (width 0.2) (layer "F.Cu") (net ' +
          JSON.stringify(net) +
          ') (uuid "' +
          id +
          '"))',
      });
    }
  }
  async function translate({
    source,
    id,
    ref,
    from,
    to,
    route,
    addition,
    removal,
    layout,
    modelEdit,
    resize,
  }) {
    const resizing = resize && (await import('../pcb-resize.mjs'));
    const property = modelEdit && (await import('../component.mjs')).modelProperty;
    const readCopper = (layout || route) && (await import('../kicad.mjs')).readCopper;
    const serialize = addition?.spec && (await import('../footprint.mjs')).serializeFootprint;
    await whenIdle();
    if (snapshot(false).source !== source) throw Error('The PCB changed. Ask for a fresh preview.');
    const upsert = id ? [shiftedItem(id, from, to)] : [],
      added = [],
      changed = id ? [id] : [],
      remove = removal?.remove || route?.remove || [];
    if (resize) {
      for (const { id, sexpr } of resizing.resizeItems(source, resize)) {
        changed.push(id);
        upsert.push({ sexpr });
      }
      for (const m of resize.moves) {
        changed.push(m.id);
        upsert.push(shiftedItem(m.id, m.from, m.to));
      }
    }
    if (removal?.pins.length) {
      const moduleId = removal.pins[0].moduleId,
        mcu = footprints().get(moduleId);
      if (!mcu || mcu.locked) throw Error('Cannot release GPIOs on a locked module.');
      let sexpr = mcu.sexpr;
      for (const pin of removal.pins) {
        const next = sexpr.replace(/^\t\(pad "(\d+)" [\s\S]*?^\t\)/gm, (s, n) =>
          pin.moduleId === moduleId && n === pin.pad && s.includes('(net "' + pin.net + '")')
            ? s.replace('(pintype "bidirectional")', '(pintype "bidirectional+no_connect")')
            : s,
        );
        if (next === sexpr) throw Error('Cannot release the GPIO at pad ' + pin.pad);
        sexpr = next;
      }
      upsert.push({ sexpr });
      changed.push(moduleId);
    }
    if (modelEdit) {
      const item = footprints().get(modelEdit.id);
      if (!item || item.locked) throw Error('Select an unlocked generated part.');
      const prop = property(modelEdit.encoded);
      const sexpr = item.sexpr.includes('(property "Bench model"')
        ? item.sexpr.replace(
            /\(property "Bench model" "[^"]*"/,
            '(property "Bench model" "' + modelEdit.encoded + '"',
          )
        : item.sexpr.replace(/\)\s*$/, '\n\t' + prop + '\n)');
      if (sexpr === item.sexpr) throw Error('The component already has this model.');
      changed.push(modelEdit.id);
      upsert.push({ sexpr });
    }
    if (addition) insertPart(addition, upsert, added, changed, serialize);
    const paths = layout?.paths || (route ? [route] : []);
    const additions = [];
    for (const m of layout?.moves || []) {
      upsert.push(shiftedItem(m.id, m.from, m.to));
      changed.push(m.id);
    }
    if ((resize || layout || route || addition || removal) && !Module.kicadTestRunAction)
      throw Error('This KiCad build cannot refill zones.');
    for (const route of paths) {
      const { net, width, points } = route;
      if (
        !/^[a-zA-Z0-9_+./-]{1,100}$/.test(net) ||
        !Number.isFinite(width) ||
        !points.flat().every(Number.isFinite)
      )
        throw Error('Unsupported net name or invalid trace coordinates.');
      for (let i = 1; i < points.length; i++) {
        const uuid = crypto.randomUUID();
        added.push(uuid);
        const start = points[i - 1].join(' '),
          end = points[i].join(' ');
        const layer = route.layers?.[i - 1] ?? 'F.Cu';
        additions.push({ uuid, net, width, layer, start: points[i - 1], end: points[i] });
        if (layer !== 'F.Cu' && layer !== 'B.Cu') throw Error('Unsupported trace layer.');
        upsert.push({
          sexpr: `(segment (start ${start}) (end ${end}) (width ${width}) (layer "${layer}") (net "${net}") (uuid "${uuid}"))`,
        });
      }
      for (const { pos, diameter, drill } of route.vias || []) {
        if (
          !layout ||
          pos.length !== 2 ||
          !pos.every(Number.isFinite) ||
          !((diameter === 0.6 && drill === 0.3) || (diameter === 0.55 && drill === 0.25))
        )
          throw Error('Unsupported through-via.');
        const uuid = crypto.randomUUID();
        added.push(uuid);
        upsert.push({
          sexpr: `(via (at ${pos.join(' ')}) (size ${diameter}) (drill ${drill}) (layers "F.Cu" "B.Cu") (net "${net}") (uuid "${uuid}"))`,
        });
      }
    }
    const label =
      (resize
        ? 'Resize board'
        : removal
          ? 'Remove ' + ref
          : modelEdit
            ? 'Model ' + ref
            : layout
              ? 'Layout schematic parts'
              : addition
                ? 'Add ' + ref
                : route
                  ? 'Reroute ' + route.net
                  : 'Move ' + ref) + ' with Claude';
    for (const item of upsert) item.sexpr = compactModels(item.sexpr);
    const result = JSON.parse(
      Module.kicadPluginEditItems(JSON.stringify({ label, upsert, remove })),
    );
    if (!result.ok) throw Error('KiCad rejected the edit (' + result.code + ').');
    const deadline = performance.now() + 5000;
    for (;;) {
      const done = JSON.parse(Module.kicadPluginEditStatus(result.operation));
      if (done.status === 'applied') {
        const status = JSON.parse(Module.kicadBoardStatus());
        const actual = status.footprints.find((f) => f.uuid === id);
        const match = (list, expected) =>
          list.length === expected.length && expected.every((uuid) => list.includes(uuid));
        if (
          !match(done.changed, changed) ||
          !match(done.added, added) ||
          !match(done.removed, remove) ||
          (id && (actual?.x !== Math.round(to[0] * 1e6) || actual.y !== Math.round(to[1] * 1e6)))
        )
          throw Error('KiCad applied an unexpected change. Inspect it or use Undo.');
        if (
          modelEdit &&
          !footprints()
            .get(modelEdit.id)
            ?.sexpr.includes('(property "Bench model" "' + modelEdit.encoded + '"')
        )
          throw Error('Model data was not retained. Inspect the board or use Undo.');
        if (addition) {
          const fp = geometry().find((f) => f.$ === 'footprint' && f.id === added[0]);
          if (
            !fp ||
            fp.ref !== ref ||
            fp.pos.some((v, i) => Math.abs(v - to[i]) > 1e-6) ||
            fp.pads.some((p) =>
              addition.pin
                ? p.net !== (p.number === '1' ? addition.pin.net : addition.ground)
                : (p.net || '') !==
                  (addition.connections?.find((c) => c.pad === p.number)?.net || ''),
            ) ||
            (addition.spec &&
              (fp.pads.length !== addition.spec.pads.length ||
                addition.spec.pads.some(
                  (p) =>
                    !fp.pads.some(
                      (q) =>
                        (q.number || '') === p.number &&
                        Math.hypot(q.pos[0] - to[0] - p.x, q.pos[1] - to[1] - p.y) < 1e-5,
                    ),
                )))
          )
            throw Error('KiCad did not insert the expected part. Inspect it or use Undo.');
        }
        if (layout || route) {
          const board = geometry();
          for (const m of layout?.moves || []) {
            const part = board.find((f) => f.$ === 'footprint' && f.id === m.id);
            if (
              !part ||
              part.ref !== m.ref ||
              part.pos.some((v, i) => Math.abs(v - m.to[i]) > 1e-6)
            )
              throw Error('Unexpected placement for ' + m.ref + '. Inspect it or use Undo.');
          }
          // Geometry records round to 0.0001 mm. Verify the saved PCB
          // at its original precision, including every detour vertex.
          const copper = readCopper(snapshot(false).source);
          const point = (a, b) => a && Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
          if (layout?.additive) {
            // Branches retain existing tracks and may add several paths per net.
            const before = readCopper(source);
            if (
              copper.tracks.length !== before.tracks.length + additions.length ||
              copper.vias.length !== before.vias.length + paths.flatMap((p) => p.vias).length ||
              !additions.every((a) =>
                copper.tracks.some(
                  (t) =>
                    t.id === a.uuid &&
                    t.net === a.net &&
                    t.layer === a.layer &&
                    t.width === a.width &&
                    point(t.start, a.start) &&
                    point(t.end, a.end),
                ),
              ) ||
              !paths
                .flatMap((p) => p.vias)
                .every((v) =>
                  copper.vias.some(
                    (w) =>
                      w.net === v.net &&
                      point(w.pos, v.pos) &&
                      w.diameter === v.diameter &&
                      w.drill === v.drill &&
                      w.layers?.join(',') === 'F.Cu,B.Cu',
                  ),
                )
            )
              throw Error(
                'KiCad did not retain the proposed branches and vias. Inspect before continuing.',
              );
          } else
            for (const path of paths) {
              const tracks = copper.tracks.filter((t) => t.net === path.net);
              const vias = copper.vias.filter((v) => v.net === path.net),
                expected = path.vias || [];
              if (
                vias.length !== expected.length ||
                !expected.every((v) =>
                  vias.some(
                    (w) =>
                      point(w.pos, v.pos) &&
                      w.diameter === v.diameter &&
                      w.drill === v.drill &&
                      w.layers?.join(',') === 'F.Cu,B.Cu',
                  ),
                )
              )
                throw Error(
                  'The vias read back from KiCad differ from the preview. Inspect the edit or use Undo.',
                );
              if (
                tracks.length !== path.points.length - 1 ||
                !path.points
                  .slice(1)
                  .every((end, i) =>
                    tracks.some(
                      (t) =>
                        t.layer === (path.layers?.[i] ?? 'F.Cu') &&
                        t.width === path.width &&
                        point(t.start, path.points[i]) &&
                        point(t.end, end),
                    ),
                  )
              )
                throw Error(
                  'The copper read back from KiCad differs from the proposed route. Inspect it or use Undo.',
                );
            }
        }
        if (resize) {
          const unrouted = await refill();
          resizing.verifyResize(snapshot(false), resize);
          const [x, y, r, b] = resize.after;
          if (!window.frameElement?.inert)
            fit([(x + r) / 2, (y + b) / 2, (r - x) * 0.56, (b - y) * 0.6].map((n) => n * 1e6));
          return unrouted;
        }
        if (layout || route || addition || removal) {
          return refill();
        }
        repaint();
        return status.unrouted;
      }
      if (done.status !== 'pending' && done.status !== 'queued')
        throw Error('Check the board in KiCad. Edit status: ' + (done.code || done.status));
      if (performance.now() > deadline) {
        Module.kicadCancelPluginEdit(result.operation);
        throw new DOMException('Edit timed out. Inspect KiCad before retrying.', 'TimeoutError');
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  async function refill() {
    // Through-hole moves need new plane clearances even if the ratsnest
    // already reads zero. This action has its own native Undo step.
    if (!Module.kicadTestRunAction('pcbnew.ZoneFiller.zoneFillAll'))
      throw Error('The edit was applied but zone refill failed. Refill zones and check the board.');
    // The action queues a modal progress dialog on the wx event loop.
    // Wait for the editor to settle before serializing the result.
    let idle = 0;
    const until = performance.now() + 10000;
    while (idle < 3) {
      await new Promise((resolve) => setTimeout(resolve, 70));
      const dialog = window.wxElementRegistry
        .findAll({ visible: true })
        .some((el) => /Dialog$/.test(el.typeName));
      idle = dialog || Module.kicadCollabBusy() ? 0 : idle + 1;
      if (performance.now() > until)
        throw Error('Zone refill did not finish. Check the board in KiCad.');
    }
    repaint();
    return snapshot(false).unrouted;
  }
  window.benchPCB = {
    refill,
    snapshot,
    whenIdle,
    placement() {
      checkIdle();
      const board = snapshot(true),
        items = footprints();
      for (const fp of board.geometry.filter((r) => r.$ === 'footprint'))
        fp.locked = items.get(fp.id)?.locked ?? true;
      return board;
    },
    translate,
  };
  // Removing an iframe while KiCad is parked in JSPI leaves a native stack
  // rooting its whole Wasm heap in Chrome. Give Emscripten's main() its
  // normal 'unwind' signal through wx's own scheduler before detaching.
  // These hooks match the PCBJam build pinned in engine.sha256.
  function installDisposal() {
    const scheduler = window.__wxScheduler;
    const tools = new Set(),
      frames = new Set();
    function cancellable(promise, pending) {
      return new Promise((resolve, reject) => {
        pending.add(reject);
        promise.then(resolve, reject).finally(() => pending.delete(reject));
      });
    }
    const suspend = scheduler._suspendOn;
    scheduler._suspendOn = function (promise, kind, token) {
      return suspend.call(
        this,
        kind === 'frame' ? cancellable(promise, frames) : promise,
        kind,
        token,
      );
    };
    // The schematic selection tool stays parked even after main() exits.
    // Cancel it first so wx restores its own stack before unwinding main.
    if (schematic) {
      const park = scheduler.libctxSuspend;
      scheduler.libctxSuspend = function (id, promise, sp) {
        return park.call(this, id, cancellable(promise, tools), sp);
      };
    }
    window.disposeKiCad = () => {
      for (const reject of tools) reject('unwind');
      for (const reject of frames) reject('unwind');
    };
  }

  async function boot(pcb, getEngine) {
    if (!crossOriginIsolated || typeof SharedArrayBuffer === 'undefined')
      throw Error(
        'KiCad needs browser isolation. Open this page directly in Chrome, allow service workers and refresh, or run the local Claude CAD server.',
      );
    if (typeof WebAssembly.Suspending !== 'function')
      throw Error('KiCad needs WebAssembly JSPI. Try a current desktop Chrome browser.');
    send('pcb-progress', 'Loading KiCad resources…');
    const bytes = async (file) => {
      const res = await fetch(file);
      if (!res.ok) throw Error('Missing ' + file);
      return new Uint8Array(await res.arrayBuffer());
    };
    const [{ module, scriptURL, icons }, settings, theme] = await Promise.all([
      getEngine(),
      bytes('Bench-01.kicad_pro'),
      bytes('bench.json'),
      document.fonts.load('12px Inter').catch(() => {}),
    ]);
    const canvas = document.createElement('canvas');
    canvas.id = 'canvas';
    canvas.style.cssText = 'width:100%;height:100%;display:block';
    // wx prevents the default mouse action. Restore keyboard focus to its
    // document after a click on the surrounding workbench toolbar.
    window.addEventListener('pointerdown', () => window.focus(), true);
    canvas.oncontextmenu = (e) => e.preventDefault();
    document.getElementById('main-window').append(canvas);
    // Two KiCad compute threads leave room for wx and background work in
    // the four prewarmed workers. Three editors can be live during review.
    if (navigator.hardwareConcurrency > 2)
      Object.defineProperty(navigator, 'hardwareConcurrency', { value: 2, configurable: true });
    let initializing = true;
    window.addEventListener(
      'pagehide',
      (e) => {
        if (!e.persisted) window.PThread?.terminateAllThreads();
      },
      { once: true },
    );
    Object.assign(window.Module, {
      preInit() {
        const pool = window.PThread.unusedWorkers;
        // An already-open parent tab may still have the old loader cached.
        // Drop its extra workers before they each instantiate the module.
        for (const worker of pool.splice(4)) worker.terminate();
        for (const worker of pool)
          worker.addEventListener('error', (event) => {
            if (!initializing) return;
            // Emscripten's default handler throws without settling the pool's
            // startup promise, so the caller otherwise sees only a timeout.
            event.preventDefault();
            event.stopImmediatePropagation();
            parent.postMessage(
              {
                type: 'pcb-error',
                retryable: true,
                message: 'A KiCad background worker failed to start.',
              },
              location.origin,
            );
          });
      },
      instantiateWasm(imports, receive) {
        WebAssembly.instantiate(module, imports)
          .then((instance) => {
            send('pcb-progress', 'Starting KiCad background workers…');
            receive(instance, module);
          })
          .catch(fail);
      },
      canvas,
      thisProgram: schematic ? '/usr/bin/eeschema' : '/usr/bin/pcbnew',
      arguments: [schematic ? '--frame=sch' : '--frame=pcb'],
      locateFile: (name) => new URL(name, location.href).href,
      preRun: [
        () => {
          installDisposal();
          const resources = '/workspace/build-wasm/sysroot/share/kicad/resources';
          const cfg = home + '/.config/kicad/kicad/10.0';
          for (const dir of [project, cfg, resources]) FS.mkdirTree(dir);
          FS.chdir(home);
          FS.mkdirTree(cfg + '/colors');
          FS.writeFile(cfg + '/colors/bench.json', theme);
          FS.writeFile(
            cfg + '/pcbnew.json',
            JSON.stringify({ appearance: { color_theme: 'bench' } }),
          );
          FS.writeFile(resources + '/images.tar.gz', icons);
          FS.writeFile(
            cfg + '/kicad_common.json',
            JSON.stringify({
              do_not_show_again: { update_check_prompt: true, data_collection_prompt: true },
            }),
          );
          for (const kind of ['sym', 'fp', 'design-block']) {
            FS.writeFile(
              cfg + '/' + kind + '-lib-table',
              '(' + kind.replace('-', '_') + '_lib_table\n  (version 7)\n)\n',
            );
          }
          // Start with the front legend readable. All layers remain available in Appearance.
          const layers = ((1n << 128n) - 1n) ^ (1n << 7n) ^ (1n << 33n) ^ (1n << 35n);
          FS.writeFile(
            project + '/Bench-01.kicad_prl',
            JSON.stringify({
              meta: { filename: 'Bench-01.kicad_prl', version: 5 },
              board: {
                opacity: { zones: 0.065 },
                visible_layers: layers.toString(16).match(/.{8}/g).join('_'),
              },
            }),
          );
          FS.writeFile(path, schematic ? pcb : compactModels(pcb));
          FS.writeFile(project + '/Bench-01.kicad_pro', settings);
        },
      ],
      print: (msg) => console.debug('[pcb]', msg),
      printErr: (msg) => console.warn('[pcb]', msg),
      onAbort: (reason) => fail('KiCad stopped. ' + reason),
      onRuntimeInitialized() {
        initializing = false;
        send('pcb-progress', schematic ? 'Starting schematic editor…' : 'Starting PCB editor…');
      },
    });
    send('pcb-progress', 'Starting KiCad WebAssembly…');
    const script = document.createElement('script');
    script.src = scriptURL;
    script.onerror = () => fail('Cannot load KiCad WebAssembly.');
    document.body.append(script);
    await waitFor(
      () =>
        Module.kicadOpenFile &&
        window.wxElementRegistry
          ?.findAll({ visible: true })
          .some((el) => /Frame$/.test(el.typeName) || el.name?.endsWith('Frame')),
    );
    send('pcb-progress', 'Opening ' + path.split('/').pop() + '…');
    await Module.kicadOpenFile(path);
    await waitFor(() => !Module.kicadOpenFileBusy?.() && document.title.includes('Bench-01'));
    ready = true;
    if (schematic)
      window.benchSheet = {
        whenIdle,
        snapshot() {
          if (
            Module.kicadCollabBusy() ||
            Module.kicadOpenFileBusy() ||
            window.wxElementRegistry
              .findAll({ visible: true })
              .some((el) => /Dialog$/.test(el.typeName))
          )
            throw Error('Finish the active schematic tool or dialog first.');
          const file = home + '/snapshot.kicad_sch';
          try {
            FS.unlink(file);
          } catch {}
          Module.kicadSaveSchematic(file);
          const source = FS.readFile(file, { encoding: 'utf8' });
          if (!source.startsWith('(kicad_sch')) throw Error('KiCad returned an empty sheet.');
          return { source, nets: JSON.parse(Module.kicadSheetNets()) };
        },
        fit: (rect) => fit(rect.map((n) => Math.round(n * 10000))),
      };
    window.kicadCollab = {
      ...window.kicadCollab,
      onSave: (file) => {
        if (file.endsWith('.kicad_pcb')) send('pcb-save');
      },
    };
    send('pcb-ready', document.title);
  }
  // Keep the overview fitted when Claude opens or closes. Once the user
  // pans or zooms, preserve that camera until they explicitly fit again.
  let overview, resizeTimer;
  function fit(rect) {
    Module.kicadCollabFitViewport(...rect);
    if (!Module.kicadCollabGetViewport) return;
    requestAnimationFrame(() => {
      overview = { rect, ...JSON.parse(Module.kicadCollabGetViewport()) };
    });
  }
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!overview || !innerWidth || !innerHeight) return;
      const { cx, cy, scale } = JSON.parse(Module.kicadCollabGetViewport());
      if (
        Math.abs(scale / overview.scale - 1) < 0.001 &&
        Math.hypot(cx - overview.cx, cy - overview.cy) * scale < 2
      )
        fit(overview.rect);
      else overview = null;
    }, 85);
  });
  let started = false;
  window.benchOpen = (source, getEngine) => {
    if (started) return;
    started = true;
    boot(source, getEngine).catch(fail);
  };
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin || e.source !== parent) return;
    const { type, message } = e.data || {};
    // A tab opened before the shared loader was deployed still posts this
    // message. Let it finish an in-progress design without a forced reload.
    if (type === 'bench-open' && !started) {
      import('../kicad-frame.js')
        .then(({ openKiCad }) => openKiCad(window.frameElement, message))
        .catch(fail);
    }
    if (type === 'bench-read') {
      try {
        send('pcb-result', snapshot(message === 'run'));
      } catch (err) {
        send('pcb-rejected', err.message);
      }
    }
    if (type === 'bench-geometry' && ready) {
      try {
        send('pcb-geometry', geometry());
      } catch (err) {
        send('pcb-rejected', err.message);
      }
    }
    if (type === 'bench-fit' && ready) {
      try {
        fit(message);
      } catch (err) {
        send('pcb-rejected', err.message);
      }
    }
  });
  send('pcb-init');
})();

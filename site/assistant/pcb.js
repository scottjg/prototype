import { syncedParts } from '../pcb-layout.mjs';
import { runLayout } from '../cad-runner.mjs';
import { planResize, drawResize, dimensions, freeSpace } from '../pcb-resize.mjs';
import { readPlacement, proposeMove, drawPlacement } from '../pcb-placement.mjs';
import { inputPins, proposeAddition, boardOnlyParts, proposeRemoval } from '../pcb-add.mjs';
import { readRouting, scriptRoute, drawRoute } from '../pcb-routing.mjs';
import { connectivity, renderCopper } from '../pcb-copper.mjs';
import { layoutFromFile } from '../pcb-editor.js';
import { describeLayout, viaLabel, viaCount } from './pcb-review.js';

const $ = (id) => document.getElementById(id);

// Keep live editor snapshots within this turn. Even within the turn,
// a manual edit invalidates any placement or copper read before it.
export function createPCBTools({ openPCB, previewOpen, propose, setSource, footprint }) {
  let placement, routing;

  async function open(signal) {
    if (previewOpen()) throw Error('Review the existing preview before changing PCB placement.');

    return openPCB(signal);
  }

  async function requirePlacement(signal) {
    const editor = await open(signal);
    if (
      !placement ||
      placement.editor !== editor ||
      editor.snapshot(false).source !== placement.source
    )
      throw Error('Read the current board with get_pcb_placement first.');

    return editor;
  }
  return {
    get_pcb_placement: read,
    read_pcb_routing: read,
    async resize_board({ args, status, signal }) {
      const editor = await requirePlacement(signal);
      const { draft } = footprint;
      const resize = planResize(placement, args, draft?.spec);
      const result = await layoutFromFile(placement.source, { edit: { resize }, signal });
      signal.throwIfAborted();
      if (editor.snapshot(false).source !== placement.source)
        throw Error('The board changed. Read it again.');
      const preview = readPlacement({ placement: () => result });
      if (result.unrouted > placement.report.unrouted)
        throw Error('Resize would break a connection.');
      const before = dimensions(resize.before),
        after = dimensions(resize.after);
      let fit, box, at;
      if (args.fit_draft) {
        const [l, t, r, b] = draft.spec.courtyard;
        const anchor = [resize.before[2] + 1 - l, (resize.after[1] + resize.after[3] - t - b) / 2];
        const proposal = proposeAddition(preview, { mode: 'unwired', at_mm: anchor }, draft.spec);
        fit = draft.spec.name;
        box = proposal.box;
        at = proposal.to;
      }
      $('moveTitle').textContent = 'Resize board';
      $('moveCoords').textContent =
        before.join(' × ') +
        ' → ' +
        after.join(' × ') +
        ' mm' +
        (resize.moves.length ? '\nMove ' + resize.moves.map((m) => m.ref).join(', ') : '') +
        (fit ? '\nSpace checked for ' + fit : '');
      $('moveWarning').textContent =
        'Dashed line shows the old outline. Orange shows the new board.' +
        (fit ? ' The shaded area shows where the draft fits. Place it separately.' : '') +
        (args.top_mm || args.bottom_mm ? ' Check the antenna and USB edge clearance.' : '') +
        ' Applying refills copper zones. Check enclosure fit.';
      $('routeCode').hidden = true;
      $('moveMap').setAttribute('aria-label', 'Original board dashed, proposed outline in orange');
      drawResize($('moveMap'), placement, preview, box);
      propose({ board: placement, resize, fit });
      status.textContent = 'Verified PCB · ' + after.join(' × ') + ' mm';
      return [
        {
          type: 'text',
          text: JSON.stringify({
            before_mm: before,
            after_mm: after,
            bounds: resize.after,
            unrouted: result.unrouted,
            moved: resize.moves.map((m) => m.ref),
            fit,
            possible_anchor_mm: at,
            status:
              'Preview only. Wait for approval. No new parts placed. Read placement again after applying.',
          }),
        },
      ];
    },
    async remove_pcb_part({ args, signal }) {
      const editor = await requirePlacement(signal);
      const proposal = proposeRemoval(placement, args);
      const { ref, removal } = proposal;
      const unrouted = await layoutFromFile(placement.source, {
        edit: { ref, removal },
        signal,
      });
      signal.throwIfAborted();
      if (editor.snapshot(false).source !== placement.source)
        throw Error('The board changed. Read it again.');
      if (unrouted > placement.report.unrouted) throw Error('Removal would break a connection.');
      $('moveTitle').textContent = 'Remove ' + ref;
      $('moveCoords').textContent =
        removal.remove.length -
        1 +
        ' copper items · ' +
        removal.pins.length +
        ' GPIOs released · ' +
        unrouted +
        ' unrouted';
      $('moveWarning').textContent =
        'Board-only addition. Applying refills zones. The schematic stays unchanged.';
      $('routeCode').hidden = true;
      propose(proposal);
      return [
        {
          type: 'text',
          text: JSON.stringify({
            ref,
            unrouted,
            status: 'Removal verified. Awaiting PCB approval.',
          }),
        },
      ];
    },
    async layout_schematic_parts({ args, status, signal }) {
      await requirePlacement(signal);
      const { editor: live, ...board } = placement;
      const layout = await runLayout({ board, args }, signal);
      status.textContent = 'Verifying placements and copper in KiCad…';
      const unrouted = await layoutFromFile(board.source, { edit: { layout }, signal });
      signal.throwIfAborted();
      if (live.snapshot(false).source !== board.source)
        throw Error('Board changed. Read the placement again.');
      if (unrouted > board.report.unrouted - layout.paths.length)
        throw Error('KiCad could not verify the requested routes. Try different anchors.');
      const report = describeLayout(board, layout, unrouted, status);
      propose({ board: placement, layout });
      return [{ type: 'text', text: JSON.stringify(report) }];
    },
    add_component: add,
    place_footprint: add,
    async render_pcb({ args, signal }) {
      const editor = await open(signal);
      await editor.whenIdle(signal);
      const live = readPlacement(editor);
      const ctx = readRouting(live, live.report.footprints[0].ref);
      return [
        {
          type: 'text',
          text: JSON.stringify({
            bounds: args.bounds || live.report.bounds,
            legend:
              'KiCad mm, front orange, back blue, plated pads brown, rings are vias. Inner pours hidden.',
          }),
        },
        renderCopper(ctx, args),
      ];
    },
    execute_pcb_script: routeCopper,
    check_pcb_routing: routeCopper,
    async move_component({ args, status, signal }) {
      await requirePlacement(signal);
      const move = proposeMove(placement, args);
      propose(move);
      const { ref, from, to, delta } = move;
      $('moveTitle').textContent = 'Move ' + ref;
      $('routeCode').hidden = true;
      $('moveWarning').textContent =
        'Tracks stay in place. Check routing and clearances after moving.';
      $('moveMap').setAttribute(
        'aria-label',
        'Original footprint dashed, proposed position in orange',
      );
      $('moveCoords').textContent = '(' + from.join(', ') + ') → (' + to.join(', ') + ') mm';
      drawPlacement($('moveMap'), move);
      status.textContent += ' · ' + ref;
      return [
        {
          type: 'text',
          text: JSON.stringify({
            ref,
            from,
            to,
            delta,
            status: 'Awaiting user approval. Tracks unchanged. DRC not run.',
          }),
        },
      ];
    },
  };

  async function read({ name, args, signal }) {
    const editor = await open(signal);
    const { draft } = footprint;
    await editor.whenIdle(signal);
    placement = readPlacement(editor);
    setSource(placement.source);
    placement.report.space = freeSpace(placement);
    if (draft)
      placement.report.generatedFootprint = {
        name: draft.spec.name,
        prefix: draft.spec.prefix,
        courtyard_mm: draft.spec.courtyard,
        body_mm: draft.spec.body,
        pads: draft.spec.pads.map((p) => p.number),
        tool: 'place_footprint',
      };
    placement.report.boardOnlyParts = boardOnlyParts(placement);
    placement.report.syncedParts = syncedParts(placement);
    placement.report.availableInputs = inputPins(placement).map(({ gpio, pad, module, pos }) => ({
      gpio,
      pad,
      module,
      pos,
    }));
    routing = name === 'read_pcb_routing' ? readRouting(placement, args.ref) : null;
    if (routing) {
      routing.report.connectivity = connectivity(
        routing,
        placement.source,
        routing.report.nets.map((n) => n.net),
      );
      routing.report.planes = routing.copper.zones.map((z) => z.net);
    }
    return [{ type: 'text', text: JSON.stringify(routing?.report || placement.report) }];
  }

  async function add({ name, args, status, signal }) {
    const editor = await requirePlacement(signal);
    const { draft } = footprint;
    const spec = name === 'place_footprint' ? draft?.spec : null;
    if (name === 'place_footprint' && (!spec || spec.name !== args.name))
      throw Error('Create the requested footprint first and use its exact name.');
    const proposal = proposeAddition(placement, args, spec);
    const { ref, to, addition } = proposal,
      { pin, copy_from } = addition;
    const unrouted = await layoutFromFile(placement.source, {
      edit: { ref, to, addition },
      signal,
    });
    signal.throwIfAborted();
    if (editor.snapshot(false).source !== placement.source)
      throw Error('PCB changed. Read it again.');
    if (unrouted > placement.report.unrouted)
      throw Error('New unrouted connections. Try another location or GPIO.');
    const wiring = pin
      ? 'GPIO ' + pin.gpio + ' (' + pin.module + '.' + pin.pad + ') to GND · active low'
      : addition.connections
          ?.map((c) => c.pad + ' → ' + c.ref + '.' + c.target_pad + ' (' + c.net + ')')
          .join(' · ') || 'Unwired · no pad nets';
    status.textContent = 'KiCad preview · ' + ref + ' · ' + unrouted + ' unrouted';
    $('moveTitle').textContent = 'Add ' + ref + ' from ' + (spec?.name || copy_from);
    $('moveCoords').textContent = wiring;
    $('moveWarning').textContent =
      'Anchor (' +
      to.join(', ') +
      ') mm. PCB only. ' +
      (pin ? 'Use an internal pull-up in firmware. ' : '') +
      'Schematic and firmware unchanged. Check DRC before fabrication.';
    $('routeCode').hidden = true;
    $('moveMap').setAttribute('aria-label', 'New footprint and any new signal copper in orange');
    drawPlacement($('moveMap'), proposal);
    propose(proposal);
    return [
      {
        type: 'text',
        text: JSON.stringify({
          ref,
          copy_from,
          to,
          wiring,
          unrouted,
          trace: addition.points,
          status:
            'Preview only. Awaiting approval. The schematic and firmware do not change. Run desktop DRC.',
        }),
      },
    ];
  }

  async function routeCopper({ name, args, status, signal }) {
    const editor = await open(signal);
    if (
      !routing ||
      routing.board !== placement ||
      placement.editor !== editor ||
      editor.snapshot(false).source !== placement.source
    )
      throw Error('Read the current copper with read_pcb_routing first.');
    const checkOnly = name === 'check_pcb_routing';
    if (checkOnly && !args.script) {
      const nets = args.nets || routing.report.nets.map((n) => n.net);
      if (!Array.isArray(nets) || nets.length > 32) throw Error('Check up to 32 nets.');
      return [
        {
          type: 'text',
          text: JSON.stringify({
            unrouted: placement.report.unrouted,
            groups: connectivity(routing, placement.source, nets),
          }),
        },
      ];
    }
    const proposal = await scriptRoute(routing, args.script, signal);
    if (proposal.layout) {
      const { layout } = proposal;
      status.textContent = 'Checking branches and vias in KiCad…';
      const verified = await layoutFromFile(placement.source, { edit: { layout }, signal });
      signal.throwIfAborted();
      if (editor.snapshot(false).source !== placement.source)
        throw Error('PCB changed. Read it again.');
      const nets = [...new Set(layout.paths.map((p) => p.net))],
        unrouted = verified.unrouted;
      const before = placement.report.unrouted;
      const report = {
        nets,
        before,
        unrouted,
        vias: viaCount(layout),
        clearance: 'Local geometry checks passed. Desktop DRC required.',
        connectivity: connectivity(routing, verified.source, nets),
        status: 'Checked in disposable KiCad. No edits or pending approval.',
      };
      if (!checkOnly) {
        if (unrouted >= before)
          throw Error(
            'No connectivity improvement after refill. Revise the script. ' +
              JSON.stringify(report),
          );
        describeLayout(placement, layout, unrouted, status);
        $('moveTitle').textContent = 'Route ' + nets.join(', ');
        const segments = layout.paths.reduce((n, p) => n + p.points.length - 1, 0);
        $('moveCoords').textContent =
          segments +
          ' segments · ' +
          viaLabel(report.vias) +
          ' · ' +
          before +
          ' → ' +
          unrouted +
          ' unrouted';
        $('routeCode').querySelector('summary').textContent = 'PCB script';
        $('routeScript').textContent = args.script;
        renderCopper(routing, { nets }, layout, $('moveMap'));
        report.status = 'Preview only. Awaiting approval.';
        propose(proposal);
      } else status.textContent = 'KiCad check · ' + before + ' → ' + unrouted + ' unrouted';
      return [
        { type: 'text', text: JSON.stringify(report) },
        renderCopper(routing, { nets, bounds: args.bounds }, layout),
      ];
    }
    if (checkOnly)
      throw Error(
        'Use check_pcb_routing for additive scripts. Use execute_pcb_script for reroute.',
      );

    const { id, ref, from, to, route } = proposal;
    status.textContent = 'Checking proposed copper in KiCad…';
    const unrouted = await layoutFromFile(placement.source, {
      edit: { id, ref, from, to, route },
      signal,
    });
    signal.throwIfAborted();
    if (editor.snapshot(false).source !== placement.source)
      throw Error('The PCB changed. Read the current routing again.');
    if (
      unrouted > placement.report.unrouted ||
      (!route.remove.length && unrouted >= placement.report.unrouted)
    )
      throw Error('KiCad still reports ' + unrouted + ' unrouted connections. Review the route.');
    status.textContent = 'KiCad preview · zones refilled · ' + unrouted + ' unrouted';
    $('routeCode').querySelector('summary').textContent = 'PCB script';
    $('moveTitle').textContent = id
      ? 'Move ' + ref + ' + reroute'
      : (route.remove.length ? 'Reroute ' : 'Route ') + route.net;
    $('moveCoords').textContent =
      route.net +
      ' · F.Cu · ' +
      (route.points.length - 1) +
      (route.points.length === 2 ? ' segment · ' : ' segments · ') +
      route.length.toFixed(2) +
      ' mm';
    $('moveWarning').textContent =
      (id ? '(' + from.join(', ') + ') → (' + to.join(', ') + ') mm. ' : '') +
      'Dashed lines show the old route. Applying also refills copper zones.';
    $('routeCode').hidden = false;
    $('routeCode').open = false;
    $('routeScript').textContent = args.script;
    $('moveMap').setAttribute('aria-label', 'Old route dashed, proposed trace in orange');
    drawRoute($('moveMap'), proposal);
    propose(proposal);
    return [
      {
        type: 'text',
        text: JSON.stringify({
          ref,
          from,
          to,
          net: route.net,
          points: route.points,
          width: route.width,
          unrouted,
          status:
            'Checked after zone refill in isolated KiCad. Applying will also refill zones. Awaiting user approval. Desktop DRC still required.',
        }),
      },
    ];
  }
}

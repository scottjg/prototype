import { drawLayout } from '../pcb-layout.mjs';
import { runLayout } from '../cad-runner.mjs';
import { readPlacement } from '../pcb-placement.mjs';
import { dimensions } from '../pcb-resize.mjs';

const $ = (id) => document.getElementById(id);

export const viaCount = (layout) =>
  layout.paths.reduce((total, path) => total + (path.vias?.length || 0), 0);
export const viaLabel = (n) => n + (n === 1 ? ' via' : ' vias');

export function describeLayout(board, layout, unrouted, status, synced = false) {
  const { moves, paths, blocked } = layout;
  const vias = viaCount(layout);
  const back = paths.filter((p) => p.layers?.includes('B.Cu')).map((p) => p.net);
  status.textContent = 'KiCad preview · ' + unrouted + ' unrouted';
  $('moveTitle').textContent = 'Layout schematic parts';
  $('moveCoords').textContent =
    moves.length +
    ' moves · ' +
    paths.length +
    ' routes · ' +
    viaLabel(vias) +
    ' · ' +
    board.report.unrouted +
    ' → ' +
    unrouted +
    ' unrouted';
  $('moveWarning').textContent =
    (blocked.length
      ? 'Skipped ' +
        blocked.join(', ') +
        '. Use read_pcb_routing and a PCB script to finish branches and supply taps after applying. '
      : '') +
    (back.length
      ? 'Orange = front, blue = back, rings = vias. '
      : 'Orange shows new front copper. ') +
    (synced ? '' : 'Applying refills zones. ') +
    'Check desktop DRC.';
  $('routeCode').hidden = false;
  $('routeCode').open = false;
  $('routeCode').querySelector('summary').textContent = 'Moves, traces and vias';
  $('routeScript').textContent = [
    ...moves.map((m) => m.ref + ' → (' + m.to.join(', ') + ') mm'),
    ...paths.flatMap((p) => [
      p.net +
        ' · ' +
        p.length.toFixed(2) +
        ' mm · ' +
        [...new Set(p.layers || ['F.Cu'])].join(' + '),
      ...(p.vias || []).map(
        (v) =>
          '  Via (' + v.pos.join(', ') + ') mm · Ø' + v.diameter + ' / ' + v.drill + ' mm drill',
      ),
    ]),
  ].join('\n');
  $('moveMap').setAttribute('aria-label', 'Proposed group placement and signal tracks');
  drawLayout($('moveMap'), layout);
  return {
    moves: moves.map(({ ref, to }) => ({ ref, to })),
    routed: paths.map((p) => p.net),
    back,
    vias,
    blocked,
    unrouted,
    status: 'KiCad preview only, awaiting approval. Do not claim blocked signals are routed.',
  };
}

export async function preparePCB(sheet, mode, status, signal) {
  const sync = await sheet().prepareSync(signal, (message) => {
    status.textContent = message;
  });
  try {
    let layout, board;
    if (sync.added.length && mode !== 'sync') {
      status.textContent = 'Placing parts and checking routes…';
      const { editor, ...placement } = readPlacement(sync.editor);
      board = placement;
      layout = await runLayout({ board, args: { route: mode !== 'place' } }, signal);
      signal.throwIfAborted();
      await editor.translate({ layout, source: board.source });
    }
    signal.throwIfAborted();
    const unrouted = sync.showPreview();
    const report = {
      changes: sync.changes,
      unrouted,
      status: 'PCB update preview only. Waiting for approval.',
    };
    if (layout) {
      if (unrouted > sync.unrouted - layout.paths.length)
        throw Error('KiCad could not verify the new routes.');
      Object.assign(report, describeLayout(board, layout, unrouted, status, true));
      $('moveTitle').textContent = 'Update PCB · ' + sync.added.length + ' new parts';
      $('routeCode').querySelector('summary').textContent = 'PCB changes and layout';
      $('routeScript').textContent =
        sync.changes.join('\n') + '\n\n' + $('routeScript').textContent;
    } else {
      status.textContent = 'Verified PCB update in KiCad';
      $('moveTitle').textContent = 'Update PCB from schematic';
      $('moveCoords').textContent = sync.changes.join('\n') + '\n' + unrouted + ' unrouted';
      $('moveWarning').textContent = sync.added.length
        ? 'New footprints are staged outside the board.'
        : '';
      $('routeCode').hidden = true;
    }
    $('moveWarning').textContent += ' Applying replaces the PCB and resets its undo history.';

    return { proposal: { sync, layout, unrouted }, report };
  } catch (err) {
    sync.finish(false);
    throw err;
  }
}

export async function applyPCB(proposal, openPCB, isCurrent) {
  if (proposal.sync) {
    proposal.sync.finish(true);

    const { layout, unrouted } = proposal;
    return (
      'Updated PCB from schematic. ' +
      (layout
        ? layout.moves.length +
          ' moves, ' +
          layout.paths.length +
          ' routes, ' +
          viaLabel(viaCount(layout)) +
          '. '
        : '') +
      unrouted +
      ' unrouted. Run desktop DRC.'
    );
  }
  const editor = await openPCB();
  if (editor !== proposal.board.editor || !isCurrent())
    throw Error('The PCB session changed. Ask for a fresh preview.');
  const { ref, id, from, to, route, addition, removal, layout, modelEdit, resize } = proposal;
  const unrouted = await editor.translate({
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
    source: proposal.board.source,
  });

  if (resize) {
    return (
      'Resized the PCB to ' +
      dimensions(resize.after).join(' × ') +
      ' mm. Refilled zones · ' +
      unrouted +
      ' unrouted. ' +
      (proposal.fit
        ? 'Verified space for ' + proposal.fit + '. The footprint is still a draft. '
        : '') +
      'Run desktop DRC before fabrication.'
    );
  }
  if (removal) {
    return (
      'Removed ' +
      ref +
      ' and its dedicated routes from the PCB. ' +
      unrouted +
      ' unrouted. Schematic unchanged.'
    );
  }
  if (modelEdit) {
    return 'Updated ' + ref + ' in KiCad. Open Simulator to test the new model.';
  }
  if (layout) {
    const what = layout.additive
      ? layout.paths.reduce((n, p) => n + p.points.length - 1, 0) + ' new segments'
      : layout.moves.length + ' moves and ' + layout.paths.length + ' new routes';
    return (
      'Applied ' +
      what +
      ' with ' +
      viaLabel(viaCount(layout)) +
      ' in KiCad. ' +
      unrouted +
      ' unrouted after zone refill.' +
      (layout.blocked.length ? ' Skipped ' + layout.blocked.join(', ') + '.' : '') +
      ' Undo twice to revert. Run desktop DRC.'
    );
  }
  const changes = [
    addition &&
      'Added ' +
        ref +
        (addition.pin
          ? ' on GPIO ' + addition.pin.gpio
          : addition.connections
            ? ' with ' + addition.connections.length + ' pad assignments'
            : ' without connections'),
    id && 'Moved ' + ref + ' to (' + to.join(', ') + ') mm',
    route && 'Rerouted ' + route.net,
  ].filter(Boolean);
  const next = addition
    ? 'Zones refilled. Undo twice to revert. Schematic and firmware unchanged.'
    : route
      ? 'Zones refilled. Undo twice to revert the refill and routing edit. Run desktop DRC before fabrication.'
      : 'Use KiCad Undo to revert.';
  return (
    changes.join(' · ') +
    ' in KiCad. ' +
    unrouted +
    ' unrouted connection' +
    (unrouted === 1 ? '' : 's') +
    '. ' +
    next
  );
}

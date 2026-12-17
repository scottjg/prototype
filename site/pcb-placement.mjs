// Only compact, numeric placement data crosses the Claude tool boundary.
// KiCad coordinates are absolute mm. The footprint origin can differ from its center.
const round = (n) => Math.round(n * 1e6) / 1e6;
export function readPlacement(editor) {
  const { source, geometry, unrouted, outlineClosed } = editor.placement();
  const outline = geometry.find((r) => r.$ === 'board')?.outline;
  if (!outlineClosed || outline?.length !== 1)
    throw Error('Placement needs a single closed board outline.');
  const { outline: ring, holes = [] } = outline[0];
  const footprints = geometry
    .filter((f) => f.$ === 'footprint')
    .map(({ id, ref, pos, angle, bbox, locked, side, value, footprint }) => ({
      id,
      ref,
      pos,
      angle,
      bbox,
      locked,
      side,
      value,
      footprint,
    }));
  const xs = ring.map((p) => p[0]),
    ys = ring.map((p) => p[1]);
  const bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  return {
    editor,
    source,
    ring,
    holes,
    geometry,
    report: {
      unrouted,
      bounds,
      footprints,
      units:
        'Absolute KiCad mm. X right, Y down. pos is the footprint anchor. Boxes are [left,top,right,bottom].',
    },
  };
}

export function inside([x, y], ring) {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = ring[i],
      [c, d] = ring[j];
    if (b > y !== d > y && x < ((c - a) * (y - b)) / (d - b) + a) hit = !hit;
  }
  return hit;
}

export function proposeMove(board, { ref, dx_mm: dx, dy_mm: dy }) {
  if (!board) throw Error('Read get_pcb_placement before moving a footprint.');
  if (![dx, dy].every(Number.isFinite)) throw Error('Specify numerical dx_mm and dy_mm.');
  const matches = board.report.footprints.filter((f) => f.ref === ref);
  if (matches.length !== 1) throw Error('Expected one footprint for this reference.');
  const { id, pos: from, bbox, locked, side } = matches[0];
  if (locked) throw Error(ref + ' is locked in KiCad.');
  const shifted = (p) => p.map((n, i) => round(n + (i % 2 ? dy : dx)));
  const to = shifted(from),
    box = shifted(bbox);
  if (to.every((n, i) => n === from[i])) throw Error('The proposed position is unchanged.');
  const [l, t, r, b] = box;
  for (const point of [to, [l, t], [r, t], [l, b], [r, b]]) {
    if (!inside(point, board.ring) || board.holes.some((h) => inside(point, h)))
      throw Error('Proposed footprint extends outside the board or into a cutout.');
  }
  const overlaps = board.report.footprints.filter(
    (f) =>
      f.id !== id &&
      f.side === side &&
      f.bbox[0] < r &&
      f.bbox[2] > l &&
      f.bbox[1] < b &&
      f.bbox[3] > t,
  );
  if (overlaps.length)
    throw Error(
      'Proposed footprint bounds overlap ' +
        overlaps.map((f) => f.ref).join(', ') +
        '. Choose a different position.',
    );
  return { board, box, bbox, id, ref, from, to, delta: [round(dx), round(dy)] };
}

// Preview the live outline and footprint bounds without modifying KiCad's undo stack.
export function drawPlacement(canvas, { board, box, bbox, id, addition }) {
  const ctx = canvas.getContext('2d'),
    [x, y, x2, y2] = board.report.bounds;
  const scale = Math.min((canvas.width - 20) / (x2 - x), (canvas.height - 20) / (y2 - y));
  ctx.resetTransform();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(scale, scale);
  ctx.translate(-(x + x2) / 2, -(y + y2) / 2);
  ctx.beginPath();
  for (const ring of [board.ring, ...board.holes]) {
    ctx.moveTo(...ring[0]);
    for (const p of ring.slice(1)) ctx.lineTo(...p);
    ctx.closePath();
  }
  ctx.fillStyle = '#ebe9df';
  ctx.fill('evenodd');
  ctx.strokeStyle = '#99958b';
  ctx.lineWidth = 1.5 / scale;
  ctx.stroke();
  function rect([l, t, r, b]) {
    ctx.beginPath();
    ctx.rect(l, t, r - l, b - t);
  }
  ctx.fillStyle = '#c5c4b9';
  for (const fp of board.report.footprints)
    if (fp.id !== id) {
      rect(fp.bbox);
      ctx.fill();
    }
  if (bbox) {
    rect(bbox);
    ctx.strokeStyle = '#56544e';
    ctx.lineWidth = 2.5 / scale;
    ctx.setLineDash([5 / scale, 4 / scale]);
    ctx.stroke();
  }
  ctx.setLineDash([]);
  rect(box);
  ctx.fillStyle = '#d9775777';
  ctx.fill();
  ctx.strokeStyle = '#aa4526';
  ctx.stroke();
  for (const { start, end } of addition?.routes || []) {
    ctx.beginPath();
    ctx.lineWidth = 3 / scale;
    ctx.moveTo(...start);
    ctx.lineTo(...end);
    ctx.stroke();
  }
  if (addition?.points) {
    ctx.beginPath();
    ctx.lineWidth = 3 / scale;
    for (const point of addition.points) ctx.lineTo(...point);
    ctx.stroke();
  }
}

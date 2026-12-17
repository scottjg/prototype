// Report the board as installed. Coordinates in CAD are right, front, up.
// There are deliberately no shell dimensions or design rules here.
export function boardGeometry(data, bounds, shunt, side) {
  const round = (v) => +v.toFixed(4);
  const local = (point) => point.map((x, i) => round(x - data.origin[i]));
  const outline = data.geometry[0].outline[0].outline.map(local);
  const holes = data.geometry
    .filter((f) => f.$ === 'footprint' && f.footprint.startsWith('MountingHole:'))
    .sort((a, b) => a.ref.localeCompare(b.ref))
    .map((f) => {
      const pad = f.pads.find((p) => p.hole);
      if (!pad) throw Error('Missing mounting drill at ' + f.ref);
      const [x, y] = pad.pos;
      const diameter = round(
        2 * Math.max(...pad.hole[0].outline.map(([u, v]) => Math.hypot(u - x, v - y))),
      );
      return { ref: f.ref, center: local(pad.pos), diameter };
    });
  const boxes = {},
    anchors = { board: data.size.map((n) => n / 2) };
  for (const [ref, b] of Object.entries({ ...bounds, ...(side === 'open' ? {} : { shunt }) })) {
    if (b.isEmpty() || holes.some((h) => h.ref === ref)) continue;
    boxes[ref] = [b.min, b.max].map((v) => [v.x, v.z, v.y].map(round));
    anchors[ref] = [(b.min.x + b.max.x) / 2, (b.min.z + b.max.z) / 2].map(round);
  }
  for (const key of Object.keys(data.controls)) anchors[key] = data.controls[key].center.map(round);
  for (const h of holes) anchors[h.ref] = h.center;
  return {
    size: data.size,
    thickness: data.thickness,
    outline,
    anchors,
    holes,
    boxes,
    shuntPosition: side,
  };
}

// Intersect the switch axis with the actual mesh. Bounding boxes alone
// would treat a lid with a through-hole as a solid cover over the switch.
function spanAt({ vertices: v, indices, min, max }, x, y) {
  if (x < min[0] || x > max[0] || y < min[1] || y > max[1]) return;
  y = -y; // cad-worker mirrors Y for the Three.js mesh.
  let low = Infinity,
    high = -Infinity;
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i],
      b = 3 * indices[i + 1],
      c = 3 * indices[i + 2];
    const dx = x - v[a],
      dy = y - v[a + 1],
      ux = v[b] - v[a],
      uy = v[b + 1] - v[a + 1],
      vx = v[c] - v[a],
      vy = v[c + 1] - v[a + 1];
    const det = ux * vy - uy * vx;
    if (Math.abs(det) < 1e-10) continue;
    const u = (dx * vy - dy * vx) / det,
      w = (ux * dy - uy * dx) / det;
    if (u < -1e-6 || w < -1e-6 || u + w > 1.000001) continue;
    const z = v[a] + u * (v[b + 2] - v[a]) + w * (v[c + 2] - v[a]);
    low = Math.min(low, z);
    high = Math.max(high, z);
  }
  if (high >= low) return { low, high };
}

export function caseButtons({ solids, checks }, controls, { boxes }) {
  const hits = [];
  for (const [ref, { center, kind }] of Object.entries(controls)) {
    if (kind !== 'button' || !boxes[ref]) continue;
    const [min, max] = boxes[ref],
      top = max[2];
    const above = [];
    for (const [name, solid] of Object.entries(solids)) {
      const span = spanAt(solid, ...center);
      if (span && span.high > top + 0.001) above.push({ name, ...span });
    }
    // An exposed switch is directly accessible through a cutout.
    if (!above.length) {
      hits.push({ ref, part: null, height: top });
      continue;
    }
    if (above.length !== 1) continue;
    const { name, low, high } = above[0],
      solid = solids[name];
    // Match a separate, close-fitting cap by geometry regardless of its name.
    if (low < top - 0.001 || low - top > 1.5) continue;
    if ([0, 1].some((i) => solid.max[i] - solid.min[i] > 2.5 * (max[i] - min[i]))) continue;
    if (
      checks.some(
        (c) => c.overlap > 0.001 && (c.part === name || (c.kind === 'part' && c.target === name)),
      )
    )
      continue;
    hits.push({ ref, part: name, height: high });
  }
  // One solid spanning two switches cannot move them independently.
  return hits.filter(
    (hit) => !hit.part || !hits.some((other) => other !== hit && other.part === hit.part),
  );
}

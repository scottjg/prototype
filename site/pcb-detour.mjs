// When both direct bends are blocked, try a short front-layer detour.
// Use a local Manhattan grid aligned to the two pad centers. This search
// is approximate. The normal exact segment validator decides acceptance.
export function detour(board, parts, copper, net, start, end, straight) {
  const grid = routingGrid(board, start, end);
  if (!grid) return;
  const { mask, index, point, w, n, block, obstacle } = grid;
  const [l, t, r, b] = board.report.bounds;
  for (const part of parts)
    for (const pad of part.pads)
      if (pad.net !== net)
        for (const shape of pad.polygons.F || []) {
          const xs = shape.outline.map((p) => p[0]),
            ys = shape.outline.map((p) => p[1]);
          block(
            Math.min(...xs) - 0.305,
            Math.min(...ys) - 0.305,
            Math.max(...xs) + 0.305,
            Math.max(...ys) + 0.305,
          );
        }
  for (const via of copper.vias) obstacle(via.pos, via.pos, 0.32 + via.diameter / 2);
  for (const tr of copper.tracks)
    if (tr.layer === 'F.Cu') obstacle(tr.start, tr.end, 0.32 + tr.width / 2);
  for (const ring of [board.ring, ...board.holes, ...copper.keepouts])
    ring.forEach((p, i) => obstacle(p, ring[(i + 1) % ring.length], 0.42));
  const s = index(start),
    goal = index(end);
  if (mask[s] || mask[goal]) return;
  const depths = new Uint16Array(n),
    turns = new Uint16Array(n);
  const parent = new Int32Array(n).fill(-1),
    queue = new Int32Array(n);
  let head = 0,
    tail = 0;
  queue[tail++] = s;
  parent[s] = s;
  const directions = [1, -1, w, -w];
  while (head < tail && parent[goal] === -1) {
    const i = queue[head++];
    for (const dir of directions) {
      const next = i + dir;
      if (
        next < 0 ||
        next >= n ||
        mask[next] ||
        (dir === 1 && next % w === 0) ||
        (dir === -1 && i % w === 0)
      )
        continue;
      const cost = turns[i] + (i !== s && i - parent[i] !== dir ? 1 : 0);
      if (parent[next] !== -1) {
        // Prefer fewer corners among equally short paths in this wave.
        if (straight && depths[next] === depths[i] + 1 && cost < turns[next]) {
          parent[next] = i;
          turns[next] = cost;
        }
        continue;
      }
      const [u, v] = point(next);
      if (u <= l + 0.4 || u >= r - 0.4 || v <= t + 0.4 || v >= b - 0.4) continue;
      depths[next] = depths[i] + 1;
      turns[next] = cost;
      parent[next] = i;
      queue[tail++] = next;
    }
  }
  if (parent[goal] === -1) return;
  const path = [end];
  for (let i = goal; parent[i] !== s; i = parent[i]) {
    const p = parent[i];
    if (i - p !== p - parent[p]) path.push(point(p));
  }
  return [...path, start].reverse();
}

// Fit both pad centers to the grid without snapping either endpoint.
export function routingGrid(board, start, end, pitch = 0.2, marginMM = 6, limit = 50000) {
  const axis = (a, b) => {
    const span = Math.abs(a - b);
    const step = span ? span / Math.max(1, Math.round(span / pitch)) : pitch;
    const margin = Math.ceil(marginMM / step);
    return {
      base: Math.min(a, b) - margin * step,
      step,
      count: 1 + 2 * margin + Math.round(span / step),
    };
  };
  const x = axis(start[0], end[0]),
    y = axis(start[1], end[1]);
  const w = x.count,
    h = y.count,
    n = w * h;
  if (x.step < 0.08 || y.step < 0.08 || n > limit) return;
  const mask = new Uint8Array(n);
  let flag = 1;
  const index = (p) =>
    Math.round((p[0] - x.base) / x.step) + w * Math.round((p[1] - y.base) / y.step);
  const point = (i) => [x.base + (i % w) * x.step, y.base + Math.floor(i / w) * y.step];
  function block(left, top, right, bottom, test) {
    const x0 = Math.max(0, Math.ceil((left - x.base) / x.step)),
      x1 = Math.min(w - 1, Math.floor((right - x.base) / x.step));
    const y0 = Math.max(0, Math.ceil((top - y.base) / y.step)),
      y1 = Math.min(h - 1, Math.floor((bottom - y.base) / y.step));
    if (x0 > x1 || y0 > y1) return;
    for (let j = y0; j <= y1; j++)
      for (let i = x0; i <= x1; i++)
        if (!test || test(x.base + i * x.step, y.base + j * y.step)) mask[j * w + i] |= flag;
  }
  function obstacle([a, b], [c, d], radius) {
    const dx = c - a,
      dy = d - b,
      len = dx * dx + dy * dy || 1;
    block(
      Math.min(a, c) - radius,
      Math.min(b, d) - radius,
      Math.max(a, c) + radius,
      Math.max(b, d) + radius,
      (u, v) => {
        const k = Math.max(0, Math.min(1, ((u - a) * dx + (v - b) * dy) / len));
        return (u - a - k * dx) ** 2 + (v - b - k * dy) ** 2 <= radius * radius;
      },
    );
  }
  return {
    mask,
    index,
    point,
    w,
    h,
    n,
    block,
    obstacle,
    x,
    y,
    mark(bits) {
      flag = bits;
    },
  };
}

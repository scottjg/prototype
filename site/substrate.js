// KiCad gives us the finished shapes in absolute board millimetres. Build
// actual cut walls through the laminate, then paint both outer copper and
// legend layers into a single texture. Nothing here assumes a GPIO or ref.
function layers(records) {
  const board = records.find((r) => r.$ === 'board');
  if (board?.units !== 'mm' || board.outline.length !== 1)
    throw Error('The 3D view needs one closed board outline.');
  const pads = [],
    drills = [],
    tracks = [],
    drawings = [],
    zones = [];
  for (const r of records) {
    if (r.$ === 'footprint') {
      drawings.push(...r.drawings);
      for (const pad of r.pads) {
        if (pad.type !== 'npth') pads.push(pad);
        for (const polygon of pad.hole || []) drills.push(polygon.outline);
      }
    } else if (r.$ === 'drawing') drawings.push(r.item);
    else if (r.$ === 'zone') zones.push(r);
    else if (r.$ === 'tracks')
      for (const track of r.items) {
        tracks.push(track);
        if (track.via && track.drill > 0) {
          const [x, y] = track.via,
            d = track.drill / 2;
          drills.push(
            Array.from({ length: 20 }, (_, i) => {
              const a = (i * Math.PI) / 10;
              return [x + d * Math.cos(a), y + d * Math.sin(a)];
            }),
          );
        }
      }
  }
  return { edge: board.outline[0], pads, drills, tracks, drawings, zones };
}

function paint(ctx, side, { pads, tracks, drawings, zones }) {
  const copper = side + '.Cu';
  function path(points) {
    ctx.moveTo(...points[0]);
    for (let i = 1; i < points.length; i++) ctx.lineTo(...points[i]);
    ctx.closePath();
  }
  function fill(polygons) {
    for (const poly of polygons) {
      ctx.beginPath();
      path(poly.outline);
      for (const hole of poly.holes || []) path(hole);
      ctx.fill('evenodd');
    }
  }
  ctx.lineCap = 'round';
  // Approximate green mask over copper. KiCad supplies the stored zone
  // fills, so the editor's refill command also updates the preview.
  ctx.fillStyle = ctx.strokeStyle = '#307b59';
  for (const zone of zones) if (zone.layer === copper) fill([zone.polygon]);
  for (const track of tracks) {
    if (track.via) {
      ctx.beginPath();
      ctx.arc(...track.via, track.diameter / 2, 0, Math.PI * 2);
      ctx.fill();
    } else if (track.layer === copper) {
      if (track.polygons) fill(track.polygons);
      else {
        ctx.beginPath();
        ctx.lineWidth = track.width;
        ctx.moveTo(...track.start);
        ctx.lineTo(...track.end);
        ctx.stroke();
      }
    }
  }
  ctx.fillStyle = '#f6f7eb';
  for (const item of drawings) if (item.layer === side + '.SilkS') fill(item.polygons);
  ctx.fillStyle = '#deb267';
  for (const pad of pads) fill(pad.polygons[side] || []);
}

function artwork(T, { size: [width, height], origin: [x, y] }, layout) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(40, Math.floor(4096 / Math.max(width, height * 2)));
  canvas.width = width * scale;
  canvas.height = height * scale * 2;
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#165439';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const [i, side] of ['F', 'B'].entries()) {
    ctx.save();
    ctx.scale(scale, scale);
    ctx.translate(-x, i * height - y);
    ctx.beginPath();
    ctx.rect(x, y, width, height);
    ctx.clip();
    paint(ctx, side, layout);
    ctx.restore();
  }
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

export function buildSubstrate(T, revision) {
  const {
    origin: [x, y],
    size: [width, height],
    thickness,
  } = revision;
  const layout = layers(revision.geometry);
  // The extrusion is built in XY (+Z up), then rotated to Three's Y-up
  // space. Wind the outside clockwise and every inside wall the other way.
  function ring(points, outside = false) {
    const loop = points.map(([u, v]) => new T.Vector2(u - x, y - v));
    if (T.ShapeUtils.isClockWise(loop) !== outside) loop.reverse();
    return loop;
  }
  const shape = new T.Shape(ring(layout.edge.outline, true));
  const holes = [...(layout.edge.holes || []), ...layout.drills];
  if (holes.length > 2000) throw Error('Too many holes for the 3D preview.');
  for (const loop of holes) shape.holes.push(new T.Path(ring(loop)));
  const geometry = new T.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  const { position, uv } = geometry.attributes;
  for (let i = 0; i < position.count; i++) {
    const top = position.getZ(i) > 0;
    uv.setXY(i, position.getX(i) / width, (top ? 1 : 0.5) + position.getY(i) / (height * 2));
  }
  geometry.rotateX(-Math.PI / 2);
  const faces = new T.MeshStandardMaterial({
    map: artwork(T, revision, layout),
    metalness: 0.09,
    roughness: 0.56,
  });
  const sides = new T.MeshStandardMaterial({ color: 0x294635, roughness: 0.86 });
  const board = new T.Mesh(geometry, [faces, sides]);
  board.receiveShadow = true;
  return board;
}

export function disposeSubstrate(board) {
  board.geometry.dispose();
  for (const mat of board.material) {
    mat.map?.dispose();
    mat.dispose();
  }
}

// Top-view inspection with all emitters on, before the PCB is edited.
export function previewModel(canvas, spec) {
  const ctx = canvas.getContext('2d'),
    [w, d] = spec.body;
  const scale = Math.min((canvas.width - 20) / w, (canvas.height - 20) / d);
  ctx.resetTransform();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(scale, scale);
  const top = (s) => s.pos[2] + s.size[2] / 2;
  for (const s of spec.model.shapes.slice().sort((a, b) => top(a) - top(b))) {
    ctx.fillStyle = s.lit || s.base;
    ctx.beginPath();
    if (s.polygon) {
      ctx.moveTo(...s.polygon[0]);
      for (const p of s.polygon.slice(1)) ctx.lineTo(...p);
      ctx.closePath();
    } else {
      const [x, y] = s.pos,
        [w, d] = s.size;
      ctx.roundRect(x - w / 2, y - d / 2, w, d, s.radius);
    }
    ctx.fill();
  }
}

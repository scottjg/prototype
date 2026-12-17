const $ = (id) => document.getElementById(id);
const fmt = (n) => String(+n.toFixed(5));
const size = (w, d) => fmt(w) + ' × ' + fmt(d);
function save({ library, spec }) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([library], { type: 'text/plain' }));
  link.download = spec.name + '.kicad_mod';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function footprintCard(card, draft) {
  const title = document.createElement('strong');
  title.textContent = draft.spec.name + '.kicad_mod';
  card.append(title);
  for (const [label, action] of [
    ['Review footprint', reviewFootprint],
    ['Download', save],
  ]) {
    const btn = document.createElement('button');
    btn.className = 'quiet';
    btn.textContent = label;
    btn.onclick = () => action(draft);
    card.append(btn);
  }
}

export function reviewFootprint(draft) {
  const {
    name,
    page,
    body: [w, d, h],
    courtyard: [l, t, r, b],
    pads,
    evidence,
  } = draft.spec;
  $('fpTitle').textContent = name;
  $('fpSource').textContent = (draft.filename || 'Drawing') + ' · page ' + page;
  $('fpBody').textContent =
    'Body ' +
    size(w, d) +
    ' · ' +
    (h ? fmt(h) + ' high' : 'unknown height') +
    '\nCourtyard ' +
    size(r - l, b - t) +
    ' · ' +
    pads.length +
    ' pads\nOrigin at body center · +Y down';
  const lands = pads.filter((p) => p.number);
  if (lands.length === 2) {
    const [a, b] = lands;
    $('fpBody').textContent +=
      '\nPad centers ' + fmt(Math.hypot(a.x - b.x, a.y - b.y)) + ' mm apart';
  }
  $('fpEvidence').textContent = evidence;
  $('fpSave').onclick = () => save(draft);
  $('fpPads').replaceChildren();
  for (const p of pads) {
    const row = $('fpPads').insertRow();
    for (const value of [
      p.number || 'NPTH',
      fmt(p.x) + ', ' + fmt(p.y),
      size(p.w, p.h),
      p.drill ? 'Ø' + fmt(p.drill) : 'SMD',
    ])
      row.insertCell().textContent = value;
    row.cells[2].append(document.createElement('br'), p.shape);
  }
  draw($('fpDrawing'), draft.spec);
  $('footprintDialog').showModal();
}

function draw(canvas, { body: [w, d], courtyard: [l, t, r, b], pads }) {
  const ctx = canvas.getContext('2d');
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  ctx.clearRect(0, 0, 480, 410);
  const s = Math.min(330 / (r - l), 268 / (b - t)),
    x = (v) => 220 + (v - (r + l) / 2) * s,
    y = (v) => 184 + (v - (b + t) / 2) * s;
  const line = (a, b, c, d) => {
    ctx.beginPath();
    ctx.moveTo(a, b);
    ctx.lineTo(c, d);
    ctx.stroke();
  };
  ctx.strokeStyle = '#94679d';
  ctx.lineWidth = 1.5;
  ctx.setLineDash([5, 4]);
  ctx.strokeRect(x(l), y(t), (r - l) * s, (b - t) * s);
  ctx.setLineDash([]);
  ctx.strokeStyle = '#43443c';
  ctx.fillStyle = '#eae8df';
  ctx.fillRect(x(-w / 2), y(-d / 2), w * s, d * s);
  ctx.strokeRect(x(-w / 2), y(-d / 2), w * s, d * s);
  ctx.strokeStyle = '#828378';
  ctx.lineWidth = 1;
  line(x(0) - 6, y(0), x(0) + 6, y(0));
  line(x(0), y(0) - 6, x(0), y(0) + 6);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const p of pads) {
    const a = x(p.x),
      b = y(p.y),
      u = p.w * s,
      v = p.h * s;
    const rad = Math.min(u, v) * (p.shape === 'rect' ? 0 : p.shape === 'roundrect' ? 0.25 : 0.5);
    ctx.beginPath();
    ctx.roundRect(a - u / 2, b - v / 2, u, v, rad);
    ctx.fillStyle = p.number === '1' ? '#bb4c29' : '#d8915f';
    ctx.fill();
    if (p.drill) {
      ctx.beginPath();
      ctx.arc(a, b, (s * p.drill) / 2, 0, 2 * Math.PI);
      ctx.fillStyle = '#fffdf7';
      ctx.fill();
      ctx.stroke();
    }
    const font = Math.min(15, v * 0.65, u / (p.number.length || 1));
    if (font >= 7) {
      ctx.font = 'bold ' + font + 'px sans-serif';
      ctx.fillStyle = p.number === '1' && !p.drill ? 'white' : '#24180f';
      ctx.fillText(p.number, a, b);
    }
  }
  function dimension(start, end, offset, label) {
    line(start, offset, end, offset);
    for (const a of [start, end]) line(a, offset - 5, a, offset + 5);
    ctx.font = '14px sans-serif';
    ctx.fillStyle = '#43443c';
    ctx.fillText(label, (start + end) / 2, offset + 15);
  }
  dimension(x(-w / 2), x(w / 2), y(b) + 17, fmt(w) + ' mm');
  ctx.save();
  ctx.rotate(-Math.PI / 2);
  dimension(-y(d / 2), -y(-d / 2), x(r) + 17, fmt(d) + ' mm');
  ctx.restore();
  ctx.font = '13px sans-serif';
  for (const [i, label] of ['Body', 'Courtyard', 'Pad 1'].entries()) {
    ctx.fillStyle = ['#43443c', '#94679d', '#bb4c29'][i];
    ctx.fillText(label, 125 + i * 110, 388);
  }
}

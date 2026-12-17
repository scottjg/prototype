// The host maps gestures to declared actions. Programs decide what to drive.
export function mountInputs(data, send) {
  document.querySelectorAll('.partInput,.inputPanel').forEach((node) => node.remove());
  for (const [ref, { pins, program }] of Object.entries(data.devices)) {
    const { events = [], outputs, inputs } = program;
    const panel = document.createElement('div');
    panel.className = 'inputPanel';
    document.getElementById('help').before(panel);
    const label = document.createElement('div');
    label.className = 'track programState';
    const title = document.createElement('span'),
      status = document.createElement('b');
    title.textContent =
      ref + ' · ' + data.placements[ref].footprint.split(':').at(-1).split('_')[0];
    status.id = 'position-' + ref;
    label.append(title, status);
    panel.append(label);
    panel.hidden = !events.length && !outputs.length;
    const screen = document.createElement('canvas');
    screen.hidden = true;
    screen.id = 'screen-' + ref;
    screen.className = 'programScreen';
    screen.setAttribute('aria-label', ref + ' monochrome display');
    panel.append(screen);
    const row = document.createElement('div');
    row.className = 'inputActions';
    if (events.length) panel.append(row);
    const outputsRow = document.createElement('div'),
      levels = document.createElement('b');
    outputsRow.className = 'track';
    levels.id = 'outputs-' + ref;
    outputsRow.append('Outputs', levels);
    outputsRow.title = 'Pads in order · ' + outputs.join(', ');
    outputsRow.hidden = !outputs.length || !!events.length;
    panel.append(outputsRow);
    const signals = document.createElement('div');
    signals.className = 'contactSignals';
    const pads = events.length ? outputs : inputs;
    if (events.length || outputs.length)
      for (const n of pads) {
        const { gpio, net } = pins[n];
        if (gpio == null || document.getElementById('level-' + gpio)) continue;
        const signal = document.createElement('span'),
          level = document.createElement('b');
        const trace = document.createElement('canvas'),
          caption = document.createElement('span');
        if (!events.length) trace.dataset.events = 'true';
        level.id = 'level-' + gpio;
        trace.id = 'trace-' + gpio;
        caption.textContent = (events.length ? n : net.replace(/^\//, '')) + ' · IO' + gpio;
        signal.append(caption, trace, level);
        signals.append(signal);
      }
    if (signals.children.length) {
      if (!events.length) {
        const caption = document.createElement('small');
        caption.className = 'eventCaption';
        caption.textContent = 'Last 24 input edges · event order';
        panel.append(caption);
      }
      panel.append(signals);
    }
    const rotary = events.includes('cw') && events.includes('ccw');
    const push = events.includes('click');
    const hold = events.includes('press') && events.includes('release');
    function bindPress(b) {
      b.onpointerdown = (e) => {
        if (!e.isPrimary || e.button !== 0) return;
        b.setPointerCapture(e.pointerId);
        b.setAttribute('data-held', '');
        send(ref, 'press');
      };
      b.onpointerup =
        b.onpointercancel =
        b.onlostpointercapture =
          () => {
            if (!b.hasAttribute('data-held')) return;
            b.removeAttribute('data-held');
            send(ref, 'release');
          };
      b.onclick = (e) => {
        if (!e.detail) {
          send(ref, 'press');
          send(ref, 'release');
        }
      };
    }
    const order = ['ccw', 'click', 'press', 'cw', ...events];
    for (const name of new Set(order)) {
      if (!events.includes(name) || (hold && name === 'release')) continue;
      const b = document.createElement('button');
      b.dataset.action = name;
      b.textContent =
        { __proto__: null, cw: '+', ccw: '−', click: 'Press', press: 'Hold' }[name] ?? name;
      b.title = ref + ' · ' + name;
      b.setAttribute('aria-label', b.title);
      if (hold && name === 'press') bindPress(b);
      else b.onclick = () => send(ref, name);
      row.append(b);
    }
    if (!rotary && !push && !hold) continue;
    const target = document.createElement('button');
    target.className = 'partInput';
    target.id = 'part-' + ref;
    target.title =
      ref +
      ' · ' +
      [rotary ? 'Drag or scroll to turn' : '', push || hold ? 'Click to press' : '']
        .filter(Boolean)
        .join(' · ');
    target.setAttribute('aria-label', target.title);
    document.getElementById('device').append(target);
    if (!rotary) {
      if (hold) bindPress(target);
      else target.onclick = () => send(ref, 'click');
      continue;
    }
    let gesture,
      last = -Infinity;
    const turn = (dir) => send(ref, dir > 0 ? 'cw' : 'ccw');
    target.onwheel = (e) => {
      if (e.ctrlKey) return;
      e.preventDefault();
      if (!e.deltaY || e.timeStamp - last < 65) return;
      last = e.timeStamp;
      turn(-e.deltaY);
    };
    target.onkeydown = (e) => {
      if (['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        turn(['ArrowLeft', 'ArrowDown'].includes(e.key) ? -1 : 1);
      }
    };
    target.onpointerdown = (e) => {
      if (!e.isPrimary || e.button !== 0) return;
      target.setPointerCapture(e.pointerId);
      gesture = { origin: e.clientX - e.clientY, turned: false };
    };
    target.onpointermove = (e) => {
      if (!gesture || !target.hasPointerCapture(e.pointerId)) return;
      const delta = e.clientX - e.clientY - gesture.origin;
      if (Math.abs(delta) < 16) return;
      const steps = Math.trunc(delta / 16);
      gesture.origin += steps * 16;
      gesture.turned = true;
      for (let i = 0; i < Math.min(8, Math.abs(steps)); i++) turn(steps);
    };
    target.onpointerup = (e) => {
      if (gesture && push && !gesture.turned) send(ref, 'click');
      gesture = null;
    };
    target.onlostpointercapture = target.onpointercancel = () => {
      gesture = null;
    };
    target.onclick = (e) => {
      if (!e.detail && push) send(ref, 'click');
    };
  }
}

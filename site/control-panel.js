import { controlsOf } from './controls.mjs';

const $ = (id) => document.getElementById(id);

// The first item of each kind retains the public shortcut ID used by the tour.
export function mountControls(controls, bindSwitch) {
  for (const node of document.querySelectorAll('[data-control],.controlTrace')) node.remove();
  const switches = new Map(),
    lamps = new Map(),
    traces = new Map();
  for (const kind of ['button', 'led']) {
    const items = controlsOf(controls, kind);
    const button = kind === 'button';
    const label = button ? 'Button' : 'LED';
    for (const [index, [ref, { gpio, active }]] of items.entries()) {
      const target = document.createElement(button ? 'button' : 'div');
      target.id = (button ? 'switch' : 'lamp') + (index ? '-' + ref : '');
      target.dataset.control = ref;
      if (button) {
        target.className = 'boardSwitch';
        target.title = 'Press ' + ref + ' · GPIO ' + gpio + (index ? '' : ' (Space)');
        target.setAttribute('aria-label', target.title);
        target.disabled = true;
        bindSwitch(target, ref);
        switches.set(ref, target);
      } else {
        target.className = 'boardLamp';
        target.setAttribute('role', 'img');
        target.title = ref + ' · GPIO ' + gpio;
        lamps.set(ref, target);
      }
      $('device').append(target);
      const line = document.createElement('div'),
        trace = document.createElement('canvas');
      line.className = 'track controlTrace';
      const title = document.createElement('span'),
        pin = document.createElement('small'),
        level = document.createElement('b');
      title.textContent = items.length === 1 ? label : ref;
      pin.textContent = 'GPIO ' + gpio;
      pin.id = kind + 'GPIO' + (index ? '-' + ref : '');
      title.append(pin);
      level.id = index ? 'level-' + gpio : button ? 'input' : 'output';
      level.className = kind + 'Level';
      line.append(title, level);
      trace.id = index ? 'trace-' + gpio : kind + 'Trace';
      trace.className = 'controlTrace';
      trace.setAttribute('aria-label', ref + ' · GPIO ' + gpio + ', active ' + active);
      $('deviceOutputs').before(line, trace);
      traces.set(gpio, { level, trace, kind });
    }
  }
  document.querySelector('.scope-title').hidden = !traces.size;
  const guide = document.querySelector('[data-target="switch"]');
  guide.disabled = !switches.size;
  guide.textContent = switches.keys().next().value ?? 'button';
  return { switches, lamps, traces };
}

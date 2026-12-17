// KiCad paints its own toolbar icons and handles their active and hover states.
// Only supplement the missing pane labels and style the native dropdowns.
(() => {
  if (location.search === '?schematic') return;
  const reg = window.wxElementRegistry;
  const parent = document.getElementById('main-window');
  const skin = document.createElement('div');
  skin.id = 'bench-captions';
  skin.setAttribute('aria-hidden', 'true');
  parent.append(skin);
  // The native pane captions are blank in this build of wxWasm.
  function caption(text) {
    const label = document.createElement('div');
    label.className = 'bench-caption';
    label.textContent = text;
    skin.append(label);
    return (x, y, w) => {
      label.hidden = !(w > 120 && x >= 0 && y >= 0);
      if (!label.hidden) label.style.cssText = 'left:' + x + 'px;top:' + y + 'px;width:' + w + 'px';
    };
  }
  const appearance = caption('Appearance'),
    filters = caption('Selection filter');
  // Let the existing wx dropdowns share the available row when the
  // sidebar is open. Only their presentation changes.
  function markChoices() {
    for (const el of document.querySelectorAll('select.wx-dom-control,label.wx-dom-control')) {
      if (el.dataset.benchTool || parseFloat(el.style.top) > 95) continue;
      if (el.tagName === 'SELECT') {
        const first = el.options[0]?.text.trim() || '';
        if (first.startsWith('Zoom Auto')) el.dataset.benchTool = 'zoom';
        else if (/mm .*mil/i.test(first)) el.dataset.benchTool = 'grid';
      } else if (el.textContent.trim() === 'Override locks') el.dataset.benchTool = 'locks';
    }
  }
  let frame;
  const paint = () => {
    frame = 0;
    markChoices();
    const panes = reg.findAll({ visible: true });
    const notebook = panes.find((p) => p.typeName === 'wxNotebook' && p.screenX > innerWidth / 2);
    const all = panes.find((p) => p.typeName === 'wxCheckBox' && p.label === 'All items');
    appearance(notebook?.screenX, notebook?.screenY - 41, notebook?.width);
    filters(notebook?.screenX, all?.screenY - 24, notebook?.width);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  for (const method of [
    'registerRendered',
    'updateRendered',
    'unregisterRendered',
    'unregisterRenderedByParent',
  ]) {
    const original = reg[method];
    reg[method] = function (...args) {
      const value = original.apply(this, args);
      schedule();
      return value;
    };
  }
  window.addEventListener('resize', schedule);
})();

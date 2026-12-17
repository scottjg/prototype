// wxWasm draws the editor chrome into a 2D canvas. Only replace system
// colors here. The separate GL viewport uses KiCad's own color settings.
(() => {
  const palette = new Map(
    Object.entries({
      '212,208,200': '#faf9f5',
      '216,212,205': '#f7f6f1',
      '231,227,220': '#f4e3d7',
      '169,166,160': '#dcd8ce',
      '159,156,150': '#d7d4ca',
      '180,176,170': '#edeae1',
      '178,178,216': '#f3dfd2',
      '0,0,128': '#b7512e',
      '0,0,0': '#32312d',
      '128,128,128': '#736f65',
      '102,102,102': '#5d594f',
      '194,194,194': '#dad6ce',
      '217,217,217': '#ece8e0',
    }).map(([rgb, hex]) => ['rgba(' + rgb + ',1)', hex]),
  );
  const color = window.makeColorString;
  window.makeColorString = (value) => {
    const css = color(value);
    return palette.get(css) || css;
  };
  const set = window.setFont,
    measure = window.measureText;
  const face = (font) =>
    font
      .replace(/10\.0+pt\/1 Open Sans, sans-serif/i, '12px/1 Inter, sans-serif')
      .replace('Open Sans, sans-serif', 'Inter, sans-serif');
  window.setFont = (id, font) => set(id, face(font));
  window.measureText = (text, font) => measure(text, face(font));
})();

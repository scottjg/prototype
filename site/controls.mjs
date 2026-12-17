// Physical interfaces are properties of the package, independent of its reference.
// Generated switches carry their own dimensions in the footprint.
export const nativePackages = {
  button: 'Button_Switch_THT:SW_PUSH_6mm',
  led: 'LED_THT:LED_D5.0mm',
  jumper: 'Connector_PinHeader_2.54mm:PinHeader_1x03_P2.54mm_Vertical',
};

export function controlKind(footprint, body) {
  if (body?.button) return 'button';
  if (footprint === 'Bench:LED_3mm' && body?.model?.program) return 'led';
  return Object.keys(nativePackages).find((kind) => nativePackages[kind] === footprint);
}

// Stable keyboard and tool defaults even if KiCad reorders footprints.
export function controlsOf(controls, kind) {
  return Object.entries(controls ?? {})
    .filter(([, item]) => item.kind === kind)
    .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
}
export function defaultButton(controls) {
  return controlsOf(controls, 'button')[0]?.[0];
}
export function jumperOf(controls) {
  return controlsOf(controls, 'jumper')[0]?.[1];
}

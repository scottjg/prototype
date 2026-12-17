// Serialize only the requested board data. Never pass the project file,
// editable firmware, HTML or the browser's ambient state to the model.
export function readTool(name, arg, state) {
  const { data, boxes, centers, geometry, program, syntax, linked, side, report } = state;
  const fps = data.geometry.filter((f) => f.$ === 'footprint');
  const center = (key) => {
    if (!Object.hasOwn(centers, key)) throw Error('Unknown component ' + key);
    return centers[key].map((v) => +v.toFixed(3));
  };
  const padInfo = (pad) => ({
    pin: pad.number,
    net: pad.net,
    func: pad.pinFunction,
    center: pad.pos.map((x, i) => +(x - data.origin[i]).toFixed(3)),
  });
  const component = (fp) => ({
    ref: fp.ref,
    value: fp.value,
    footprint: fp.footprint,
    center: center(fp.ref),
  });
  switch (name) {
    case 'get_board':
      return {
        units: 'mm. [x,y,z] = right, toward front/USB, up. Origin top-left at board underside.',
        size: data.size,
        thickness: data.thickness,
        module: data.module,
        controls: data.controls,
        mountingHoles: geometry.holes,
        shunt: side,
        notes:
          'Use get_board_geometry for the outline and 3D component bounds including protrusions above, below and beyond edges. Boxes are estimates.',
      };
    case 'list_components':
      return fps.map(component);
    case 'get_component': {
      const fp = fps.find((f) => f.ref === arg.ref);
      if (!fp) throw Error('Unknown component');
      const placement = { ...data.placements[fp.ref] };
      if (placement.body?.model) {
        const { model, ...body } = placement.body;
        placement.body = {
          ...body,
          shapes: model.shapes.length,
          outputs: model.shapes.filter((s) => s.lit).map((s) => s.name),
        };
      }
      return { ...component(fp), placement, bounds: boxes[fp.ref], pads: fp.pads.map(padInfo) };
    }
    case 'get_net':
      return fps.flatMap((f) =>
        f.pads.filter((p) => p.net === arg.name).map((p) => ({ ref: f.ref, ...padInfo(p) })),
      );
    case 'get_board_geometry':
      return geometry;
    case 'measure': {
      const a = center(arg.from),
        b = center(arg.to);
      const [dx, dy] = b.map((n, i) => n - a[i]);
      return { dx, dy, distance: Math.hypot(dx, dy) };
    }
    case 'get_enclosure':
      return { program, syntax, linked, report };
    case 'check_clearances': {
      if (!report) return { status: 'No built design yet.' };
      if (!arg.part && !arg.target) return report;
      return {
        columns: report.measurementColumns,
        measurements: report.measurements.filter(
          ([a, b]) =>
            (!arg.part || arg.part === a || arg.part === b) &&
            (!arg.target || arg.target === b || arg.target === a),
        ),
      };
    }
    default:
      throw Error('Unsupported tool.');
  }
}

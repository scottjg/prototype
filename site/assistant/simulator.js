export async function runSimulator(
  { simulator, syncSimulator, enclosure },
  { name, args, signal, status, step },
) {
  if (name === 'build_firmware' && enclosure.pending)
    throw Error('Review the existing enclosure preview first.');
  const summary = await syncSimulator(signal, name === 'build_firmware');
  if (summary) step.trace(summary);
  const result = await simulator.execute(name, args, signal);
  if (name === 'read_simulator') status.textContent += ' · ' + result.board;
  if (name === 'press_button') {
    const ref = result.pressed,
      input = result.controls[ref];
    status.textContent = 'Tested ' + ref + ' · GPIO ' + input.gpio;
    for (const [name, { gpio, lit }] of Object.entries(result.indicators)) {
      const edges = result.edges.filter((e) => e.gpio === gpio);
      const levels = [
        result.initialIndicators[name].level,
        ...edges.slice(0, 6).map((e) => e.level),
      ];
      const trace =
        levels.map((n) => (n ? 'HIGH' : 'LOW')).join(' → ') +
        (edges.length > 6 || result.truncated ? ' …' : '');
      step.trace(name + ' · GPIO ' + gpio + '   ' + trace + ' · ' + (lit ? 'On' : 'Off'));
    }
    for (const [ref, device] of Object.entries(result.devices)) {
      if (!result.indicators[ref] && device.lights.length)
        step.trace(
          ref +
            ' · ' +
            (device.unknown.length
              ? 'Unresolved pins ' + device.unknown.join(', ')
              : device.lit.join(' ') || 'Off'),
        );
    }
    if (result.uart.length) step.trace('UART   ' + result.uart.slice(0, 6).join(' → '));
  }
  if (name === 'interact_component') {
    status.textContent =
      'Tested ' + args.ref + ' · ' + args.action + ' · ' + result.edges.length + ' GPIO edges';
    for (const [ref, device] of Object.entries(result.devices))
      if (device.lights.length) step.trace(ref + ' · ' + (device.lit.join(' ') || 'Off'));
  }
  if (name === 'set_jumper') status.textContent += ' · ' + result.shunt;
  const content = [{ type: 'text', text: JSON.stringify(result) }];
  if (name === 'read_simulator') {
    // Send only the generated framebuffers. No surrounding UI or desktop.
    for (const [ref, part] of Object.entries(result.devices)) {
      if (!part.pixels?.length) continue;
      const frame = document.createElement('canvas');
      const scale = 4;
      frame.width = part.pixels[0].length * scale;
      frame.height = part.pixels.length * scale;
      const ctx = frame.getContext('2d');
      ctx.fillStyle = '#252824';
      ctx.fillRect(0, 0, frame.width, frame.height);
      ctx.fillStyle = '#cbffbc';
      part.pixels.forEach((row, y) => {
        for (let x = 0; x < row.length; x++)
          if (row[x] === '1') ctx.fillRect(scale * x, scale * y, scale, scale);
      });
      content.push(
        { type: 'text', text: ref + ' framebuffer' },
        { type: 'image', data: frame.toDataURL().split(',')[1], mimeType: 'image/png' },
      );
    }
  }

  return content;
}

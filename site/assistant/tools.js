import { readTool } from '../design-tools.js';
import { firmwareTools } from '../firmware-tools.js';
import { createPCBTools } from './pcb.js';
import { createPartTools } from './parts.js';
import { runSimulator } from './simulator.js';

const $ = (id) => document.getElementById(id);

const boardReads = new Set([
  'get_board',
  'list_components',
  'get_component',
  'get_net',
  'get_board_geometry',
  'measure',
]);
export const captions = {
  ...firmwareTools,
  get_component_package: 'Read package and pads',
  create_component_model: 'Building component model',
  create_component_program: 'Checking peripheral program',
  apply_component_model: 'Checking model in KiCad',
  get_schematic: 'Read live KiCad schematic',
  execute_schematic_script: 'Checking schematic in KiCad',
  create_footprint: 'Building KiCad footprint',
  place_footprint: 'Checking footprint placement',
  update_pcb_from_schematic: 'Checking PCB against schematic',
  layout_schematic_parts: 'Planning placement and routing',
  resize_board: 'Verifying board outline and copper planes',
  remove_pcb_part: 'Checking PCB removal',
  add_component: 'Checking new part in KiCad',
  get_pcb_placement: 'Read live KiCad placement',
  move_component: 'Prepared footprint move',
  render_pcb: 'Rendered PCB copper',
  check_pcb_routing: 'Inspecting routing',
  read_pcb_routing: 'Read KiCad pads and traces',
  execute_pcb_script: 'Running PCB script',
  get_board: 'Read PCB dimensions and controls',
  list_components: 'Listed components',
  get_component: 'Inspected component',
  get_net: 'Traced net',
  get_board_geometry: 'Read board geometry',
  measure: 'Measured board features',
  get_enclosure: 'Read enclosure source',
  check_clearances: 'Checked clearances',
  build_enclosure: 'Built and checked preview',
  render_assembly: 'Rendered assembly',
};

const enclosureTools = new Set([
  'get_enclosure',
  'check_clearances',
  'render_assembly',
  'build_enclosure',
]);

// Only board reads and simulator tools can operate on uncommitted firmware.
export function needsFirmwareApproval(name) {
  return (
    Object.hasOwn(captions, name) && !Object.hasOwn(firmwareTools, name) && !boardReads.has(name)
  );
}
export function isEnclosureTool(name) {
  return enclosureTools.has(name);
}

export function createToolHandlers({
  workspace,
  previewSync,
  propose,
  previewOpen,
  attachment,
  line,
  footprint,
  setSource,
  enclosure,
  matchesBoard,
}) {
  const { sheet, openPCB, simulator, syncSimulator, openDesign, inspectBoard } = workspace;

  async function design({ name, args, signal, status }) {
    // A component lookup should not switch tabs or start a CAD rebuild.
    const v = boardReads.has(name) && $('mechanical').hidden ? null : await openDesign();
    const state = v ? v.inspect() : await inspectBoard(signal);
    signal.throwIfAborted();
    if (!matchesBoard(state.data)) throw Error('Board changed. Ask for a fresh design.');
    if (name === 'render_assembly') {
      return [{ type: 'image', data: v.capture(args.view), mimeType: 'image/png' }];
    } else {
      const result =
        name === 'build_enclosure'
          ? await enclosure.preview(v, args.program, args.title, signal)
          : readTool(name, args, state);
      if (name === 'build_enclosure')
        status.textContent += ' · ' + result.warnings.length + ' warnings';
      if (name === 'get_board') status.textContent += ' · ' + result.size.join(' × ') + ' mm';
      if (name === 'get_component') status.textContent += ' · ' + args.ref;
      return [{ type: 'text', text: JSON.stringify(result) }];
    }
  }
  const simulate = (ctx) => runSimulator({ simulator, syncSimulator, enclosure }, ctx);
  return {
    ...createPCBTools({ openPCB, propose, previewOpen, setSource, footprint }),
    ...createPartTools({
      sheet,
      openPCB,
      previewSync,
      propose,
      previewOpen,
      attachment,
      line,
      footprint,
    }),
    ...Object.fromEntries(Object.keys(firmwareTools).map((name) => [name, simulate])),
    ...Object.fromEntries([...boardReads, ...enclosureTools].map((name) => [name, design])),
  };
}

export async function runTool(handlers, { name, args, signal, step }, pending, update) {
  const status = step.label;
  let error = false,
    content;
  try {
    if (!Object.hasOwn(handlers, name)) throw Error('Tool unavailable');
    if (pending) throw Error('Wait for the user to apply or discard the PCB edit.');
    content = await handlers[name]({ name, args, signal, step, status });
    update();
  } catch (err) {
    signal.throwIfAborted();
    error = true;
    const message = String(err.message || err);
    status.textContent = message.length > 115 ? message.slice(0, 112) + '…' : message;
    content = [{ type: 'text', text: message }];
  }
  step.finish(content, error);

  return { error, content };
}

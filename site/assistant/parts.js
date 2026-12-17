import { componentPackage } from '../kicad.mjs';
import { encodeModel } from '../component.mjs';
import { previewModel } from '../component-preview.js';
import { serializeFootprint } from '../footprint.mjs';
import { runComponent, runFootprint } from '../cad-runner.mjs';
import { footprintCard } from '../footprint-review.js';
import { readPlacement } from '../pcb-placement.mjs';
import { layoutFromFile } from '../pcb-editor.js';

const $ = (id) => document.getElementById(id);

// Package and sheet snapshots are valid for one turn. The generated
// footprint can be refined over several turns in the same conversation.
export function createPartTools({
  sheet,
  openPCB,
  previewSync,
  propose,
  previewOpen,
  attachment,
  line,
  footprint,
}) {
  let drawing, mounted;
  return {
    async update_pcb_from_schematic({ args, status, signal }) {
      if (previewOpen()) throw Error('Finish the current preview first.');
      return [
        {
          type: 'text',
          text: JSON.stringify(await previewSync(args.pcb || 'route', status, signal)),
        },
      ];
    },
    async get_schematic({ status, signal }) {
      if (previewOpen()) throw Error('Finish the current preview first.');

      drawing = await sheet().read(footprint.draft?.spec, signal);
      status.textContent =
        'Read schematic · ' + drawing.items.size + ' symbols · ' + drawing.nets.length + ' nets';
      return [{ type: 'text', text: JSON.stringify(drawing.report) }];
    },
    async execute_schematic_script({ args, status, signal }) {
      if (previewOpen()) throw Error('Finish the current preview first.');

      const plan = await sheet().propose(drawing, args.script, footprint.draft?.spec, signal);
      const pcb = args.pcb ?? (plan.added.length ? 'route' : plan.removed.length ? 'sync' : 'none');
      const next =
        pcb === 'none'
          ? 'PCB unchanged.'
          : 'Approval automatically prepares a separate PCB preview' +
            (pcb === 'route' && plan.added.length
              ? ' with placement and routing'
              : pcb === 'place' && plan.added.length
                ? ' with placement'
                : '') +
            '.';
      propose({ sheet: plan, pcb });
      $('moveTitle').textContent =
        plan.changes.length + ' component change' + (plan.changes.length === 1 ? '' : 's');
      $('moveCoords').textContent = [...plan.changes, ...plan.connections].join('\n');
      $('moveWarning').textContent =
        'Pin connections verified in KiCad. Applying replaces the sheet and resets its undo history. ' +
        next;
      $('routeCode').hidden = false;
      $('routeCode').querySelector('summary').textContent = 'Schematic script';
      $('routeScript').textContent = args.script;
      status.textContent = plan.removed.length
        ? 'Verified removal · ' + plan.removed.join(', ')
        : plan.connections.length
          ? 'Verified schematic · ' + plan.connections.length + ' net assignments'
          : 'Verified component values in KiCad';
      return [
        {
          type: 'text',
          text: JSON.stringify({
            changes: plan.changes,
            removed: plan.removed,
            nets: plan.connections,
            status: 'Schematic preview only. Awaiting approval. ' + next,
          }),
        },
      ];
    },
    async get_component_package({ args, signal }) {
      const editor = await openPCB(signal),
        board = readPlacement(editor);
      const spec = componentPackage(board.source, args.ref);
      mounted = { board, spec, ref: args.ref };
      const { name, value, body, pads, model } = spec;
      return [
        {
          type: 'text',
          text: JSON.stringify({
            ref: args.ref,
            name,
            value,
            body,
            pads,
            lights: model?.shapes.filter((s) => s.lit).map((s) => s.name),
            shapes: model?.shapes.map((s) => s.name),
            program: args.include_program ? model?.program : undefined,
          }),
        },
      ];
    },
    create_component_model: buildComponent,
    create_component_program: buildComponent,
    async apply_component_model({ args, signal }) {
      if (!mounted || mounted.ref !== args.ref || !mounted.spec.model)
        throw Error('Build a model for the existing reference first.');
      const { board, spec, ref } = mounted;
      if (
        previewOpen() ||
        board.editor !== (await openPCB(signal)) ||
        board.editor.snapshot(false).source !== board.source
      )
        throw Error('Finish the previous review and read the current package again.');
      const id = board.report.footprints.find((p) => p.ref === ref)?.id;
      const modelEdit = { id, encoded: encodeModel(spec) };
      await layoutFromFile(board.source, { edit: { ref, modelEdit }, signal });
      signal.throwIfAborted();
      const { shapes, program } = spec.model;
      $('moveTitle').textContent = ref + ' · ' + spec.name;
      $('moveCoords').textContent =
        shapes.length + ' shapes · ' + (program ? 'Programmable digital model' : 'static model');
      $('moveWarning').textContent = 'Top view with all emitters on. Only the model changes.';
      $('routeCode').hidden = !program;
      if (program) {
        $('routeCode').querySelector('summary').textContent = 'Peripheral program';
        $('routeScript').textContent = program.script;
      }
      $('moveMap').setAttribute('aria-label', 'Model preview with all emitters on');
      previewModel($('moveMap'), spec);
      propose({ board, ref, modelEdit });
      return [
        {
          type: 'text',
          text: JSON.stringify({ ref, status: 'Verified PCB preview. Awaiting approval.' }),
        },
      ];
    },
    async create_footprint({ args, signal, status }) {
      footprint.draft = null;
      drawing = null;
      const draft = await runFootprint(args, signal);
      footprint.draft = draft;
      const { spec } = draft;
      draft.filename = attachment.files.map((file) => file.name).join(', ');
      status.textContent = 'Built ' + spec.name + ' · ' + spec.pads.length + ' pads';
      footprintCard(line('', 'footprintCard'), draft);
      return [
        {
          type: 'text',
          text: JSON.stringify({
            name: spec.name,
            prefix: spec.prefix,
            body: spec.body,
            pads: spec.pads.map(({ number, x, y }) => ({ number, x, y })),
            status:
              'Footprint draft only. Add geometry and indicator logic before get_schematic for a modeled device. Use place_footprint only for a direct PCB addition.',
          }),
        },
      ];
    },
  };

  async function buildComponent({ name, args, signal, status }) {
    const existing = args.ref !== undefined;
    const target = existing ? mounted : footprint.draft;
    if (
      !target ||
      (existing && args.ref !== target.ref) ||
      (!existing && target.spec.name !== args.name)
    )
      throw Error(
        'For an existing part call get_component_package with ref first. For a new part use the exact name from create_footprint.',
      );
    const program =
      name === 'create_component_program'
        ? { inputs: args.inputs, outputs: args.outputs, events: args.events ?? [] }
        : undefined;
    if (target.spec.native && !program)
      throw Error('Keep the existing 3D package and generate its program.');
    const { model, lights } = await runComponent(
      { spec: target.spec, script: args.script, program },
      signal,
    );
    target.spec = { ...target.spec, model };
    if (!existing) {
      target.library = serializeFootprint(target.spec);
      drawing = null;
    }
    if (model.program) {
      status.textContent =
        'Validated program · ' +
        model.program.inputs.length +
        ' inputs · ' +
        model.program.outputs.length +
        ' outputs';
      status.textContent += ' · ' + (args.ref ?? args.name);
    } else {
      status.textContent = 'Built ' + target.spec.name + ' · ' + model.shapes.length + ' shapes';
      const card = line('', 'footprintCard'),
        canvas = document.createElement('canvas');
      canvas.width = 480;
      canvas.height = 260;
      canvas.setAttribute('aria-label', 'Top view with all emitters on');
      card.append(canvas);
      previewModel(canvas, target.spec);
      const caption = document.createElement('small');
      caption.textContent = lights.length
        ? 'Model preview · all emitters on'
        : 'Model preview · top view';
      card.append(caption);
    }
    return [
      {
        type: 'text',
        text: JSON.stringify({
          lights,
          programmable: !!program,
          status: existing
            ? 'Draft. Use apply_component_model to propose the change when complete.'
            : 'Included in the footprint draft. Call get_schematic again before adding to a sheet.',
        }),
      },
    ];
  }
}

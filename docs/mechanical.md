# Mechanical design

[Claude CAD](../README.md) builds a 3D view from the PCB and lets you generate or write a parametric enclosure. Use the [hosted demo](https://demo.taco.cc/) or [run locally](development.md). You can try the mounting plate below without sending a prompt.

## Design a case with Claude

1. Open **Mechanical**. The populated PCB is the only geometry in the scene. Opening **Source** on an empty scene gives you a blank editor.
2. With chat connected, try “Design a compact sage tabletop enclosure with rounded corners, a honeycomb vent over U1, visible LED, a working button and USB-C access. Use the mounting holes. Check the fit and explain your clearance choices.”
3. Inspect the result in **Exploded**, **Assembled** or **X-ray** view. Expand **More measurements** to inspect gaps. Ask Claude for another revision or adjust the script through **Edit source**. **Discard** returns to the prior state. **Apply design** accepts the preview. **Undo** in the sidebar reverses the last apply until the next manual edit or board change.
4. After applying, edit any numeric parameters the script exposes, download individual STLs or save the design JSON. **Board only** hides the entire design and gives Claude an empty scene again. **Restore case** brings it back until you replace it. Download work before reloading.

## Check the assembly

Drag to orbit, scroll to zoom and use the cube to reset the camera. Exploded offsets are visual aids. The LED follows the running firmware.

To use multiple switches in **Assembled** or **X-ray**, open **Simulator** after editing the board and ask for separate plungers centered over the switches, or cutouts that expose them. The viewer matches each plunger by position and checks for a gap of 0 to 1.5 mm above the switch. Hold a button to see its reference and GPIO. The firmware determines what happens on a press. Check the physical travel and clearance separately.

With **Follow PCB** enabled, Claude CAD reruns the saved script against the edited board whenever you return to Mechanical. Only dimensions derived from the inputs will adapt. Disable it to freeze the design inputs and measure the same design against a new layout. Try moving D1 and comparing the two results. Opening **Simulator** picks up the latest PCB. Each exported STL uses millimeters and is seated on the build plane with exploded offsets removed. The part named `lid` is flipped face down. Verify orientation and supports before printing.

See [how edits become visible](architecture.md#how-edits-become-visible) if there is a pending firmware preview or the case uses an earlier board revision.

## Scripted CAD in the browser

Open **Source → JavaScript**. The function body receives board measurements and any numeric parameters you declare. Enter a complete design, then click **Preview**. **Design JSON** holds the full script, optional `color` and optional `params` map of up to 16 named numbers. Paste saved JSON into this tab to restore a design. **CAD reference** shows the same API and measured geometry Claude can read.

The worker starts with zero solids. Return an object mapping one to eight unique part names to solids. Coordinates are millimeters from the upper left corner of the board at the underside, with X right, Y toward the front edge and Z up. Rotations use degrees. This short example creates a separate mounting plate under the board and uses its actual mounting drill locations.

```js
const [w, d] = board.size;
const plate = roundedBox(w, d, 2, 3).translate(w / 2, d / 2, -5);
const drills = board.holes.map(({center, diameter}) =>
  cylinder(diameter / 2, 4).translate(...center, -5));
return { plate: plate.subtract(...drills) };
```

## Execution limits

Each script build uses one disposable module worker. QuickJS interprets the script inside WASM with a copy of the geometry inputs. Guest code has no browser bindings, network, credentials, module loader or access to the page. Its output is a JSON list of solid operations. The worker checks every operation, including references, numeric ranges and complexity, then runs the allowed geometry operations in a separate Manifold WASM instance. It returns indexed meshes and measurements to the viewer. Neither the local Python adapter nor a remote service executes the submitted script.

The guest budget is 16 MiB and 800 ms, with a 6-second worker deadline covering loading, execution and geometry. The worker's Manifold instance has a 128 MiB linear memory ceiling. Input is capped at 16,000 script characters, 800 operations and 120,000 output triangles. Each limit applies separately. Total tab memory can be higher. Cancel a manual build in the source dialog or stop a live response. A failed script preview leaves the previous design in place.

## Check clearances

The worker uses the board outline extruded through its thickness with the mounting drills removed. It compares each generated solid with the PCB, each component box, the installed shunt when present, and every other generated part. It reports minimum mesh distance in mm and intersection volume in mm³, with warnings above 0.001 mm³. Zero distance can be contact. Component boxes can overestimate collisions. Enclosure dimensions include all generated solids. The browser never chooses tolerances, inserts standoffs or cuts a port automatically. The model and reviewer interpret these measurements. There is no verification of plug access, RF behavior, fastening, print tolerances or actuator travel.

For the implementation, see [board measurements](../site/enclosure.mjs), [the CAD worker](../site/cad-worker.mjs) and [the mechanical viewer](../site/mechanical.js).

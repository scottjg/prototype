# Schematic and PCB editing

[Claude CAD](../README.md) keeps the schematic and PCB in separate KiCad sessions. Choose the starting point based on what should change.

| Task | Start here |
| --- | --- |
| Connect a new peripheral to several pins | [Edit the schematic](#edit-the-schematic-in-kicad), then [review the PCB update](#place-and-route-new-parts) |
| Move an existing component | [Move a footprint](#move-a-footprint), then [reroute the signal](#reroute-a-signal) |
| Make space for a part or inspect a new package | [Resize the board](#resize-the-board) or [build a footprint](#build-a-part-from-a-drawing) |
| Try a second button on the PCB alone | [Add a board-only part](#add-a-board-only-part) |
| Add simulated behavior to a footprint | [Model a part from a datasheet](#model-a-part-from-a-datasheet) |

## Open and save a board

Use a desktop browser with WebGL 2, WebAssembly JSPI and cross-origin isolation, such as the Chrome build used for testing. The PCB tab loads roughly 66 MiB of local engine assets on first use. The simulator starts independently.

**Load .kicad_pcb** accepts compatible Bench 01 files up to 8 MiB. Loading a file uses a temporary KiCad WASM session to read its layout before replacing the current board. An invalid connection leaves the running simulation intact.

**Save your work** with the download icon before reloading, closing the page or replacing the board. Native File → Save only writes the tab's virtual filesystem. No command writes to your original project. The browser can still download an edited PCB that the simulation cannot interpret.

The two editors use a minimal local project configuration without a full KiCad footprint or 3D model library. Simulation expects an ESP32-S3-WROOM-1 module, front-side placement and a single closed board outline. Components need a [supported footprint](../site/model/meshes.json) or generated body metadata. The simulation follows pad assignments independently of physical routing. A moved LED can still light up with an unrouted trace. Use native KiCad for final DRC and manufacturing exports.

## Move a footprint

1. Open **PCB editor**. KiCad loads the current Bench 01 revision in a local, in-memory filesystem. The top toolbar includes Fit board and Download board.
2. Click the body of the LED between its pads and the upper outline. Press **M**, move it a few millimeters, click to place it and press **Esc**. The example intentionally leaves a connection unrouted.
3. Choose **Simulator**. Claude CAD reads the current KiCad board and pad nets, rebuilds the 3D view and repositions the components. Geometry-only edits keep the ESP32 running. Wiring and peripheral program changes restart the last built firmware. Any unbuilt edits in Monaco are preserved. Check the unrouted count and press the orange button to see the lamp in its new position. Use the middle view button to flip the board and check the two through-holes under D1.
4. Return to **PCB editor**, undo the move with the curved arrow, and choose **Simulator** again.

**Through chat**, open **PCB editor** and send “Move D1 3 mm to the right in KiCad.” Review the proposed position in the sidebar. Dashed bounds show the original footprint and orange shows the proposed location. **Discard** leaves the board untouched. **Apply in KiCad** moves the footprint as one native edit. Use the KiCad toolbar’s **Undo** to revert. Open **Simulator** to try the change or download the PCB to keep the edit.

The `get_pcb_placement` tool reads the open board, including unsaved changes. It reports absolute KiCad coordinates in millimeters, with positive Y pointing down. `move_component` proposes one translation. Claude CAD checks the original snapshot again at approval, preserves the footprint UUID and rotation, and verifies KiCad’s position after the edit. It rejects locked footprints, overlapping same-side bounding boxes and moves with bounding-box corners outside the outline. These are approximate placement checks. Traces and standalone silkscreen stay in place. On Rev A the example move leaves one unrouted connection. Check routing, refill zones and run DRC before manufacturing.

### Inspect the board in 3D

Drag on the board to tilt it. Use the magnifier or double-click the board to zoom to the controls. Use the middle button to inspect the underside and the cube to restore the camera. Without WebGL 2 the two bundled boards use static top renders with working controls. Regenerating the board requires WebGL 2.

See [board geometry](architecture.md#board-geometry) for what changes when you switch to Simulator.

## Edit the schematic in KiCad

Open **Schematic** on either bundled revision. The tab runs KiCad’s schematic editor and keeps its own in-memory session. A standalone PCB import has no matching schematic. Use **Download** in each editor to save both files with the same base name before refreshing.

Try “Change R1 to 470 ohms in the schematic.” Review the change, then choose **Apply schematic**. Ask Claude to update the PCB to review the transfer of the new value, or choose **Update PCB…** manually. Cancel to keep your existing PCB. Each approved replacement starts a new undo history in its editor.

### Add a display from a schematic

For a component with several outputs, attach the datasheet and ask “Create the footprint, 3D model, digital behavior and schematic symbol. Connect the display to free GPIOs with one current-limiting resistor per segment, and show your assumptions.” Review the drawing, schematic and assignments. **Apply schematic** automatically prepares a PCB preview with the new footprints, net assignments, placement and routing. Check the layout and open connections, then choose **Apply PCB**. Discarding this preview keeps the approved schematic and leaves the board unchanged. Ask “Update the PCB from the schematic” to retry. Check clearances and run desktop ERC and DRC before relying on the design. Ask “Write firmware to count SW1 presses from 0 to 9 on the display. Keep the LED and jumper behavior. Build and test it.” Review the firmware separately.

### What transfers

- `get_schematic` reads the native editor's current symbols and pin nets. On load the browser copy uses equivalent labeled taps at the bundled sheets’ junctions because this WASM build merges their wires and drops junction dots.
- `execute_schematic_script` runs in an isolated QuickJS worker. Claude selects free GPIOs and writes the component, resistor and net assignments in the reviewable script. The host waits for QuickJS to initialize and retries a failed startup once before sending the script. It supports R/C value changes and repeated edits. The supplied A4 sheet expands to A3 on the first addition. Later additions use free space in the two extension columns. Group one generated part with up to 24 distinct electrical pins and up to 16 series resistors in a single proposal. Use `addPart`, `led`, `button`, `resistor`, `connect`, `removePart` and `setValue`. The host checks references, available GPIOs, net names and endpoint assignments. A second KiCad session checks the proposed pin netlist before review.
- Synchronization transfers R/C values, new generated parts and their new signal or supply connections. It rejects replacement of existing symbols and reassignment of in-use signals. Keep the tab open until sync finishes. Downloaded designs embed generated parts, but desktop KiCad may warn about missing Bench library links. Manual changes beyond this subset can be saved as a schematic for desktop use.

### Redesign a populated board

Open the display sample with `?demo=display` and try “Can you redesign this board to have 3 LEDs, two buttons, and the 7 segment display in a more sensible layout?” Claude counts user buttons separately from RESET and BOOT. The planner groups new LEDs and buttons near their peers, preserving existing placements and routed nets. The LED and button helpers reuse a matching native package, even if you remove the source part in the same edit. If no matching package is available, they use a 3 mm LED or a two-pin button. Each LED gets a separate series resistor. The router connects both signal pads of the four-legged switch. The preview lists any changes to the stock silkscreen needed to make room. Explicit variants `led("D3","3mm")` and `button("SW4","2pin")` select generic alternatives. Verify the actual parts and land patterns before fabrication. Firmware changes are separate.

Try “Remove the display and its dedicated resistors.” The `get_schematic` report lists removable peripheral groups. Calling `removePart("DS1")` removes the symbol and its private resistor branches. Review the listed references before applying the schematic. The PCB preview removes the linked footprints and dedicated signal tracks and vias, refills zones and frees the GPIOs. Discarding this preview keeps the approved schematic and leaves the PCB untouched.

You can remove generated peripherals and supported controls, including all three sample controls. Removing the jumper leaves its GPIOs undriven by the simulator. When you replace a button or LED, check its assigned GPIO and update the firmware to match. Shared signals, locked copper and mismatched footprints can block a transfer. For board-only additions without a schematic symbol, Claude can call `remove_pcb_part` after `get_pcb_placement`. This supports unwired additions and dedicated GPIO connections.

## Resize the board

With a generated display footprint in the current chat, try “Resize the board to fit the display. Grow the right edge and keep the USB connector and antenna where they are.” Review the dashed original outline and the proposed extension. **Apply in KiCad** updates the board and refills the planes. The shaded footprint is a fit check. Ask Claude to add the part to the schematic and route it, or to place and route already synced parts. The simulator picks up the new dimensions automatically. Check the enclosure again after resizing.

The `resize_board` tool can grow the right side for the current footprint or move individual edges by signed distances in mm. It supports the bundled rounded rectangular outline and full-board rectangular planes, preserves corner radii, moves corner mounting holes and keeps staged parts beyond the right edge. The placement report estimates free space using footprint bounds. Verify clearances and edge-mounted connectors in KiCad before fabrication. Run `node tools/test-resize.mjs` after building, or pass `--staged` to exercise an already synced display.

## Build a part from a drawing

Attach the [fictional BT-42 test drawing](../tools/fixtures/BT-42.pdf) in **Ask Claude** and try “Create a footprint from this PDF, add it as a second user button and wire it to a free GPIO and ground. Leave firmware unchanged.”

1. Select **Review footprint**. Compare the page, orientation, body, pads, drills and courtyard with the source. For BT-42 expect pad 1 above pad 2, a 3 mm pitch, 1.6 mm circular pads and 0.85 mm drills.
2. Download the standalone `.kicad_mod` even if there is no room to place it. To use the library in desktop KiCad, keep the downloaded filename, save it inside a `Bench.pretty` directory and register that folder as the project footprint library **Bench**. The board embeds the part. Desktop DRC may warn about a missing library until you register it.
3. Confirm the proposed nets and position, then choose **Apply in KiCad**. The schematic and firmware remain unchanged. Choose **Simulator** to try the new input.

`create_footprint` validates structured dimensions in a worker and generates KiCad geometry. It supports up to 128 circular, rectangular, rounded rectangular or oval pads, round drills and round non-plated holes. Slots, custom pad polygons and irregular courtyards are unsupported. Review the dimensions against the original drawing. The tool checks geometry and cannot verify Claude’s interpretation of the PDF.

`place_footprint` proposes the latest generated part on the front side. Choose unwired placement, specify existing target pads for short front-copper routes, or request a normally open through-hole button with contacts 1 and 2 for automatic GPIO wiring. That button mode adds a clickable control. Packages without a generated model use an approximate body in 3D. An unknown height uses a thin marker, so check mechanical clearances separately.

### Model a part from a datasheet

For an existing generated package, attach the PDF and ask “Model DS1 in 3D and simulate its segments. Keep the existing footprint and wiring.” The preview lights every emitter for inspection. Choose **Apply in KiCad** and **Simulator** to use the actual pin levels. For a new package, create the geometry and behavior before adding its symbol to the schematic.

- `get_component_package` reads the body and local pad coordinates. `create_component_model` runs a script in a disposable QuickJS worker to build boxes, polygon extrusions and discs in millimeters. X points right, Y down and Z up from the board surface. Named emissive surfaces are independently controllable.
- `create_component_program` stores a JavaScript program with the package. The same sandbox runs visual indicators, interactive controls and digital ICs. Claude CAD resolves pad nets to GPIOs, ground, supply or another programmable output, directly or through one series resistor. The model receives digital edges even when several arrive in the same browser frame.
- Simulation follows net assignments even if a trace is missing. Desktop KiCad retains the custom property but does not run its code or display the custom mesh. Keep the exported PCB alongside the schematic.
- The included example uses a ten-pin test footprint and eight series resistors. Claude generated the geometry and behavior from the Lite-On drawing on that routed board, then generated the C firmware. The demo runs the browser compiler and ESP32 emulator on each load. With the Pages preview running, `node tools/test-display.mjs` checks a full counter cycle. `node tools/test-schematic.mjs` exercises a new model through schematic sync, placement, routing, simulation and a changed GPIO mapping.

See [programmable parts](simulation.md#programmable-parts) for the digital simulation API, timers and pin behavior.

## Add a board-only part

Try “Add a second user button and wire it to another free GPIO.” Review the proposed placement and pin in chat. **Apply in KiCad** creates a board-only footprint, routes the input, and refills the planes. Open **Simulator** to see the new button and GPIO trace. SW2 and SW3 already handle RESET and BOOT, so the first additional switch is SW4. The shipped program still reads SW1. Try “Update the firmware so either button triggers the LED. Test both buttons.” You can discard the firmware preview separately.

`get_pcb_placement` lists the current footprints and candidate GPIOs. `add_component` copies an original unlocked front-side component with one to eight pads, preserves its orientation and value, and assigns a new reference and UUIDs. Specify an anchor in absolute KiCad millimeters or let Claude CAD search. In `unwired` mode the copy has no nets. In `gpio_input` mode an unrotated 6 mm user switch connects to an unused supported lower-edge module pin and the ground plane. The tool checks placement and nearby copper, then rehearses the edit in another instance of KiCad. A “Bench source” property identifies the corresponding 3D model when the board is reopened.

The direct button tool requires an existing net. Claude CAD removes the module pad’s no-connect flag but keeps its original net name, which can still start with `unconnected-`. The exported board contains the new copper. Add the symbol and matching net in the schematic before synchronizing it to the PCB. Direct PCB edits leave the schematic alone. Multi-net additions start in the Schematic tab. Run desktop DRC and check silkscreen, connectivity and physical fit before fabrication.

## Place and route new parts

For new parts, Claude CAD plans and verifies the layout on a separate KiCad copy immediately after schematic approval. The chat tool `update_pcb_from_schematic` can also prepare an update from a previously approved sheet. Use it to transfer changes only, place new footprints, or place and route. For boards already synced using **Update PCB…**, `get_pcb_placement` identifies new schematic-linked footprints and `layout_schematic_parts` proposes one group edit. Ask for automatic placement, specify an anchor in absolute KiCad millimeters, or ask for placement alone. Only staged parts outside the board can move. On-board parts, existing tracks, pad nets and schematic links stay in place.

The worker tries multiple placements and routing orders. It connects bare two-pad signals on front copper first, then searches both outer layers with 0.2 mm tracks and plated through-vias. The default via is 0.6 mm with a 0.3 mm drill. Tight pad escapes can use 0.55 mm with a 0.25 mm drill. The inner planes refill in KiCad. Ask for front copper only to disable the second pass (`multilayer: false`). To finish a partial layout, ask “Route the remaining signals using vias if needed.” Previously routed copper stays fixed.

The review shows front tracks in orange, back tracks in blue, vias as rings and open pairs as dashed lines. Expand the details for net lengths, layers and via coordinates. KiCad checks the unrouted count after zone refill. The search is bounded and can leave blocked nets. It skips signals with existing copper and does not edit branches or route across outer-layer zones. Run desktop DRC before fabrication. Use KiCad **Undo** twice to undo the refill and group edit.

## Reroute a signal

Try the [D1 move](#move-a-footprint) above. If you already moved D1 in KiCad, ask “Reroute D1’s disconnected trace without moving it again.” The preview shows the old path dashed and the replacement in orange. Expand **PCB script** to inspect Claude’s code. **Discard** leaves the editor untouched. **Apply in KiCad** replaces the signal tracks and includes any proposed move in the same transaction. KiCad then refills the copper zones to clear the new hole positions. Use **Undo** twice to reverse both the refill and the edit.

`read_pcb_routing` reads live pad positions, nets and segments from the unsaved board. Claude writes JavaScript using `pad(ref, number)`, optional `moveBy(ref, dx, dy)` and `reroute(net, points)`. Coordinates are absolute millimeters with positive Y down. `execute_pcb_script` runs in a disposable QuickJS worker with a copy of the geometry, no browser or KiCad handles, a 16 MiB heap limit and an 800 ms execution budget. Claude CAD checks the requested operations against the original board and builds the KiCad items itself. A second KiCad instance rehearses the edit and refill. A new route must reduce the unrouted count, and a replacement cannot increase it. Approval checks the source again so stale proposals cannot overwrite later edits.

The existing `reroute(net, points)` command replaces a single front-layer chain or connects two pads. It can follow a footprint move in the same transaction. D1’s second connection uses the internal ground plane.

### Multilayer routing scripts

Once the parts are on the board, ask “Inspect the outstanding connections, route the signals and pull-ups, and check the result before proposing it.” Claude can inspect the live outer copper with `render_pcb`, including an optional layer, net highlights and crop in absolute millimeters. For new branches it can combine the following operations in one additive script, separate from `moveBy` and `reroute`.

- `trace(net, layer, points, width)` draws a polyline on F.Cu or B.Cu. The default width is 0.2 mm.
- `via(net, point, diameter)` adds a plated through-via and returns its center. Both 0.6/0.3 mm and 0.55/0.25 mm vias are supported.
- `link(net, padA, padB)` optionally searches for a path between two chosen pad centers. Repeat it to wire a tree. `toPlane(net, pad)` looks for a short surface-mount pad connection to an existing inner plane.

`check_pcb_routing` rehearses the complete script from the current board without staging an edit. It reports collisions or a rendered preview, estimated pad groups and KiCad’s unrouted count after zone refill. `execute_pcb_script` requests approval. Added copper must reduce the unrouted count. The local checks cover edges, holes, keepouts, pads, vias and tracks on supported boards with straight tracks and inner planes. They cannot certify the board or replace desktop KiCad DRC.

## Check your changes

The [development guide](development.md#pcb-and-schematic-tests) lists the tests for placement, routing, schematic sync and the OLED workflow. For hardware, check the schematic and run desktop KiCad’s electrical and design rule checks. The [simulator](simulation.md) can show a working LED even if its physical connection is incomplete.

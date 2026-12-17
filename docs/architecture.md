# Architecture

[Claude CAD](../README.md) runs the editors, compiler, ESP32 emulator and 3D views in one browser tab. [`site/ui.js`](../site/ui.js) connects them. The default board boots without a model call. The schematic, the open PCB and the board running in Simulator can each represent a different stage of an edit.

## Follow a change through the code

Take the [guide’s](../site/walkthrough.js) request to add a second button and LED.

1. **Choose the connections.** Claude calls `get_schematic`, reads the available GPIOs and writes a script to add the parts and connect their pins. The [schematic worker](../site/schematic-worker.mjs) returns operations. The [host](../site/schematic.mjs) checks them and edits a copy of the sheet. A second [KiCad session](../site/schematic-editor.js) opens that copy and verifies the resulting pin nets.
2. **Review the schematic.** Applying the sheet starts a separate [PCB update](../site/assistant/pcb-review.js). The browser transfers supported changes to a copy of the PCB. For new parts, the default is to place and route them. The [layout planner](../site/pcb-layout.mjs) tries candidate placements and front-layer routes. The [multilayer router](../site/pcb-multilayer.mjs) can use vias and the back layer for blocked connections.
3. **Review the PCB.** The [KiCad bridge](../site/kicad/bridge.js) applies the plan to the preview and reads back the result, including the unrouted count. Applying promotes that preview to the open PCB. Discarding it leaves the approved schematic ahead of the board.
4. **Test the firmware.** The [simulator tools](../site/assistant/simulator.js) pick up the new board. Claude reads `main.c`, proposes edits, builds them, presses the new button and can compare GPIO edges, serial output and LED state. The preview runs before approval.
5. **Check the case.** Opening Mechanical measures the updated assembly. If **Follow PCB** is on, the existing enclosure script gets the new dimensions and part positions. A script that only cuts a hole for the first button may still need an edit.

## Assistant state

The [chat coordinator](../site/assistant.js) owns the conversation and pending approvals. The [dispatcher](../site/assistant/tools.js) runs [tool calls](../site/claude-tools.json) in the browser and returns results to Claude. Each turn gets fresh [schematic and component](../site/assistant/parts.js) and [PCB](../site/assistant/pcb.js) handlers. A generated footprint draft can carry over between turns. Placement and routing snapshots expire at the end of the turn, and a manual board edit can invalidate them sooner.

**Continuing after review.** Claude can supply a `next_step` with a schematic, PCB or firmware proposal. When the turn finishes, the app saves the plan in memory and enables the review controls. When a schematic change triggers a PCB update, the browser prepares that preview locally and waits for the second approval before resuming Claude.

Claude can test and revise a running firmware preview. If it requests an editor operation that requires approval first, the app pauses and records the remaining work. Applying a proposal with a pending plan starts a fresh model request with the original prompt, attachments and recent history. Claude can inspect the new state instead of replaying old tool arguments. Each follow-up uses the selected connection and counts toward usage. Discarding stops the chain. The limit is eight automatic follow-ups.

## How edits become visible

| Edit | What happens on review |
| --- | --- |
| Schematic or PCB update from schematic | Apply replaces the corresponding editor with the checked preview, resetting that editor’s undo history. Discard closes the preview. |
| Direct PCB edit, such as moving an LED | [PCB review](../site/assistant/pcb-review.js) checks the editor identity. The bridge checks the board source, then calls `kicadPluginEditItems` in the live editor. KiCad keeps its undo history. A zone refill can add a second undo step. |
| Firmware | The [firmware tools](../site/firmware-tools.js) require a current source read. Apply copies the preview into the original Monaco document as one undoable edit. Discard restores the previous source and reboots the previous image. |
| Enclosure | [Enclosure review](../site/assistant/enclosure.js) saves the previous design before staging a new one. Discard restores it. Apply keeps the new design and makes the previous one available for undo. |

The [KiCad frame loader](../site/kicad-frame.js) shares a compiled WebAssembly module, script and icons across the tab. Each editor or temporary preview has its own instance, memory, filesystem and undo stack. Download the files you want to keep before reloading the page.

If a PCB update from the schematic stalls during preview startup, the app checks that the source designs are unchanged and retries once locally. If the update fails, use **Retry PCB update** when available or ask Claude to sync the current sheet. [PCB editing](pcb-editing.md#what-transfers) lists the supported changes.

**Which board does a tool see?** General queries such as `get_board` and `get_component` can inspect the current design without switching tabs. Placement, routing and package tools open the PCB editor. Mechanical can render unsaved PCB edits without changing the running simulation.

Switching to Simulator or calling a firmware or simulation tool asks the [PCB editor](../site/pcb-editor.js) for changes in the live board, including manual edits. A pending PCB sync preview stays separate. The browser rebuilds the 3D board and compares the control bindings and device definitions. Moving a button or rerouting a trace can leave the ESP32 running. Changing a GPIO or peripheral program restarts it. If the set of pulled-up device inputs changes, the app can recompile the last running source while preserving unsaved text in Monaco.

## What runs where

The [KiCad bridge](../site/kicad/bridge.js) checks for cross-origin isolation, `SharedArrayBuffer` and WebAssembly JavaScript Promise Integration (JSPI). [Caddy](../demo/Caddyfile) and the [local server](../server.py) supply the isolation headers. On GitHub Pages a [service worker](../tools/pages/isolate.js) adds them. The interactive 3D view requires WebGL 2.

| Connection | Request path | Credentials |
| --- | --- | --- |
| Sponsored demo | Browser → [demo proxy](../demo/proxy.mjs) → Anthropic | Server-side API key and a [password-protected session](../demo/access.mjs) |
| Personal API key | [Browser client](../site/claude-api.js) → Anthropic | [Tab storage by default](../site/claude-key.js), with optional device storage |
| Local Claude Code | [Browser stream](../site/assistant/local-chat.js) → [Python server](../server.py) → [Claude Code adapter](../copilot.py) → configured provider | Local CLI authentication |

The API client sends tool results back through the Messages API. The local adapter exposes the tools to Claude Code over MCP and relays calls to the browser. Requests can include prompts, PDFs and tool results such as board measurements, firmware source, images and traces. See [connection and storage settings](deployment.md#claude-in-the-static-demo) and [local chat and privacy](development.md#local-chat-and-privacy).

[One-shot scripts](../site/quickjs-eval.mjs) run in disposable QuickJS workers with time and memory limits. They return data for the host to validate. For example, a [PCB script](../site/pcb-worker.mjs) returns operations such as `moveBy` and `reroute`. The [routing code](../site/pcb-routing.mjs) checks them against the original board snapshot before preparing a preview. [Peripheral programs](../site/peripheral.mjs) keep a QuickJS context per part in a shared worker for the life of a simulation. Resetting the emulator clears their state.

## From the PCB to the simulator

[The board reader](../site/kicad.mjs) parses the native PCB file and looks for one ESP32-S3-WROOM-1 or ESP32-S3-WROOM-1U module. It derives GPIO numbers from pad functions. For example, `IO17_10` denotes GPIO17 on package pad 10. Control centers come from rotated pad coordinates relative to Edge.Cuts. This works locally without a model call.

The loader targets Bench 01 and compatible revisions. It expects one closed outline, dimensions up to 250 mm per side and front-side placements with known or generated component bodies. A standalone PCB import has no associated schematic.

[Package recognition](../site/controls.mjs) identifies supported switches, LEDs and a three-pin jumper. The reader follows each button to ground and a GPIO, each LED through one series resistor to a GPIO, and each jumper end to a GPIO with the center grounded. These controls are optional and require distinct GPIOs. Space and `press_button` default to the first button in reference order.

[Programmable parts](../site/component.mjs) declare their input and output pads. The browser resolves them to MCU pins, supply rails or nets driven by other models. **Simulation follows pad assignments.** An unrouted signal can work in the simulator. Run desktop KiCad DRC to check the copper. The model is digital and does not calculate voltages, currents or analog effects.

### Firmware compilation

The default example boots a bundled binary. On the first build, a [compiler worker](../site/compiler/build.js) loads Clang and LLD (about 22 MB compressed), SDK headers and a prebuilt ESP-IDF 5.5.5 runtime. It reuses the compiled WebAssembly module on subsequent builds. The build itself runs in a WASI in-memory filesystem. For pulled-up peripheral inputs, a [simulation-only prelude](../site/compiler/gpio.mjs) makes GPIO direction changes visible in the trace.

[Clang and LLD](../site/compiler/compile.mjs) compile a single C translation unit for Xtensa and link it against the SDK symbols exposed by the runtime. The worker copies the linked sections into a fresh runtime image and updates its checksum and SHA-256 digest. The [linker script](../tools/pack-runtime.py) reserves 32 KiB for code and literals and 16 KiB for data, read-only data, globals and the entry address. The available API covers a subset of ESP-IDF, including GPIO and FreeRTOS calls.

The [runtime](../runtime/main/main.c) prints `BENCH: entering app_main` just before calling the user’s function. The UI uses that line to confirm startup. Testing what the firmware actually does is a separate step.

### Signal path

On Rev A, pressing SW1 drives GPIO5 low in [esp32sim](../site/board.js). The [example firmware](../site/main.c) polls every 5 ms. Grounding GPIO6 selects Hold, grounding GPIO7 selects Pulse, and leaving both high selects Toggle. The input queue stretches short button clicks so the firmware can sample them.

The emulator reports timestamped GPIO edges independently of UART output. The [peripheral worker](../site/peripheral-worker.mjs) feeds those edges into the relevant programs. The [default LED program](../site/model/led.json) reads both terminals and updates the 3D lens. Generated programs can also change colors, move named shapes, draw monochrome pixels or drive other pins.

For signals back to the ESP32, the [emulator worker](../site/engine/worker.js) converts simulated microseconds into [CPU cycle deadlines](../site/gpio-timeline.mjs). That gives the firmware time to run between encoder phases even when several arrive in one batch. Late delivery can delay a waveform. Short pulses can still fall between polls, and the bridge does not guarantee synchronous bus responses. See [programmable parts](simulation.md#programmable-parts).

### Board geometry

Bundled examples start from [cached geometry](../site/pcb-editor.js) when the SHA-256 digest matches the PCB source. Otherwise a temporary KiCad instance regenerates it. For an edited board, the bridge serializes the live PCB and reads its geometry through `kicadPluginBoardGeometry`.

[Three.js](../site/substrate.js) extrudes a single Edge.Cuts outline with cutouts, pad holes, slots and via drills. It textures both faces with outer copper, pads, stored zone fills and silkscreen. Press **B** in KiCad to refresh fills. The rendering approximates the solder mask and pad finishes, treats vias as through-drilled and omits inner copper.

[The assembly loader](../site/assembly.js) uses `Bench-01.glb` as a component library. [Mesh metadata](../site/model/meshes.json) maps footprints to source nodes, switch faces and LED lenses. Generated packages can carry their own geometry and program in the footprint’s `Bench model` property. The bridge keeps compact identifiers in the editor and restores the payloads on export. See [KiCad library licensing](https://www.kicad.org/libraries/license/).

### Mechanical fit

[Mechanical](../site/mechanical.js) measures the assembly and passes the [outline, mounting holes, anchors and component bounds](../site/enclosure.mjs) to the case script. QuickJS produces a list of operations that the [CAD worker](../site/cad-worker.mjs) validates and executes with Manifold. Turning off **Follow PCB** freezes the script’s board inputs. Fit checks still use the current assembly.

The worker measures gaps and intersection volumes between case solids, an extruded board outline with mounting holes, and component bounding boxes. The detailed component meshes are for display. A clean report does not establish connector access, button travel, manufacturing tolerances or printability. See [mechanical design](mechanical.md#check-clearances) and [the Rev B wiring exercise](simulation.md#diagnose-the-rev-b-led-failure).

# Firmware and simulation

[Claude CAD](../README.md) starts with the Bench 01 Rev A board. You can follow the button press from the emulated GPIO to the LED without using chat. See [architecture](architecture.md#from-the-pcb-to-the-simulator) for the signal path and compiler limits.

[Change the pulse duration](#change-the-pulse-duration) · [Guided walkthrough](#guided-walkthrough) · [Rev B](#diagnose-the-rev-b-led-failure) · [Shift register](#try-a-generated-74hc595-shift-register) · [Encoder](#try-a-generated-rotary-encoder) · [Simulation API](#programmable-parts)

## Change the pulse duration

1. Press the orange SW1 button or hold Space with the editor unfocused. In Pulse mode the LED lights for 500 ms.
2. In the Monaco editor change `#define PULSE_MS 500` on line 2 to `#define PULSE_MS 2000`. Click **Build & Run** or press Cmd+Enter on Mac or Ctrl+Enter elsewhere.
3. Press the button again and compare the GPIO traces. The LED stays high for two seconds. Serial monitor shows the firmware's UART0 messages with approximate emulator timestamps.
4. Introduce a typo and rebuild. Compiler diagnostics appear in the editor. A failed compile or link leaves the running firmware alone.
5. **Reset** restarts the current image. **Restore example** replaces the editor contents, then **Build & Run** applies them. Edits and the last built image live in tab memory. Use **Download C** to keep edits before reloading.

## JP1 jumper

Click a gold pin to move the blue shunt to that side. Click the shunt to remove it. When it is off, click either outer pin to install it. The selected position survives Reset and Build & Run. Reloading the page restores the default position on pins 2–3.

| Shunt | GPIO 6 | GPIO 7 | Example firmware |
|---|---|---|---|
| Off | HIGH | HIGH | Toggle on each press |
| 1–2 | LOW | HIGH | Hold while pressed |
| 2–3 | HIGH | LOW | Pulse for PULSE_MS |

Pin 2 is ground. The browser models each connection as a digital input and drives unbridged pins high to represent the example's pull-ups. The sidebar reads the pin levels from the emulator and the mode from the firmware's MODE message on UART0. A custom program can interpret the same jumper differently.

## Guided walkthrough

The Claude sidebar opens with a three-step **Guide**. Choose a suggested prompt to put it in the composer, edit it, then press Send when you’re ready. Drafting a prompt makes no model request. You can reopen the guide from the chat header without clearing the conversation.

1. In **Simulator**, press the orange SW1 button. Watch the LED pulse and compare the GPIO trace with the **Serial monitor**. Open **main.c** to see the firmware in Monaco. Try the prompt to add a second independent button and LED. Review the edits in KiCad and test the firmware.
2. In **Mechanical**, ask for a case sized from the current PCB. Compare **Exploded** with **Assembled** and leave **Follow PCB** enabled.
3. In **OLED display**, select **Attach both PDFs & draft prompt**. The guide adds the [module drawing](../site/datasheets/ER-OLEDM0.96-1_Series_Datasheet.pdf) and [controller datasheet](../site/datasheets/SSD1306.pdf) to the same attachment list as the paperclip. Review the proposals, check for a cow on the simulated screen and inspect the updated enclosure in **Mechanical**. The case rebuilds from the board measurements used in its script. Claude may need to adjust the display cutout separately.

The review buttons appear after Claude finishes checking a preview. In the firmware review, **Apply & continue** keeps the running build and resumes the work listed above the diff. **Apply firmware** keeps the build without another model request. **Discard** restores the previous firmware and cancels the pending step. The enclosure has its own review.

The guide attaches the complete [EastRising module datasheet](https://www.buydisplay.com/download/manual/ER-OLEDM0.96-1_Series_Datasheet.pdf) and [Solomon Systech SSD1306 datasheet](https://cdn-shop.adafruit.com/datasheets/SSD1306.pdf). Both static builds include local copies of the two PDFs.

## Try the example boards

The localhost links below assume [the static preview](development.md#static-preview). On the [hosted demo](https://demo.taco.cc/) or Python server, append the same query string to the workspace URL.

**Display demo.** Append `?demo=display` to the workspace URL. The browser loads a saved design and compiles the editable counter firmware. Press SW1 to count from 0 through 9. Try changing the digit bit masks in `main.c`, rebuilding, then checking the lit segments against **KiCad wiring**. The schematic and PCB tabs show the same design.

**Shift register demo.** Append `?demo=shift` to try a programmable chip driving the display through three GPIOs. Hold SW1 to shift the next digit and release to latch it. [How the model works](#try-a-generated-74hc595-shift-register).

The example boards start with saved Claude generations. They do not call Claude on load. The original LED mesh uses a [saved program asset](../site/model/led.json) until you replace it. Downloaded boards store generated geometry and programs in each footprint’s hidden `Bench model` property. The live KiCad editor uses a short identifier to keep dragging responsive. Claude CAD holds every model revision in memory for undo and restores the full data when you download the board. The [seven-segment display](../tools/fixtures/lts5001.json), [rotary encoder](../tools/fixtures/pec11r.json) and [shift register](../tools/fixtures/595.json) have reproducible generation inputs. No part-specific electrical model runs in the renderer. Emissive outputs, shape movement and digital pin changes come from the running program. SW1 and JP1 remain built-in board controls.

For older exports containing a transition table or truth table, the geometry still loads. Select that part in **Simulation code** and generate JavaScript to restore simulation.

## Diagnose the Rev B LED failure

Open [Rev B](http://127.0.0.1:6094/claude-prototype/?demo=rev-b) after starting the Pages preview, or append `?demo=rev-b` to the hosted URL. You can also choose **KiCad wiring → Try Rev B** with the original firmware. Press SW1. The serial monitor reports LED ON while D1 stays dark.

In the Claude sidebar choose the LED troubleshooting prompt and send it. Claude independently selects the tools, proposes the edit and tests the result. A working repair changes the LED output from GPIO17 to GPIO18. In Pulse mode, SW1 should produce a 500 ms pulse on GPIO18 even though the serial log looks the same before and after.

**Review the change** in the sidebar and press SW1 to try the running preview. **Apply firmware** accepts the change as a single undoable editor edit. **Discard** restores your prior editor buffer and reboots the previous image. A reboot resets runtime state. The jumper stays where it was last placed. Resolve the firmware preview before changing boards or opening Mechanical. Download C to keep a copy beyond this tab.

The simulator tools are `read_simulator`, `get_firmware`, `press_button`, `interact_component`, `set_jumper` and `build_firmware`. Button tests measure emulated time and sample GPIO edges independently of UART0. The build tool requires a fresh read of main.c and unique text replacements. It runs the same browser compiler and emulator as **Build & Run**. It cannot flash physical hardware.

### Try a wiring mismatch manually

1. Open **KiCad wiring**. Follow D1 through R1 to U1 pad 10 and GPIO17.
2. Select **Try Rev B**. The second routed KiCad board moves D1 to U1 pad 11. The GPIO trace now follows GPIO18. The simulator restarts the same program.
3. Press SW1. Check the serial monitor. The firmware reports LED ON while the lamp stays off because the program still drives GPIO17.
4. Change the LED macro in main.c from `GPIO_NUM_17` to `GPIO_NUM_18` and select **Build & Run**. Press the button again. D1 and its trace now respond.
5. Reload the page to reset both board and firmware, or choose **Restore Rev A** to switch only the board.

## Show Claude generating a simulation

Open **Simulator → Simulation code**. Select a part to see the JavaScript currently running in its QuickJS context and its live state. **Press SW1** drives the same emulated switch as the orange button on the board. Controls beside it send actions to the selected program.

1. Start with [the shift register board](http://127.0.0.1:6094/claude-prototype/?demo=shift). Select **U3**, hold **Press SW1** and watch the shift byte change. Release the button to update the latch. Select **DS1** to see the segment levels on the other end of the eight resistors.
2. Select **D1 → Generate with Claude**. The button prepares a prompt. Add “Count each time the LED turns on in state.turnOns, starting at zero.” Optionally attach a PDF, then send. This makes a real Claude request using your configured connection. The package tool omits the existing script by default.
3. Inspect **Generated JavaScript** in chat. Choose **Apply in KiCad**, then **Simulator**. Open **Simulation code → D1** and press SW1. Look for the new counter in **Live state**. Download the edited PCB to retain changes across reloads.
4. On the [encoder board](http://127.0.0.1:6094/claude-prototype/?demo=encoder), select **SW4**. Try the turn and click actions. The program produces quadrature edges and firmware counts them.

## Try a generated 74HC595 shift register

Open [the shift register demo](http://127.0.0.1:6094/claude-prototype/?demo=shift) after starting the Pages preview, or append `?demo=shift` to the local server URL. The browser compiles [shift.c](../site/model/shift.c). Hold the orange SW1 button. The ESP32 clocks eight bits into U3 while DS1 continues to show the previous digit. Release SW1 to pulse the latch and update the display. Open **Simulation code → U3** to inspect the running program. The trace spaces GPIO transitions by event order for readability. It is not a timing measurement.

Claude generated the [footprint, geometry and peripheral program](../tools/fixtures/595.json) from the [TI SN74HC595 datasheet](https://www.ti.com/lit/ds/symlink/sn74hc595.pdf). The demo uses a separately prepared [schematic](../site/model/Bench-01-shift.kicad_sch), [PCB](../site/model/Bench-01-shift.kicad_pcb) and C firmware. GPIOs 9, 10 and 11 drive SER, SRCLK and RCLK. QA through QH feed the existing active-low display through R8–R15. SRCLR is high and OE is low. Pin 9 is the unused cascade output. The model starts both registers at zero for repeatable runs. The narrow SOIC lands are estimates from the package drawing. Verify the land pattern, electrical design, bypassing and display current before fabrication.

To regenerate the behavior, attach the TI PDF in this demo and ask Claude “Read U3 and replace its simulation program from the datasheet. Keep the existing footprint, wiring and 3D model. Expose the shift and latch bytes in state.” Review the proposed code, apply the model in KiCad and choose **Simulator**. The existing schematic tools have limited support for rewiring populated circuits. This demo starts with the shift register already connected.

Run `node tools/test-peripheral.mjs` for the circuit and isolation checks. Run `node tools/test-shift.mjs` against the Pages preview to regenerate the part from saved tool arguments, compile the firmware, check both clocks, count through all digits and reopen the design in KiCad.

## Try a generated rotary encoder

Open [the encoder demo](http://127.0.0.1:6094/claude-prototype/?demo=encoder) after starting the Pages preview, or append `?demo=encoder` to your hosted URL. The browser builds [encoder.c](../site/model/encoder.c) for the ESP32-S3. Drag on the shaft, scroll over it, or use the arrow keys while it has focus. One detent counts up or down on DS1. Click the shaft to reset the count. SW1 still increments it. The small plots beside the contact labels show the last 1.5 seconds of GPIO edges.

To try generation yourself, start with [the display board with room for a dial](http://127.0.0.1:6094/claude-prototype/?demo=encoder-start). This copy moves SW1 and its traces toward the top and shifts the lettering. Attach the [Bourns PEC11R PDF](https://www.bourns.com/docs/Product-Datasheets/PEC11R.pdf) in **Ask Claude**. Try this request.

> Add a PEC11R-4215F-S0024 with a push switch. Use the bottom drawing on page 2 and the timing diagram on page 3. Create its footprint, 3D shaft with an indicator stripe, and interactive model. Remove JP1 to make room. Connect A, B and the switch to separate spare GPIOs with firmware pull-ups. For this simulation, approximate the two mounting tabs with 2.6 mm unnumbered round holes. Place and route the part.

Approve the schematic, then the PCB. Ask Claude to read the new wiring, count up and down on DS1, reset on push and test all three actions. New generations can use different pins. The [saved generation inputs](../tools/fixtures/pec11r.json) include the footprint and the three scripts for the model, interactions and schematic. The included example uses GPIOs 4, 15 and 16 for A, B and the push contact. Claude generated the footprint, model, behavior and wiring from the PDF. The demo uses a separately written firmware example. Verify the orientation, hole dimensions and slots against the manufacturer drawing before fabrication. The round mounting holes are a simulation approximation.

The encoder program defines its idle levels, detents, contact sequence, click duration and shaft transforms. The host maps gestures to actions and forwards output changes to emulated GPIOs. This example spaces transitions by 50 ms of simulated time and holds a click for 120 ms so polling firmware can observe the contacts. `interact_component` returns measured GPIO edges and outputs. Run `node tools/test-interactions.mjs` for state and wiring checks or `node tools/test-encoder.mjs` against the Pages preview for the full interaction test.

## Programmable parts

Use `create_component_program` after `create_component_model` for a new part, or after `get_component_package` for a mounted model. Declare distinct input and output pad numbers as strings. Include power pins where relevant. Each part gets a persistent QuickJS context inside a worker for the duration of the run. Resetting or rebuilding creates fresh state. Imported PCB files with programs require confirmation. The program is stored with its geometry in the hidden `Bench model` property.

- Read digital levels with `read(pin)`. Register callbacks with `onChange`, `onRisingEdge` and `onFallingEdge`. Use `drive(pin, 0 | 1 | null)` to change an output or release it.
- Store observable data in `state`. Schedule callbacks in simulated microseconds with `after(us, fn)` and query time with `now()`. Declare UI actions with `events` and handle them with `onInteraction(name, fn)`.
- Light emissive shapes with `emit(name, boolean)`. Change named 3D shapes with `setMaterial(name, "#rrggbb")` or `setTransform(name, [x,y,z], degrees)`. Use `draw('Screen', rows)` to show a monochrome framebuffer on a named shape and the instrumentation panel. In both 3D views row zero is the top of the package and the lit color controls the pixel tint. The original `draw(rows)` syntax selects an illuminated display shape or a sole emitter automatically. Use the explicit name when a package has multiple emitters. Claude can inspect the levels, state and outputs with `read_simulator` and use `interact_component` to send actions.
- Each program has an 8 MiB heap limit, a 25 ms callback budget and up to 32 declared pads. The worker checks messages and bounds timers and propagation. No browser bindings are exposed inside QuickJS. A failed program stops the run and reports the error in **Serial monitor**.

### Electrical and timing limits

The digital model recognizes pull-ups from a resistor between the GPIO net and 3V3. Inspect `read_simulator.devices` or the wiring panel for the resistor reference. For bit-banged I²C, use `GPIO_MODE_INPUT_OUTPUT_OD` with `gpio_set_level` to pull low or release. On pulled-up device inputs the simulation build also translates input/output direction switching into observable open-drain transitions and keeps the output latch value. This applies to `gpio_config`, `gpio_set_direction` and `gpio_set_level` in the browser compiler. The downloaded C source stays unchanged. Register-level direction changes, shared-bus arbitration, rise times and synchronous ACK handling remain outside this model.

The simulator follows KiCad net assignments, including a single series resistor. It supports one programmable output per net and up to eight programmable packages. Inputs from the ESP32 use ordered GPIO edges. Outputs back into esp32sim use its active-low contact interface, so use firmware pull-ups. Those inputs are asynchronous. Timers can lag the emulator while trace batches arrive. The simulator does not guarantee bus turnaround timing, analog behavior or physical copper continuity.

For new components, start with [a footprint drawing](pcb-editing.md#build-a-part-from-a-drawing) or [model an existing package](pcb-editing.md#model-a-part-from-a-datasheet). For the end-to-end OLED test, see [development](development.md#oled-workflow).

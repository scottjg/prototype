# Claude CAD

[Open the hosted demo](https://demo.taco.cc/) in desktop Chrome with WebGL 2 and enter the shared password. You can use the editors and simulator without an API key. Chat uses sponsored credits when available or [your own Anthropic key](docs/deployment.md#claude-in-the-static-demo).

Claude CAD lets you change an ESP32-S3 circuit board, its firmware and its enclosure in one browser tab. Try adding a display from a datasheet. Claude can propose the wiring, write the display simulator and update the firmware. You can then watch the firmware draw on the display and check whether the screen lines up with the opening in the case.

![Claude CAD running the ESP32-S3 example with SW1, the LED, live GPIO traces, editable C firmware and the guide](docs/assets/simulator.png)

## Try it

1. **Simulator** — Press the orange SW1 button. The LED pulses for half a second. Change `PULSE_MS` in `main.c` from `500` to `2000`, select **Build & Run** and press SW1 again. Compare the GPIO trace with the serial output.
2. **Mechanical** — In the sidebar guide, choose **Mechanical →** and send the case design prompt. Review and apply the case, then compare **Exploded** and **Assembled**. Leave **Follow PCB** on.
3. **OLED display** — On the last step of the guide, select **Attach both PDFs & draft prompt**. Review the prompt and press **Send**. Approve each change separately. Look for the cow on the simulated display, then check the window in the lid.

Reopen **Guide** from the chat header at any time. [See the full walkthrough](docs/simulation.md#guided-walkthrough) for the second button and LED, review steps, OLED datasheets and example boards.

**Save before reloading.** Download the edited files you want to keep. KiCad’s **File → Save** writes to the tab’s virtual filesystem.

## Run locally

Run the included Python 3 server from the repository root.

```sh
python3 server.py
```

Open [the local workspace](http://127.0.0.1:6092/). The browser assets are included. This server uses a signed-in Claude Code CLI for chat. See [development setup](docs/development.md) for subscription mode and the static API-key preview.

## How it works

```mermaid
flowchart LR
    H["KiCad schematic"] -->|Apply PCB update| K["KiCad PCB"]
    K -->|Pad nets| S["Digital peripherals"]
    C["C firmware"] -->|Clang and LLD| E["Emulated ESP32-S3"]
    E <-->|GPIO| S
    K -->|Geometry| V["3D board"]
    S -->|Lights, pixels and motion| V
    V -->|Measurements| M["Enclosure script"]
    M -->|Manifold| P["Case and fit checks"]
```

Claude calls [tools](site/claude-tools.json) to inspect the design and propose changes. You review schematic and PCB changes separately. Firmware previews run on the emulated ESP32 and case previews appear in Mechanical so you can test them before accepting. The browser runs KiCad, the C compiler, the emulator and the 3D renderer. Generated design scripts and peripheral programs run in QuickJS workers. [Architecture and review flow](docs/architecture.md) explains what the model sees and when edits take effect.

**Prototype limits** — Start with the included Bench 01 board or a compatible revision. You can replace or remove the sample controls. The simulator follows assigned nets even across unrouted traces. It models digital behavior only. Run electrical and design rule checks in desktop KiCad before fabrication, then verify behavior on the physical board.

## Tests

Use Node.js 22 or newer, npm and desktop Google Chrome. Both suites use simulated Claude responses and require no API credits.

```sh
npm ci
npm test
npm run test:demo
```

## Guides

| Guide | What it covers |
| --- | --- |
| [Architecture](docs/architecture.md) | Source files, tool calls, approvals and data flow |
| [Simulation](docs/simulation.md) | Firmware, GPIOs, generated peripherals and the Rev B debugging exercise |
| [PCB editing](docs/pcb-editing.md) | Schematics, footprints, placement, routing and export |
| [Mechanical design](docs/mechanical.md) | Enclosure scripts, fit checks and STL export |
| [Development](docs/development.md) | Local setup, tests and rebuilding assets |
| [Deployment](docs/deployment.md) | Sponsored demo, API keys, GitHub Pages and hosting requirements |

Built with PCBJam’s KiCad WebAssembly port, esp32sim, Clang/LLD, Monaco, Three.js, Manifold and QuickJS. See [dependencies and acknowledgments](docs/development.md#dependencies-and-acknowledgments) for sources, licenses and build notes.

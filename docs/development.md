# Development

Run commands from the repository root. For a tour of the application, see the [README](../README.md). For the browser and server boundaries, see [architecture](architecture.md).

## Python server

Use Python 3 for the local workspace. No npm install or firmware build is required to open the sample.

```sh
python3 server.py
```

Open [the local workspace](http://127.0.0.1:6092/). To launch the browser automatically, run `python3 server.py --open` or double-click **Open Claude CAD.command** on macOS. Use `python3 server.py --port 6095 --open` for a second copy. Local chat is optional.

### Claude Code subscription

To use the same port in subscription mode, stop the regular server first. Run `npm run start:subscription` (or `python3 server.py --subscription`) and open [the local workspace](http://127.0.0.1:6092/). The chat footer shows your Claude Code plan. If prompted, run `claude auth login` and sign in with your Claude subscription, then reload. This workspace is separate from the static preview on port 6094. Unsaved changes stay in their original tab.

Subscription mode checks the Claude Code login before each `claude -p` request and stops if it cannot verify a Claude plan. It ignores shell API keys and skips user and project settings. The [Claude plan usage limits](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans) apply. To prevent paid overages, keep [usage credits](https://support.claude.com/en/articles/12429409-manage-usage-credits-for-paid-claude-plans) disabled in Claude settings.

### Local chat and privacy

`server.py` listens on loopback. `copilot.py` runs a restricted Claude Code process with only the Claude CAD MCP tools. Set `BENCH_MODEL` to change the initial model for new local tabs. Without `--subscription`, billing follows the CLI’s normal authentication settings, which may include an API key. Prompts, up to ten previous conversation entries, and tool results requested by Claude go to the model provider. Those results may include board details, enclosure source, a rendered assembly image, current firmware source, simulator logs and GPIO traces. The raw PCB file stays in the browser. Credentials stay outside the browser. The server checks for the CLI executable at startup of the page. A valid login is required for actual messages.

Keep this local adapter private. The static demo uses the [browser API flow](deployment.md#claude-in-the-static-demo) and shares the tools in `site/claude-tools.json` and model settings in `site/claude-models.json` with the local adapter.

## Static preview

Use Node.js 22 or newer, npm and a local installation of Google Chrome. This build uses a [personal API key](deployment.md#claude-in-the-static-demo). The automated tests supply their own test credentials.

```sh
npm ci
npm test
npm run preview
```

Open http://127.0.0.1:6094/claude-prototype/ to test the static build under a project path. The preview serves only `dist/`. The first visit may reload once to activate a service worker scoped to the project. It supplies the isolation headers KiCad needs and does not cache the application. If service workers are blocked, open the page directly in desktop Chrome or use the Python server.

The Python server uses `site/`. The static preview serves `dist/`. Rebuild after editing static sources. Both test suites below replace `dist/`, so restart `npm run preview` to return to the personal-key build after testing the demo.

## Formatting

After `npm ci`, run `npm run format:check` to check JavaScript, HTML and CSS or `npm run format` to apply Prettier. The scripts target `site/`, `demo/` and `tools/`. Keep vendored code, generated assets and checksum-pinned KiCad files in `.prettierignore`.

For Python, install Ruff separately (tested with 0.14.10). Run `ruff format --check server.py copilot.py tools/*.py` to check formatting or omit `--check` to apply it.

## Run the tests

| Command | Coverage |
| --- | --- |
| `npm test` | Browser build, editor workflows, firmware, simulation, placement, routing and export |
| `npm run test:demo` | Proxy authentication, billing fallback, walkthrough, approvals and KiCad recovery |
| `python3 -m unittest tools/test_subscription.py` | Local subscription checks with simulated CLI responses (Python 3.11+) |

**Build checks.** `npm test` checks GPIO inference, builds the site, then exercises first visit, refresh, key management, streaming chat with simulated API responses, Rev B troubleshooting, KiCad editing and undo, firmware compilation and simulation, and STL exports under a subpath. It makes no model calls. `npm run build` verifies the engine checksums, checks both PCB samples against the projects under `boards/`, and creates the deployable tree. Compressed assets use a final `.bin` extension there to preserve their exact bytes.

The npm suites start their own preview servers. The standalone commands below may need an existing server. Use `npm run preview` for the Pages preview on port 6094 and `python3 server.py` for the local workspace on port 6092. Tests with `--live` send requests through your Claude account and may incur charges. For tests expecting port 6095, start `python3 server.py --port 6095` separately.

### OLED workflow

Run `npm run build` and `node tools/test-resize.mjs --oled` to replay a four-pin display, two pull-ups, two routing strategies and a bit-banged framebuffer transfer in Chrome. The test uses scripted tool calls, a reconstructed footprint and a generated SSD1306 model. It checks automatic continuation from resize through schematic, PCB, routing and firmware approvals into an enclosure preview, a rejected via, copper connectivity, compiler output, emulated GPIO delivery and the displayed cow. It also measures Chrome renderer CPU while the PCB update awaits approval and after the display settles. The test fails if idle usage stays above 1.8 logical cores during either sample. For dense GPIO bursts, the simulator recovers missing events from the emulator’s bounded waveform history. `read_simulator` returns the rendered pixels and an image after an optional `wait_ms` delay. This digital simulation only models writes. It does not verify bus acknowledgements or hardware timing.

### PCB and schematic tests

For instructions on making these changes manually, see [PCB editing](pcb-editing.md).

Run `node tools/test-schematic.mjs` with the Pages preview open for the display integration test. It uses a deterministic ten-pin fixture, real KiCad sessions and a test-only model response. The test checks all 16 display signals, through-vias, original copper and zero unrouted connections. The test forces a worker startup failure and checks that the script executes once with an explicit reference that differs from the footprint prefix. Use `--cold` to start in the simulator, remove JP1, add the display, two LEDs and a button together, then check placement, routing and both 3D views. Add `--resume` to place and route on front copper first, then complete the four remaining signals without moving parts. Use `--webkit` for WebKit or `--live` with the local Claude adapter on port 6095 for the resistor change.

Run `node tools/test-redesign.mjs` against the local Pages preview to exercise repeated updates, removal, discard and retry. Use `--webkit` for WebKit or `--live` with the local Claude adapter for the redesign prompt.

With the Pages preview running, `node tools/test-footprint.mjs` checks the PDF request, footprint download, approval, new switch, surface-mount test point, board export and simulator. Add `--webkit` to check WebKit. With the local Claude Code adapter on port 6095, `--live` sends the test drawing and sample board data to Claude.

With the Pages preview running, `node tools/test-add.mjs` checks a resistor preview, independent button wiring, export, simulator and a temporary firmware change. Use `--webkit` to exercise WebKit or `--live` with the local Claude adapter on port 6095 for a real model call.

**Testing.** With the local Claude Code adapter running on port 6095, run `node tools/test-routing.mjs --live` for the combined edit or append `--repair` for a separate 4 mm move followed by a routing request. Both use a real Claude session and a fresh copy of the sample. The regular `npm test` suite feeds test responses through the same browser sandbox, KiCad export and Undo checks without calling a model.

With the Pages preview running and Playwright WebKit installed, run `node tools/test-routing.mjs --webkit` to check the Safari preview path. This test also moves D1 by 7.25 mm, applies the move, then asks for a reroute in a separate turn. Keep the temporary KiCad frame inside the viewport so WebKit processes queued edits.

### Other focused tests

- With the static preview running, `node tools/test-firmware.mjs` tests the Rev B prompt using mocked Messages API responses with real builds, failed compilation, jumper changes, LED traces, apply and discard. To run the live sample using your Claude Code account, start `python3 server.py --port 6095` and run `node tools/test-firmware.mjs --live`.
- With Playwright and Chrome installed, run `node tools/test-cad.cjs` to check sandbox limits, preview recovery, custom meshes, fit warnings and export. Add `--live` to run a full Opus enclosure design from scratch instead using your signed-in account.
- With Playwright and Chrome installed, run `node tools/test-chat.cjs` for source validation, fit warnings, preview, apply, undo and discard. Add `--live` to send a real geometry question using the local Claude Code login.
- With Playwright and Chrome installed, `node tools/test-mechanical.cjs` checks a test fixture’s exported STLs for closed edges, exercises the case button and checks tab state. The PCB test compares frozen and following design inputs after moving D1.
- `node tools/test-pcb.cjs` tests loading, downloading, moving D1, applying the live PCB to the 3D simulator, undo and revision switching.
- With the Pages preview running, `node tools/test-placement.mjs` checks placement review, native editing, export, Undo and stale proposals. Use `node tools/test-placement.mjs --live` with the local Python server on port 6095 to send the sample placement request through Claude Code.
- Run `node tools/test-layout.cjs` to compare rendered pixels before and after moving a mounting hole, adding a trace and changing silkscreen text. This checks both uploading and automatic synchronization.
- Run `node tools/test-wiring.mjs` for native PCB inference tests. With the Python server running and Playwright and Chrome installed, add `--browser` to exercise the mismatch, firmware fix, invalid uploads, swapped jumper connections and restoration.
- To test the local demo, with Playwright and Chrome installed run `node tools/smoke.cjs`. It checks editing, timing, compilation errors, a different app_main, reset and the mobile layout.

## Refresh project assets

### Firmware

- To refresh the initial image after editing `firmware/main/main.c`, run `./build-firmware.sh` with Node 22 or newer. This maintenance step uses the same compiler as the browser.
- To regenerate the fixed runtime and SDK files, activate ESP-IDF v5.5.5 with its Xtensa toolchain and run `./tools/make-runtime.sh`. This also updates the initial image. The standalone `firmware/` project can be built separately with ESP-IDF for native comparison.

### PCB samples and cached geometry

The KiCad projects live in [Rev A](../boards/Bench-01/) and [Rev B](../boards/Bench-01-revB/). Copy the edited PCB and schematic into `site/model/` using the base name `Bench-01` for Rev A and `Bench-01-B` for Rev B. The build checks both file types against their source projects.

The examples include a compressed geometry cache per revision. A SHA-256 check against the PCB source guards against stale layouts. Editing and uploading always use the live KiCad geometry. With the local server, Playwright and Chrome running, use `node tools/cache-layout.cjs` to refresh both caches after changing the bundled files. Serve `*.layout.gz` as opaque gzip bytes. Update the PNGs separately for clients without WebGL 2.

### OLED datasheets

The [guided walkthrough](simulation.md#guided-walkthrough) uses both complete PDFs. For local testing with smaller attachments, run `python3 tools/prepare-oled-datasheets.py` with `pypdf` installed and attach the generated excerpts manually.

## Dependencies and acknowledgments

The integration code uses prebuilt dependencies. See the [KiCad notice](../site/kicad/NOTICE.txt), [esp32sim license](../site/engine/LICENSE), [compiler notices](../site/compiler/licenses/), [Monaco notices](../site/monaco/ThirdPartyNotices.txt) and [viewer and sandbox licenses](../site/vendor/).

### Editor and compiler

- Editor: Monaco 0.52.2 with C highlighting, bundled from the monaco-editor npm package. WASI: @bjorn3/browser_wasi_shim 0.4.2.
- Compiler: [Mokxi clang-v3](https://mokxi.com/docs/compile), built from Espressif's LLVM esp-22.1.4_20260825. The uncompressed [clang.wasm](https://mokxi.com/toolchain/clang-v3/clang.wasm) has SHA-256 `7546c54c07c392e231ea450f8e3aaa6680346ffeb08e13d97d970b26d88666e5`. Local copies of upstream notices are included alongside dependencies.

### Three.js, Manifold and QuickJS

Three.js 0.180.0 is bundled locally with its MIT license in `site/vendor/`. To regenerate the viewer dependency with Node and npm, run the following from the repository root.

    npm install --no-save --package-lock=false three@0.180.0 esbuild@0.25.12
    npx esbuild tools/three-entry.mjs --bundle --minify --format=esm --outfile=site/vendor/three.js
    cp node_modules/three/LICENSE site/vendor/THREE-LICENSE.txt

The Mechanical tab lazily loads Manifold 3.3.2 in the browser. `site/enclosure.mjs` measures the board, and `site/cad-worker.mjs` builds and checks output solids. `site/mechanical.js` renders these meshes and exports them using Three.js. To refresh the CAD dependency, install `manifold-3d@3.3.2` from npm and copy `manifold.js`, `manifold.wasm` and `LICENSE` (renamed `MANIFOLD-LICENSE.txt`) into `site/vendor/`.

The bundled CAD sandbox uses `quickjs-emscripten-core@0.32.0` and `@jitl/quickjs-singlefile-browser-release-sync@0.32.0`. See `site/vendor/QUICKJS-LICENSE.txt`. For development, install both packages and `esbuild@0.25.12` locally, then run `node tools/bundle-cad.cjs`. It bundles QuickJS and generates a second copy of Manifold with a smaller maximum memory declaration. Repeat after refreshing Manifold and verify the memory section if upgrading.

### Fonts and KiCad theme

Claude CAD prefers Anthropic Sans for the interface, Anthropic Serif for headings and Claude replies, and Anthropic Mono for code when installed locally. The standalone demo bundles Inter, Source Serif 4 and JetBrains Mono as fallbacks. KiCad menus always use Inter. Their licenses are in `site/fonts/`. The PCB editor loads the KiCad color theme in `site/kicad/bench.json`. `bench.css` and `bench.js` style the wx controls. `toolbar.js` adds pane captions and identifies controls for compact layouts. KiCad renders its original toolbar icons and handles tool selection and keyboard shortcuts.

### ESP32 emulator

The bundled worker, JIT, pacing, experiments helpers and WebAssembly are from [esp32sim](https://github.com/mikroverk/esp32sim/tree/09d6678441d15be65fe33c1a1f292c8996dc0d6a), MIT, see site/engine/LICENSE. To rebuild the engine from that checkout with Rust's wasm32-unknown-unknown target installed:

    CARGO_PROFILE_RELEASE_STRIP=debuginfo cargo build --locked --release -p esp32sim-wasm --target wasm32-unknown-unknown

Copy target/wasm32-unknown-unknown/release/esp32sim_wasm.wasm as site/engine/esp32sim.wasm. The worker.js, jit.mjs, experiments.mjs and pacing.mjs files come from web/wasm/. When updating worker.js, preserve the local [GPIO scheduling](../site/gpio-timeline.mjs) changes in the emulator loop and message handler. The ESP32-S3 mask ROM comes from Espressif esp-rom-elfs 20241011, esp32s3_rev0_rom.elf. See site/engine/Apache-2.0.txt for the Apache license.

### KiCad and PCBJam

Each native KiCad tab embeds the cached [PCBJam KiCad v0.4.4 WebAssembly engine](https://github.com/PCBJam/pcbjam/tree/v0.4.4) with a small same-origin iframe and a message bridge. See `site/kicad/NOTICE.txt`, `LICENSE`, and `engine.sha256`. The [upstream source and license instructions](https://www.pcbjam.com/licenses/) describe the KiCad and wxWidgets submodules. Clone the matching tag with `git clone --branch v0.4.4 --recurse-submodules https://github.com/PCBJam/pcbjam.git`. The demo links to those instructions through the KiCad notice. The repo includes the built runtime. The upstream source tree is available separately. Check the corresponding source and distribution requirements before public release.

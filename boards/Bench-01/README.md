# Bench 01 · Rev A

Open [Bench-01.kicad_pro](Bench-01.kicad_pro) in KiCad 10 with the standard libraries installed. Open the PCB editor and press Alt+3 for the assembled view. Keep the models directory alongside the board. The [schematic PDF](Bench-01-Schematic.pdf) and [render](Bench-01.png) can also be viewed independently.

## Board

The 72 × 40 mm, 1.6 mm board has 3 mm corner radii and four 2.7 mm nonplated mounting holes on 65 × 33 mm centers. The module antenna overhangs the top edge by about 6.1 mm. Reserve space around it, the USB plug, and the vertical jumper when designing an enclosure. The four copper layers carry components and USB on the front, ground on In1, 3.3 V on In2, and low-speed GPIO and VBUS routing on the back.

J1 feeds the 3.3 V regulator and connects to the ESP32-S3 native USB interface through D2 and R2/R3. SW2 pulls EN low for reset. SW3 grounds GPIO0 for download mode. To request download mode, hold BOOT, tap RESET, then release BOOT.

| Ref | Pin | Firmware behavior |
| --- | --- | --- |
| SW1 | GPIO5 | Momentary switch to ground, internal pull-up |
| D1 | GPIO17 | High lights the amber LED through R1, 330 Ω |
| JP1 open | GPIO6 and GPIO7 high | Toggle on press |
| JP1 pins 1–2 | GPIO6 grounded | Hold while pressed |
| JP1 pins 2–3 | GPIO7 grounded | Timed pulse |

Pin 1 is on the left when viewed from the component side with USB at the bottom. Use a single removable 2.54 mm shunt for hold or pulse. The shunt is optional and omitted from the model and BOM. Firmware enables the input pull-ups and implements the three modes.

## Browser and enclosure handoff

[Bench-01.glb](Bench-01.glb) contains named component nodes. The [control map](board.json) records component centers and jumper pin locations in millimeters measured right and down from the PCB outline's upper-left bounding corner. For the GLB divide these values by 1000 and use X and Z respectively, with Y pointing up. Mesh origins can be on pin 1, so use the control centers for overlays. [Bench-01.step](Bench-01.step) is the assembly for mechanical CAD. Re-export these files after layout changes.

All 21 populated footprint origins were checked against the GLB. The GPIO connections were compared with the ESP32 lab main.c example. The browser UI still uses the original illustration. No physical firmware run has been performed.

## Verification and open items

KiCad 10.0.5 reported zero ERC and DRC violations, unconnected pads or schematic parity problems. See [erc.rpt](erc.rpt) and [drc.rpt](drc.rpt). Recheck from this directory with KiCad CLI on your PATH.

```sh
kicad-cli sch erc --exit-code-violations -o erc.rpt Bench-01.kicad_sch
kicad-cli pcb drc --refill-zones --schematic-parity --exit-code-violations -o drc.rpt Bench-01.kicad_pcb
```

Rev A has not been fabricated or bench-tested. Before ordering, choose exact passives, switch height and LED, verify footprints and derating, and check the fabricator's stackup for USB impedance. Confirm 0.15 mm copper clearance, 0.18 mm hole clearance and 0.20 mm drills under the module ground pad. Check assembly rules for those thermal holes. Verify USB current budget, regulator temperature and rail transients under radio load, RF clearance, and switch bounce during bring-up. The CSV is a design BOM.

Design references include [Espressif's schematic checklist](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32s3/schematic-checklist.html) and [module placement guidance](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32s3/pcb-layout-design.html). The symbols, footprints and component geometry come from the KiCad libraries. The included amber LED model is the KiCad LED_THT LED_D5.0mm STEP model with the lens color changed. See the [KiCad library license](https://www.kicad.org/libraries/license/).

# Bench 01 · Rev B

Open Bench-01.kicad_pro in KiCad 10. This demo revision moves the LED output from U1 pad 10 (GPIO17) to pad 11 (GPIO18). The schematic, copper route and silkscreen were updated together. The board outline, footprint placement, pushbutton and shunt connections are unchanged. See erc.rpt and drc.rpt for the electrical and layout checks. This revision has not been fabricated or hardware-tested.

The browser simulator includes this board under KiCad wiring → Try Rev B. Its original C program intentionally targets Rev A. Update the LED macro in main.c to GPIO_NUM_18 to drive Rev B.

The project uses KiCad library components. The included amber LED model is the KiCad LED_THT LED_D5.0mm STEP model with the lens color changed. See the [KiCad library license](https://www.kicad.org/libraries/license/).

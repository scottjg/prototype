// esp32sim traces output latch writes. Input/output direction changes alone
// produce no edges. For pulled-up GPIOs, mirror release in the traced latch
// while retaining the firmware's requested level for the next output enable.
// This prelude lives only in the simulation build. main.c remains unchanged.
export function gpioSource(source, pullups = []) {
  if (!pullups.length) return source;
  if (!pullups.every((n) => Number.isInteger(n) && n >= 0 && n <= 48))
    throw Error('Invalid pull-up GPIO.');
  const mask = pullups.reduce((m, n) => m | (1n << BigInt(n)), 0n);
  return `#include "driver/gpio.h"
static unsigned char cad_latch[49], cad_enabled[49];
static inline int cad_pulled(gpio_num_t pin) {
    return (unsigned)pin < 49 && ((0x${mask.toString(16)}ULL >> pin) & 1);
}
static inline esp_err_t cad_write(gpio_num_t pin, uint32_t value) {
    if (cad_pulled(pin)) {
        cad_latch[pin] = !!value;
        if (!cad_enabled[pin]) value = 1;
    }
    return gpio_set_level(pin, value);
}
static void cad_direction(gpio_num_t pin, gpio_mode_t mode) {
    cad_enabled[pin] = (mode & GPIO_MODE_DEF_OUTPUT) != 0;
    gpio_set_level(pin, cad_enabled[pin] ? cad_latch[pin] : 1);
}
static inline esp_err_t cad_set_direction(gpio_num_t pin, gpio_mode_t mode) {
    // A direction-only release has no observable level in esp32sim.
    // Keep the input active and let the native OD mode expose the edge.
    gpio_mode_t actual = cad_pulled(pin) && mode == GPIO_MODE_INPUT
        ? GPIO_MODE_INPUT_OUTPUT_OD : mode;
    esp_err_t result = gpio_set_direction(pin, actual);
    if (result == ESP_OK && cad_pulled(pin)) cad_direction(pin, mode);
    return result;
}
static inline esp_err_t cad_config(const gpio_config_t *cfg) {
    esp_err_t result = gpio_config(cfg);
    if (result == ESP_OK) {
        for (int i = 0; i <= 48; ++i) {
            if (!cad_pulled(i) || !((cfg->pin_bit_mask >> i) & 1)) continue;
            if (cfg->mode == GPIO_MODE_INPUT) gpio_set_direction(i, GPIO_MODE_INPUT_OUTPUT_OD);
            cad_direction(i, cfg->mode);
        }
    }
    return result;
}
#define gpio_set_level cad_write
#define gpio_set_direction cad_set_direction
#define gpio_config cad_config
#line 1 "/main.c"
${source}`;
}

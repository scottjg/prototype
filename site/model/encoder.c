// PEC11R-4215F-S0024. A leads B clockwise. Both channels idle high.
// Keep an accumulator so reversing midway through a detent cancels it.
#include <stdio.h>
#include <stdbool.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/gpio.h"

#define ENC_A GPIO_NUM_4
#define ENC_B GPIO_NUM_15
#define ENC_SW GPIO_NUM_16
#define BUTTON GPIO_NUM_5
#define LED GPIO_NUM_17

// LTS-5001AWC, common anode, segments A through G and decimal point.
static const gpio_num_t segments[] = {9, 10, 11, 12, 13, 14, 21, 47};
static const unsigned char digits[] = {
    0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f
};

static void show(int d) {
    for (int i = 0; i < 8; i++)
        gpio_set_level(segments[i], !(digits[d] & (1 << i)));
    printf("DIGIT  %d\n", d);
}

static int phase(void) {
    return (gpio_get_level(ENC_A) << 1) | gpio_get_level(ENC_B);
}

void app_main(void) {
    const gpio_config_t contacts = {
        .pin_bit_mask = (1ULL << ENC_A) | (1ULL << ENC_B) |
                        (1ULL << ENC_SW) | (1ULL << BUTTON),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE
    };
    ESP_ERROR_CHECK(gpio_config(&contacts));
    for (int i = 0; i < 8; i++)
        ESP_ERROR_CHECK(gpio_set_direction(segments[i], GPIO_MODE_OUTPUT));
    ESP_ERROR_CHECK(gpio_set_direction(LED, GPIO_MODE_OUTPUT));
    setvbuf(stdout, NULL, _IONBF, 0);
    printf("MODE   Encoder\n");
    int digit = 0, last = phase(), count = 0;
    bool was_down = false, was_reset = false;
    show(digit);
    // Index by previous AB and current AB. CW is 11 → 01 → 00 → 10 → 11.
    static const signed char delta[16] = {
         0,-1, 1, 0,   1, 0, 0,-1,
        -1, 0, 0, 1,   0, 1,-1, 0
    };
    for (;;) {
        int now = phase();
        if ((last ^ now) == 3) count = 0;
        else count += delta[(last << 2) | now];
        last = now;
        bool down = !gpio_get_level(BUTTON);
        bool reset = !gpio_get_level(ENC_SW);
        if (reset && !was_reset) {
            digit = count = 0;
            show(digit);
        } else if (count >= 4 || count <= -4 || (down && !was_down)) {
            digit = (digit + (count < 0 ? 9 : 1)) % 10;
            count = 0;
            show(digit);
        }
        gpio_set_level(LED, reset || down);
        was_down = down;
        was_reset = reset;
        vTaskDelay(pdMS_TO_TICKS(5));
    }
}

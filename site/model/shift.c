// Hold SW1 to shift in the next digit. Release to latch it onto the display.
#define PULSE_MS 500

#include <stdio.h>
#include <stdbool.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "driver/gpio.h"

#define BUTTON GPIO_NUM_5
#define LED GPIO_NUM_17
#define HOLD_SELECT GPIO_NUM_6
#define PULSE_SELECT GPIO_NUM_7
enum mode { TOGGLE, HOLD, PULSE };

// U3, SN74HC595D. QA..QH sink the eight DS1 segments through R8..R15.
#define SER GPIO_NUM_9
#define SRCLK GPIO_NUM_10
#define RCLK GPIO_NUM_11
static const uint8_t DIGITS[10] = { 0x3F, 0x06, 0x5B, 0x4F, 0x66, 0x6D, 0x7D, 0x07, 0x7F, 0x6F };

static void shift_digit(unsigned d) {
    uint8_t data = (uint8_t)~DIGITS[d]; // Common anode, active low
    for (int i = 7; i >= 0; --i) {
        gpio_set_level(SER, (data >> i) & 1);
        gpio_set_level(SRCLK, 1);
        gpio_set_level(SRCLK, 0);
    }
}

static void latch_digit(unsigned d) {
    // Comment out this pulse to observe the shift register change while
    // the latched outputs and the displayed digit stay fixed.
    gpio_set_level(RCLK, 1);
    gpio_set_level(RCLK, 0);
    printf("DIGIT  %u\n", d);
}

void app_main(void) {
    const gpio_config_t inputs = {
        .pin_bit_mask = (1ULL << BUTTON) | (1ULL << HOLD_SELECT) | (1ULL << PULSE_SELECT),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
    };
    ESP_ERROR_CHECK(gpio_config(&inputs));
    ESP_ERROR_CHECK(gpio_set_direction(LED, GPIO_MODE_OUTPUT));
    ESP_ERROR_CHECK(gpio_set_level(LED, 0));
    uint64_t seg_mask = (1ULL << SER) | (1ULL << SRCLK) | (1ULL << RCLK);
    const gpio_config_t segs = { .pin_bit_mask = seg_mask, .mode = GPIO_MODE_OUTPUT };
    ESP_ERROR_CHECK(gpio_config(&segs));
    unsigned digit = 0;
    shift_digit(digit);
    latch_digit(digit);
    setvbuf(stdout, NULL, _IONBF, 0);
    printf("PULSE  %u ms\n", (unsigned)PULSE_MS);
    int last_mode = -1;
    bool was_pressed = false, lit = false;
    unsigned presses = 0;
    TickType_t start = 0;
    for (;;) {
        int mode = !gpio_get_level(PULSE_SELECT) ? PULSE :
                   !gpio_get_level(HOLD_SELECT) ? HOLD : TOGGLE;
        bool pressed = !gpio_get_level(BUTTON);
        bool next = lit;
        if (mode != last_mode) {
            next = false;
            last_mode = mode;
            printf("MODE   %s\n", mode == TOGGLE ? "Toggle" : mode == HOLD ? "Hold" : "Pulse");
        }
        if (pressed && !was_pressed) {
            printf("PRESS  %u\n", ++presses);
            digit = (digit + 1) % 10;
            shift_digit(digit);
            start = xTaskGetTickCount();
            next = mode == TOGGLE ? !next : true;
        }
        if (!pressed && was_pressed) latch_digit(digit);
        was_pressed = pressed;
        if (mode == HOLD) next = pressed;
        if (mode == PULSE && xTaskGetTickCount() - start >= pdMS_TO_TICKS(PULSE_MS)) next = false;
        if (next != lit) {
            lit = next;
            ESP_ERROR_CHECK(gpio_set_level(LED, lit));
            printf("LED    %s\n", lit ? "ON" : "OFF");
        }
        vTaskDelay(pdMS_TO_TICKS(5));
    }
}

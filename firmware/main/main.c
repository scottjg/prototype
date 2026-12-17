// Try 2000, then Build & Run and press the button.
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

void app_main(void) {
    const gpio_config_t inputs = {
        .pin_bit_mask = (1ULL << BUTTON) | (1ULL << HOLD_SELECT) | (1ULL << PULSE_SELECT),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
    };
    ESP_ERROR_CHECK(gpio_config(&inputs));
    ESP_ERROR_CHECK(gpio_set_direction(LED, GPIO_MODE_OUTPUT));
    ESP_ERROR_CHECK(gpio_set_level(LED, 0));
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
            start = xTaskGetTickCount();
            next = mode == TOGGLE ? !next : true;
        }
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

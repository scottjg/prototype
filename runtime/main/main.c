// Fixed ESP-IDF runtime. The browser links app_main into these reserved
// regions and writes the entry address into the first word of data.
#include <stdio.h>
#include "driver/gpio.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
__asm__(".section .text.bench_slot,\"ax\",@progbits\n"
        ".balign 16\n.global bench_text\nbench_text:\n.space 32768\n.previous\n");
extern char bench_text[];
__attribute__((aligned(16))) volatile unsigned char bench_data[16384] = {1};
static void *volatile runtime_api[] = {
    bench_text, gpio_get_level, gpio_set_level, gpio_set_direction, gpio_config,
    gpio_reset_pin, gpio_pullup_en, gpio_pulldown_en, xTaskGetTickCount, vTaskDelay,
    printf, puts, putchar, setvbuf, __getreent, _esp_error_check_failed
};
void app_main(void) {
    setvbuf(stdout, NULL, _IONBF, 0);
    uintptr_t start = (uintptr_t)runtime_api[0];
    uintptr_t entry = *(volatile uintptr_t*)bench_data;
    if (entry < start || entry >= start + 32768) { puts("Missing firmware"); return; }
    puts("BENCH: entering app_main");
    ((void (*)(void))entry)();
}

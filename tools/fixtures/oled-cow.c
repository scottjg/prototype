// Test fixture. Bit-banged write-only I2C for the simulated module.
#define SCL GPIO_NUM_41
#define SDA GPIO_NUM_42
static void send_byte(unsigned v) {
    for (int n=7;n>=0;n--) {
        gpio_set_level(SDA,(v>>n)&1);
        gpio_set_level(SCL,1); gpio_set_level(SCL,0);
    }
    gpio_set_level(SDA,1);
    gpio_set_level(SCL,1); gpio_set_level(SCL,0);
}
static void start_write(unsigned mode) {
    gpio_set_level(SDA,1); gpio_set_level(SCL,1);
    gpio_set_level(SDA,0); gpio_set_level(SCL,0);
    send_byte(0x78); send_byte(mode);
}
static void stop_write(void) {
    gpio_set_level(SDA,0); gpio_set_level(SCL,1); gpio_set_level(SDA,1);
}
static unsigned char pixels[8][128];
static void oval(int cx,int cy,int rx,int ry,int fill) {
    for (int y=cy-ry;y<=cy+ry;y++) for(int x=cx-rx;x<=cx+rx;x++) {
        int dx=x-cx,dy=y-cy;
        if(dx*dx*ry*ry+dy*dy*rx*rx<=rx*rx*ry*ry) {
            unsigned char *p=&pixels[y/8][x], mask=1u<<(y%8);
            if(fill) *p|=mask; else *p&=~mask;
        }
    }
}
static void cow(void) {
    const gpio_config_t bus = {
        .pin_bit_mask = (1ULL << SCL) | (1ULL << SDA),
        .mode = GPIO_MODE_INPUT_OUTPUT_OD
    };
    ESP_ERROR_CHECK(gpio_config(&bus));
    start_write(0);
    const unsigned char init[]={0xae,0x8d,0x14,0xa1,0xc8,0x20,0,0x21,0,127,0x22,0,7,0xaf};
    for(unsigned i=0;i<sizeof(init);i++)send_byte(init[i]);
    stop_write();
    for(int i=-1;i<=1;i+=2){
        oval(64+i*31,20,12,7,1); oval(64+i*31,21,9,5,0);
        oval(64+i*17,11,6,10,1); oval(64+i*12,6,6,6,0);
    }
    oval(64,32,24,24,1);
    oval(53,23,11,11,0); oval(53,28,5,5,1);
    for(int i=-1;i<=1;i+=2){
        oval(64+i*11,29,3,4,0); oval(63+i*11,28,1,1,1);
    }
    oval(64,47,22,14,0); oval(64,47,20,12,1);
    oval(56,44,3,3,0); oval(72,44,3,3,0);
    oval(64,50,7,4,0); oval(64,48,7,4,1);
    start_write(0x40);
    for(int y=0;y<8;y++)for(int x=0;x<128;x++) {
        send_byte(pixels[y][x]);
        if(x%16==15)vTaskDelay(pdMS_TO_TICKS(10));
    }
    stop_write(); printf("Cow sent\n");
}

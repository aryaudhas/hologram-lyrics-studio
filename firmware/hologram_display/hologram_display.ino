/*
  Hologram Lyrics Studio — ESP32-C3 SuperMini + 1.3" ST7789 240x240 TFT

  This board shows a copy of the 240x240 screen from the Hologram Lyrics
  Studio web app. The USB-C cable supplies power and carries each frame.

  Wiring (3.3 V only):
    TFT VCC -> 3V3
    TFT GND -> GND
    TFT SCL -> GPIO4   (SPI clock)
    TFT SDA -> GPIO6   (SPI data)
    TFT RES -> GPIO0
    TFT DC  -> GPIO1
    TFT BLK -> GPIO3
    TFT CS  -> only if your module has this pin: GPIO7, and set TFT_CS to 7

  Arduino IDE:
    Board: "ESP32C3 Dev Module"
    Tools > USB CDC On Boot: "Enabled"
    Libraries: "Adafruit GFX Library" and "Adafruit ST7735 and ST7789 Library"

  USB frame from the web app (all numbers little-endian):
    "HLM1" | uint32 payload length | uint16 CRC16-CCITT | payload
    Payload: PackBits RGB565 pixels, 57,600 pixels (240 x 240), row by row.
      control byte c < 128:  c + 1 literal pixels follow (2 bytes each)
      control byte c >= 128: next pixel repeats (c - 126) times (2..129)
    The board answers each valid frame with ACK (0x06), or NAK (0x15).
*/

#include <Adafruit_GFX.h>
#include <Adafruit_ST7789.h>
#include <SPI.h>

// The USB cable carries the frames. If USB CDC On Boot is Disabled, Serial is
// UART0 (not the USB port) and the board never receives a frame.
#if !ARDUINO_USB_CDC_ON_BOOT
#error "Set Tools > USB CDC On Boot to Enabled, then upload again."
#endif

#define TFT_SCK   4
#define TFT_MOSI  6
#define TFT_DC    1
#define TFT_RST   0
#define TFT_BLK   3
#define TFT_CS   -1     // 7-pin module (no CS pin). With a CS pin: wire to GPIO7 and set 7 here.

const int W = 240;
const int H = 240;
const uint32_t PIXELS = (uint32_t)W * H;

const uint8_t MAGIC[4] = {'H', 'L', 'M', '1'};
const uint32_t MAX_PAYLOAD = 120000;   // a 240x240 frame is at most 115,650 bytes
const uint32_t FRAME_TIMEOUT_MS = 1500;
const uint8_t ACK = 0x06;
const uint8_t NAK = 0x15;

Adafruit_ST7789 tft = Adafruit_ST7789(&SPI, TFT_CS, TFT_DC, TFT_RST);

uint8_t frame[MAX_PAYLOAD];
uint16_t rowPixels[W];
uint16_t crcTable[256];

enum ParseState : uint8_t { WAIT_MAGIC, WAIT_LEN, WAIT_CRC, WAIT_PAYLOAD };
ParseState state = WAIT_MAGIC;
uint8_t magicPos = 0;
uint8_t hdr[4];
uint8_t hdrPos = 0;
uint32_t payloadLen = 0;
uint16_t payloadCrc = 0;
uint32_t got = 0;
uint32_t frameStart = 0;

void buildCrcTable() {
  for (uint16_t i = 0; i < 256; i++) {
    uint16_t c = i << 8;
    for (uint8_t b = 0; b < 8; b++)
      c = (c & 0x8000) ? (uint16_t)((c << 1) ^ 0x1021) : (uint16_t)(c << 1);
    crcTable[i] = c;
  }
}

uint16_t crc16(const uint8_t *data, uint32_t len) {
  uint16_t c = 0xFFFF;
  for (uint32_t i = 0; i < len; i++)
    c = (uint16_t)((c << 8) ^ crcTable[((c >> 8) ^ data[i]) & 0xFF]);
  return c;
}

void resetParser() {
  state = WAIT_MAGIC;
  magicPos = 0;
  hdrPos = 0;
  got = 0;
}

// Check the RLE stream and count pixels before anything is drawn.
bool payloadFitsScreen(uint32_t len) {
  uint32_t i = 0, count = 0;
  while (i < len) {
    uint8_t c = frame[i++];
    if (c < 128) {
      uint32_t n = (uint32_t)c + 1;
      if (i + n * 2 > len) return false;
      i += n * 2;
      count += n;
    } else {
      if (i + 2 > len) return false;
      i += 2;
      count += (uint32_t)c - 126;
    }
    if (count > PIXELS) return false;
  }
  return count == PIXELS;
}

void drawFrame(uint32_t len) {
  uint32_t in = 0, left = PIXELS;
  int col = 0;

  tft.startWrite();
  tft.setAddrWindow(0, 0, W, H);
  while (in < len && left > 0) {
    uint8_t c = frame[in++];
    uint16_t n;
    if (c < 128) {
      n = (uint16_t)c + 1;
      while (n-- && left > 0) {
        uint16_t px = (uint16_t)frame[in] | ((uint16_t)frame[in + 1] << 8);
        in += 2;
        rowPixels[col++] = px;
        left--;
        if (col == W) { tft.writePixels(rowPixels, W); col = 0; }
      }
    } else {
      n = (uint16_t)c - 126;
      uint16_t px = (uint16_t)frame[in] | ((uint16_t)frame[in + 1] << 8);
      in += 2;
      while (n-- && left > 0) {
        rowPixels[col++] = px;
        left--;
        if (col == W) { tft.writePixels(rowPixels, W); col = 0; }
      }
    }
  }
  tft.endWrite();
}

void finishFrame() {
  if (crc16(frame, payloadLen) != payloadCrc || !payloadFitsScreen(payloadLen)) {
    Serial.write(NAK);
    return;
  }
  drawFrame(payloadLen);
  Serial.write(ACK);
}

void feed(uint8_t b) {
  switch (state) {
    case WAIT_MAGIC:
      if (b == MAGIC[magicPos]) {
        magicPos++;
        if (magicPos == 4) { state = WAIT_LEN; hdrPos = 0; }
      } else {
        magicPos = (b == MAGIC[0]) ? 1 : 0;
      }
      break;

    case WAIT_LEN:
      hdr[hdrPos++] = b;
      if (hdrPos == 4) {
        payloadLen = (uint32_t)hdr[0] | ((uint32_t)hdr[1] << 8) |
                     ((uint32_t)hdr[2] << 16) | ((uint32_t)hdr[3] << 24);
        hdrPos = 0;
        if (payloadLen == 0 || payloadLen > MAX_PAYLOAD) { resetParser(); break; }
        state = WAIT_CRC;
      }
      break;

    case WAIT_CRC:
      hdr[hdrPos++] = b;
      if (hdrPos == 2) {
        payloadCrc = (uint16_t)hdr[0] | ((uint16_t)hdr[1] << 8);
        got = 0;
        frameStart = millis();
        state = WAIT_PAYLOAD;
      }
      break;

    case WAIT_PAYLOAD:
      frame[got++] = b;
      if (got == payloadLen) {
        finishFrame();
        resetParser();
      }
      break;
  }
}

void setup() {
  pinMode(TFT_BLK, OUTPUT);
  digitalWrite(TFT_BLK, HIGH);

  SPI.begin(TFT_SCK, -1, TFT_MOSI, TFT_CS);
  tft.setSPISpeed(40000000);
  tft.init(W, H, SPI_MODE3);
  tft.setRotation(0);
  tft.fillScreen(ST77XX_BLACK);

  buildCrcTable();
  // The default 256-byte RX buffer drops bytes when a whole frame arrives at once.
  if (Serial.setRxBufferSize(65536) == 0) {
    Serial.setRxBufferSize(16384);   // fallback if memory is tight
  }
  Serial.begin(115200);
  Serial.println("Hologram display ready");
}

void loop() {
  if (state == WAIT_PAYLOAD && (uint32_t)(millis() - frameStart) > FRAME_TIMEOUT_MS) {
    resetParser();   // the host stopped in the middle of a frame: wait for the next header
  }

  int avail = Serial.available();
  if (avail <= 0) { delay(1); return; }

  uint8_t chunk[512];
  while (avail > 0) {
    int n = avail > (int)sizeof(chunk) ? (int)sizeof(chunk) : avail;
    n = Serial.readBytes(chunk, n);
    for (int i = 0; i < n; i++) feed(chunk[i]);
    if (state == WAIT_PAYLOAD && (uint32_t)(millis() - frameStart) > FRAME_TIMEOUT_MS) resetParser();
    avail = Serial.available();
  }
}

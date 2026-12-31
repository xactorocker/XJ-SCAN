/*
  XJ Monitor - standalone lower-console SBEC monitor for 1991-95 Jeep Cherokee XJ
  ================================================================================
  Board   : ESP32-C3 SuperMini (Arduino-ESP32 core 3.x, tested compiling on 4.0.0)
  Display : 2.42" 128x64 SSD1309 OLED (SPI by default, I2C optional)
  Control : EC11 rotary encoder with push switch
  Bus     : Chrysler OBD1 SCI, 7812.5 baud, inverted logic (same bus XJ Scan uses)

  Pages (turn the knob to change page)
    1  MAIN DRIVE        RPM (0x11), Coolant F (0x05), O2 V (0x02), LTFT % (0x0E)
    2  CHARGING & TEMP   Battery V (0x0A), Target charging V (0x24),
                         Batt/Amb temp F (0x2D), MAP psi (0x0B)
    3  FUEL, SPARK, AIR  LTFT counts (0x0E), Idle fuel adapt counts (0x0D),
                         Spark deg (0x15), TPS V (0x07), IAT F (0x1B)
    4  SPEED, GEAR, SHIFT Speed mph (0x41, XJ /2 fix), RPM (0x11), AX-15 gear,
                         and ECO / SHIFT indicator bar
    5  FAULT CODES       press the knob to ask the computer (0x10) for stored codes
    6  BRIGHTNESS        turn the knob to dim/brighten; press to save
  Buttons
    short press   page 5: read codes; if several codes are stored, show the next
                  one, and after the last one read again.
                  page 6: save brightness and go back.
                  other pages: jump to the fault-code page.
    long press    (0.8 s) open the brightness page from anywhere.
  Brightness is saved in flash (Preferences / NVS) and comes back after key-off.

  Scaling is the same as src/lib/xj/catalog.ts in XJ Scan:
    RPM   raw * 32                 temp F  1.8 * (raw - 128) + 32
    volts raw * 0.0625 (battery)   sensor  raw * 0.0196
    MAP   raw * 0.059756 psi       spark   raw * 0.5 deg
    LTFT  counts = raw - 128,  percent = counts * 100 / 384  (about 0.26 % per count)
          128 = no correction, below 128 = pulling fuel. NOT the sign-bit formula.

  Wiring: see README.md next to this file. The PCM's SCI-TX line is 5 V logic and
  ESP32-C3 pins are 3.3 V only, so SCI-TX must go through a divider (10k / 20k)
  before it reaches the ESP32 RX pin. No pull-up resistor on SCI-TX.

  Needs the U8g2 library (olikraus) from the Arduino Library Manager.
*/

#include <Arduino.h>
#include <U8g2lib.h>
#include <SPI.h>
#include <Wire.h>
#include <Preferences.h>
#include "xj_dtc_table.h"

// =============================================================================
// USER SETTINGS
// =============================================================================

// Display interface: 1 = 4-wire SPI (7-pin SSD1309 modules, default), 0 = I2C
#define OLED_USE_SPI 1

// Flip the picture if the module is mounted upside down (0 or 2)
#define OLED_ROTATION 0

// Some SSD1309 modules show a shifted or noisy picture with the NONAME2 init.
// If yours does, change NONAME2 to NONAME0 below.

// Pins (ESP32-C3 SuperMini). GPIO 18/19 are the USB port, GPIO 9 is the BOOT
// button; none of those are used here.
static const int PIN_OLED_SCK  = 4;   // OLED CLK / D0
static const int PIN_OLED_MOSI = 6;   // OLED MOSI / D1 (called SDA on some SPI modules)
static const int PIN_OLED_CS   = 7;   // OLED CS
static const int PIN_OLED_DC   = 3;   // OLED DC
static const int PIN_OLED_RST  = 1;   // OLED RES (-1 if your module has no reset pin)

static const int PIN_OLED_SDA  = 8;   // I2C only (strapping pin, fine with the I2C pull-ups)
static const int PIN_OLED_SCL  = 9;   // I2C only (BOOT button pin; fine once running)

// SCI. RX gets the PCM transmit line (diagnostic plug cavity 4) THROUGH THE DIVIDER.
// TX goes to the PCM receive line (cavity 3).
static const int PIN_SCI_RX = 20;
static const int PIN_SCI_TX = 21;

// EC11 encoder. Common pin to GND.
static const int PIN_ENC_A   = 0;
static const int PIN_ENC_B   = 10;
static const int PIN_ENC_SW  = 5;

// Turn the knob the other way round? Set to -1.
static const int ENC_DIRECTION = 1;
// Quadrature steps per detent (most EC11 modules: 4)
static const int ENC_STEPS_PER_DETENT = 4;

// 7812.5 baud nominal. The UART takes whole numbers; 7812 is what the tested
// XJ Bridge Nano sketch uses and is within 0.01 % of 7812.5.
static const uint32_t SCI_BAUD = 7812;

static const uint32_t LONG_PRESS_MS = 800;
static const uint8_t BRIGHT_MIN_PCT = 10;
static const uint8_t BRIGHT_STEP_PCT = 10;
static const uint8_t BRIGHT_DEFAULT_PCT = 80;

// Manual-swap (AX-15) gear & shift-light settings (same defaults as XJ Scan)
static const bool  SPEED_HALF     = true;   // 0x41 reads ~2x on this XJ
static const float AXLE_RATIO     = 3.55f;
static const float TIRE_INCHES    = 29.0f;
static const float AX15_RATIOS[5] = { 3.83f, 2.33f, 1.44f, 1.00f, 0.79f };
static const int   ECO_SHIFT_RPM  = 2200;
static const int   PRE_SHIFT_RPM  = 4100;
static const int   HIGH_SHIFT_RPM = 4500;

// =============================================================================
// Display
// =============================================================================

#if OLED_USE_SPI
  #if OLED_ROTATION == 2
    #define OLED_ROT U8G2_R2
  #else
    #define OLED_ROT U8G2_R0
  #endif
U8G2_SSD1309_128X64_NONAME2_F_4W_HW_SPI oled(OLED_ROT, PIN_OLED_CS, PIN_OLED_DC, PIN_OLED_RST);
#else
  #if OLED_ROTATION == 2
    #define OLED_ROT U8G2_R2
  #else
    #define OLED_ROT U8G2_R0
  #endif
U8G2_SSD1309_128X64_NONAME2_F_HW_I2C oled(OLED_ROT, PIN_OLED_RST, PIN_OLED_SCL, PIN_OLED_SDA);
#endif

Preferences prefs;

// =============================================================================
// SCI link
// =============================================================================

static bool nibbleSwap = false;
static bool pcmSeen = false;          // at least one good reply since power-up
static uint32_t lastGoodMs = 0;

static inline uint8_t swapNibbles(uint8_t b) { return (uint8_t)((b << 4) | (b >> 4)); }

static void sciFlushInput() {
  while (Serial1.available()) Serial1.read();
}

// Reads one byte, waiting up to timeoutMs. Returns -1 on timeout.
static int sciReadByte(uint32_t timeoutMs) {
  uint32_t start = millis();
  while (!Serial1.available()) {
    if (millis() - start >= timeoutMs) return -1;
    delayMicroseconds(200);
  }
  int raw = Serial1.read() & 0xFF;
  return nibbleSwap ? swapNibbles((uint8_t)raw) : raw;
}

static void sciWriteByte(uint8_t b) {
  Serial1.write(nibbleSwap ? swapNibbles(b) : b);
  Serial1.flush();  // wait until the byte has left, so the echo timing starts clean
}

// Sends one byte and waits for the computer to echo it back.
static bool sciSendWithEcho(uint8_t b) {
  sciWriteByte(b);
  uint32_t start = millis();
  int others = 0;
  while (millis() - start < 250) {
    int got = sciReadByte(250 - (millis() - start));
    if (got < 0) break;
    if (got == b) return true;
    if (++others > 16) break;
  }
  return false;
}

// Reads one live parameter: 14 <pid>, value repeats until 00.
// Returns true and sets *raw on success.
static bool sciReadParam(uint8_t pid, uint8_t *raw) {
  sciFlushInput();
  if (!sciSendWithEcho(0x14)) return false;
  if (!sciSendWithEcho(pid)) return false;
  int value = sciReadByte(250);
  // A reply that arrives after our 250 ms timeout would otherwise be taken as
  // the echo of this 00 and shift every later reading by one byte.
  sciFlushInput();
  sciWriteByte(0x00);  // stop the repeats
  // drain leftovers for a few ms
  uint32_t start = millis();
  while (millis() - start < 12) {
    if (Serial1.available()) { Serial1.read(); start = millis(); }
  }
  if (value < 0) return false;
  *raw = (uint8_t)value;
  return true;
}

// =============================================================================
// Live values
// =============================================================================

enum PidIndex { P_RPM, P_CLT, P_O2, P_LTFT, P_BATT, P_TARGET, P_BTEMP, P_MAP, P_IDLE, P_SPARK, P_TPS, P_IAT, P_SPEED, P_COUNT };

static const uint8_t PID_ID[P_COUNT] = {
  0x11, 0x05, 0x02, 0x0E, 0x0A, 0x24, 0x2D, 0x0B, 0x0D, 0x15, 0x07, 0x1B, 0x41
};

static uint8_t pidRaw[P_COUNT];
static bool pidValid[P_COUNT];
static uint32_t pidTime[P_COUNT];

static int pidIndexOf(uint8_t pid) {
  for (int i = 0; i < P_COUNT; i++) if (PID_ID[i] == pid) return i;
  return -1;
}

// A value older than this is shown as "--" (stale), same idea as XJ Scan's "(held)".
static const uint32_t STALE_MS = 4000;

static bool fresh(int idx) {
  return pidValid[idx] && (millis() - pidTime[idx] < STALE_MS);
}

// Find byte order the same way XJ Scan does: battery voltage must look sane.
static void detectByteOrder() {
  for (int attempt = 0; attempt < 2; attempt++) {
    nibbleSwap = attempt == 1;
    uint8_t raw;
    if (sciReadParam(0x0A, &raw)) {
      float v = raw * 0.0625f;
      if (v >= 9.0f && v <= 16.5f) {
        pcmSeen = true;
        return;
      }
    }
  }
  nibbleSwap = false;
}

// =============================================================================
// Fault codes
// =============================================================================

static const int MAX_CODES = 16;
static uint8_t codes[MAX_CODES];
static int codeCount = 0;
static bool codesRead = false;
static bool codesOk = false;       // checksum matched
static bool codesFailed = false;   // no / bad reply
static int codeScroll = 0;

static void sciReadCodes() {
  sciFlushInput();
  sciWriteByte(0x10);
  uint8_t data[40];
  int n = 0;
  // collect until the line goes quiet for 80 ms (first byte may take up to 250 ms)
  uint32_t wait = 250;
  while (n < (int)sizeof(data)) {
    int b = sciReadByte(wait);
    if (b < 0) break;
    data[n++] = (uint8_t)b;
    wait = 80;
  }
  codesRead = true;
  codeCount = 0;
  codeScroll = 0;
  codesOk = false;
  codesFailed = false;
  if (n == 0 || data[0] != 0x10) { codesFailed = true; return; }
  if (n < 2) { codesFailed = true; return; }
  uint8_t sum = 0;
  for (int i = 0; i < n - 1; i++) sum = (uint8_t)(sum + data[i]);
  codesOk = (sum == data[n - 1]);
  // bytes between the echoed 0x10 and the checksum, minus end markers FD/FE
  for (int i = 1; i < n - 1; i++) {
    if (data[i] == 0xFD || data[i] == 0xFE) continue;
    if (codeCount < MAX_CODES) codes[codeCount++] = data[i];
  }
}

// =============================================================================
// Encoder
// =============================================================================

static volatile int encAccum = 0;
static volatile uint8_t encPrev = 0;

// quadrature transition table
static const int8_t QTAB[16] = { 0, -1, 1, 0, 1, 0, 0, -1, -1, 0, 0, 1, 0, 1, -1, 0 };

static void IRAM_ATTR encISR() {
  uint8_t cur = (digitalRead(PIN_ENC_A) << 1) | digitalRead(PIN_ENC_B);
  encAccum += QTAB[(encPrev << 2) | cur];
  encPrev = cur;
}

// Returns detents turned since last call (+ clockwise, - counter-clockwise)
static int encoderDetents() {
  noInterrupts();
  int a = encAccum;
  int d = a / ENC_STEPS_PER_DETENT;
  encAccum = a - d * ENC_STEPS_PER_DETENT;
  interrupts();
  return d * ENC_DIRECTION;
}

enum ButtonEvent { BTN_NONE, BTN_SHORT, BTN_LONG };

static ButtonEvent pollButton() {
  static bool stable = false;       // true = pressed
  static bool lastRead = false;
  static uint32_t changedAt = 0;
  static uint32_t pressedAt = 0;
  static bool longSent = false;

  bool now = digitalRead(PIN_ENC_SW) == LOW;
  uint32_t t = millis();
  if (now != lastRead) { lastRead = now; changedAt = t; }
  if (t - changedAt > 30 && now != stable) {
    stable = now;
    if (stable) { pressedAt = t; longSent = false; }
    else if (!longSent) return BTN_SHORT;
  }
  if (stable && !longSent && t - pressedAt >= LONG_PRESS_MS) {
    longSent = true;
    return BTN_LONG;
  }
  return BTN_NONE;
}

// =============================================================================
// Pages and brightness
// =============================================================================

enum Page { PAGE_MAIN, PAGE_CHARGE, PAGE_FUEL, PAGE_SHIFT, PAGE_CODES, PAGE_BRIGHT, PAGE_COUNT };
static const int TURN_PAGES = 6;   // turning visits all six, including brightness

static int page = PAGE_MAIN;
static int returnPage = PAGE_MAIN;
static uint8_t brightPct = BRIGHT_DEFAULT_PCT;
static bool brightDirty = false;

static void applyBrightness() {
  // SSD1309 contrast 0..255. 10 % -> 26, 100 % -> 255.
  uint8_t c = (uint8_t)((brightPct * 255 + 50) / 100);
  if (c < 1) c = 1;
  oled.setContrast(c);
}

static void saveBrightness() {
  prefs.putUChar("bright", brightPct);
  brightDirty = false;
}

// =============================================================================
// Drawing helpers
// =============================================================================

static const int ROW_Y4[4] = { 15, 31, 47, 63 };
static const int ROW_Y5[5] = { 12, 25, 38, 51, 63 };

static void drawRight(int y, const char *s) {
  int w = oled.getStrWidth(s);
  oled.drawStr(128 - w, y, s);
}

// One row: small label on the left, big value on the right. 4-row pages.
static void row4(int i, const char *label, const char *value) {
  int y = ROW_Y4[i];
  oled.setFont(u8g2_font_logisoso16_tf);
  drawRight(y, value);
  oled.setFont(u8g2_font_helvB08_tf);
  oled.drawStr(0, y - 3, label);
  if (i < 3) oled.drawHLine(0, y + 1, 128);
}

// 5-row pages: slightly smaller value font.
static void row5(int i, const char *label, const char *value) {
  int y = ROW_Y5[i];
  oled.setFont(u8g2_font_helvB12_tf);
  drawRight(y, value);
  oled.setFont(u8g2_font_helvB08_tf);
  oled.drawStr(0, y - 1, label);
}

static void fmtValue(char *out, size_t n, int idx, const char *fmt, float v, const char *unit) {
  if (!fresh(idx)) { snprintf(out, n, "--"); return; }
  char num[16];
  snprintf(num, sizeof(num), fmt, v);
  snprintf(out, n, "%s%s", num, unit);
}

static float tempF(uint8_t raw) { return 1.8f * ((int)raw - 128) + 32.0f; }
static int ltftCounts(uint8_t raw) { return (int)raw - 128; }
static float ltftPct(uint8_t raw) { return ltftCounts(raw) * (100.0f / 384.0f); }

static void drawNoLink() {
  oled.setFont(u8g2_font_helvB08_tf);
  const char *msg = pcmSeen ? "PCM LOST" : "NO PCM";
  int w = oled.getStrWidth(msg);
  oled.setDrawColor(0);
  oled.drawBox(128 - w - 2, 0, w + 2, 9);
  oled.setDrawColor(1);
  oled.drawStr(128 - w - 1, 8, msg);
}

static bool anyFresh() {
  for (int i = 0; i < P_COUNT; i++) if (fresh(i)) return true;
  return false;
}

static void drawMain() {
  char v[20];
  fmtValue(v, sizeof(v), P_RPM, "%.0f", pidRaw[P_RPM] * 32.0f, "");
  row4(0, "RPM", v);
  fmtValue(v, sizeof(v), P_CLT, "%.0f", tempF(pidRaw[P_CLT]), "\xc2\xb0" "F");
  row4(1, "COOLANT", v);
  fmtValue(v, sizeof(v), P_O2, "%.2f", pidRaw[P_O2] * 0.0196f, "V");
  row4(2, "O2", v);
  fmtValue(v, sizeof(v), P_LTFT, "%+.1f", ltftPct(pidRaw[P_LTFT]), "%");
  row4(3, "LTFT", v);
}

static void drawCharge() {
  char v[20];
  fmtValue(v, sizeof(v), P_BATT, "%.2f", pidRaw[P_BATT] * 0.0625f, "V");
  row4(0, "BATT", v);
  fmtValue(v, sizeof(v), P_TARGET, "%.2f", pidRaw[P_TARGET] * 0.0625f, "V");
  row4(1, "TARGET", v);
  fmtValue(v, sizeof(v), P_BTEMP, "%.0f", tempF(pidRaw[P_BTEMP]), "\xc2\xb0" "F");
  row4(2, "BATT TEMP", v);
  fmtValue(v, sizeof(v), P_MAP, "%.1f", pidRaw[P_MAP] * 0.059756f, "");
  row4(3, "MAP psi", v);
}

static void drawFuel() {
  char v[20];
  if (fresh(P_LTFT)) snprintf(v, sizeof(v), "%+d (%+.1f%%)", ltftCounts(pidRaw[P_LTFT]), ltftPct(pidRaw[P_LTFT]));
  else snprintf(v, sizeof(v), "--");
  row5(0, "LTFT cnt", v);
  if (fresh(P_IDLE)) snprintf(v, sizeof(v), "%+d", ltftCounts(pidRaw[P_IDLE]));
  else snprintf(v, sizeof(v), "--");
  row5(1, "IDLE ADAPT", v);
  fmtValue(v, sizeof(v), P_SPARK, "%.1f", pidRaw[P_SPARK] * 0.5f, "\xc2\xb0");
  row5(2, "SPARK", v);
  fmtValue(v, sizeof(v), P_TPS, "%.2f", pidRaw[P_TPS] * 0.0196f, "V");
  row5(3, "TPS", v);
  fmtValue(v, sizeof(v), P_IAT, "%.0f", tempF(pidRaw[P_IAT]), "\xc2\xb0" "F");
  row5(4, "IAT", v);
}

// Estimate AX-15 gear (1..5), or 0 for Neutral / stopped / clutch in.
static int estimateGear(float rpm, float mph) {
  if (mph < 2.0f || rpm < 450.0f) return 0;
  float actual = rpm / mph;
  int best = 0;
  float bestErr = 0.14f;  // 14 % tolerance around expected rpm/mph
  for (int i = 0; i < 5; i++) {
    float expected = (336.0f * AX15_RATIOS[i] * AXLE_RATIO) / TIRE_INCHES;
    float err = fabsf(actual - expected) / expected;
    if (err < bestErr) {
      bestErr = err;
      best = i + 1;
    }
  }
  return best;
}

static void drawShift() {
  bool hasRpm = fresh(P_RPM);
  bool hasSpd = fresh(P_SPEED);
  float rpm = hasRpm ? pidRaw[P_RPM] * 32.0f : 0.0f;
  float mph = hasSpd ? (SPEED_HALF ? pidRaw[P_SPEED] * 0.5f : (float)pidRaw[P_SPEED]) : 0.0f;
  int gear = (hasRpm && hasSpd) ? estimateGear(rpm, mph) : -1;

  // Top-left: Speed (big)
  oled.setFont(u8g2_font_helvB08_tf);
  oled.drawStr(0, 8, "MPH");
  char spdBuf[12];
  if (hasSpd) snprintf(spdBuf, sizeof(spdBuf), "%.0f", mph);
  else snprintf(spdBuf, sizeof(spdBuf), "--");
  oled.setFont(u8g2_font_logisoso24_tf);
  oled.drawStr(0, 34, spdBuf);

  // Top-right: Gear box
  oled.drawFrame(82, 0, 46, 36);
  oled.setFont(u8g2_font_helvB08_tf);
  oled.drawStr(86, 10, "GEAR");
  char gBuf[4];
  if (gear < 0) snprintf(gBuf, sizeof(gBuf), "-");
  else if (gear == 0) snprintf(gBuf, sizeof(gBuf), "N");
  else snprintf(gBuf, sizeof(gBuf), "%d", gear);
  oled.setFont(u8g2_font_logisoso22_tf);
  int gw = oled.getStrWidth(gBuf);
  oled.drawStr(82 + (46 - gw) / 2, 33, gBuf);

  // Middle row: RPM text + bar up to HIGH_SHIFT_RPM
  char rpmBuf[16];
  if (hasRpm) snprintf(rpmBuf, sizeof(rpmBuf), "%.0f RPM", rpm);
  else snprintf(rpmBuf, sizeof(rpmBuf), "-- RPM");
  oled.setFont(u8g2_font_helvB08_tf);
  oled.drawStr(0, 46, rpmBuf);
  oled.drawFrame(56, 39, 72, 8);
  if (hasRpm) {
    int fill = (int)((rpm / (float)HIGH_SHIFT_RPM) * 68.0f);
    if (fill < 0) fill = 0;
    if (fill > 68) fill = 68;
    oled.drawBox(58, 41, fill, 4);
  }

  // Bottom bar: shift-light status (HIGH SHIFT / PRE / ECO UPSHIFT)
  const char *banner = nullptr;
  bool blink = false;
  if (hasRpm) {
    if (rpm >= HIGH_SHIFT_RPM) {
      banner = "SHIFT!";
      blink = ((millis() / 160) & 1) != 0;
    } else if (rpm >= PRE_SHIFT_RPM) {
      banner = "GET READY";
    } else if (gear >= 1 && gear < 5 && rpm >= ECO_SHIFT_RPM) {
      float mapPsi = fresh(P_MAP) ? pidRaw[P_MAP] * 0.059756f : 7.0f;
      float tpsV = fresh(P_TPS) ? pidRaw[P_TPS] * 0.0196f : 1.4f;
      bool coasting = fresh(P_TPS) ? (tpsV < 0.85f) : (mapPsi < 3.2f);
      bool lightLoad = !coasting && (tpsV < 2.2f) && (mapPsi < 9.5f);
      if (lightLoad) banner = "UPSHIFT ^";
    }
  }

  if (banner) {
    if (!blink) {
      oled.drawBox(0, 50, 128, 14);
      oled.setDrawColor(0);
    } else {
      oled.drawFrame(0, 50, 128, 14);
    }
    oled.setFont(u8g2_font_helvB10_tf);
    int bw = oled.getStrWidth(banner);
    oled.drawStr((128 - bw) / 2, 62, banner);
    oled.setDrawColor(1);
  } else {
    oled.drawHLine(0, 50, 128);
    oled.setFont(u8g2_font_helvB08_tf);
    char info[24];
    snprintf(info, sizeof(info), "ECO %d  SHIFT %d", ECO_SHIFT_RPM, HIGH_SHIFT_RPM);
    oled.drawStr(0, 62, info);
  }
}

// word-wrap text into lines of the current font, max width w
static int wrapText(const char *text, int maxW, char lines[][24], int maxLines) {
  int n = 0;
  const char *p = text;
  while (*p && n < maxLines) {
    int best = 0, lastSpace = -1;
    char buf[24];
    int len = 0;
    while (p[len] && len < 23) {
      buf[len] = p[len];
      buf[len + 1] = 0;
      if (oled.getStrWidth(buf) > maxW) break;
      if (p[len] == ' ') lastSpace = len;
      len++;
      best = len;
    }
    if (p[len] && lastSpace > 0) best = lastSpace;
    if (best == 0) best = 1;
    memcpy(lines[n], p, best);
    lines[n][best] = 0;
    n++;
    p += best;
    while (*p == ' ') p++;
  }
  return n;
}

static void drawCodes() {
  oled.setFont(u8g2_font_helvB08_tf);
  if (!codesRead) {
    oled.drawStr(0, 12, "FAULT CODES");
    oled.setFont(u8g2_font_helvB10_tf);
    oled.drawStr(0, 36, "Press knob");
    oled.drawStr(0, 52, "to read codes");
    return;
  }
  if (codesFailed) {
    oled.setFont(u8g2_font_helvB10_tf);
    oled.drawStr(0, 24, "NO REPLY");
    oled.setFont(u8g2_font_helvB08_tf);
    oled.drawStr(0, 42, "Key on? Check wires.");
    oled.drawStr(0, 56, "Press to try again");
    return;
  }
  if (codeCount == 0) {
    oled.setFont(u8g2_font_helvB10_tf);
    oled.drawStr(0, 24, "NO CODES");
    oled.setFont(u8g2_font_helvB08_tf);
    oled.drawStr(0, 42, codesOk ? "Checksum OK" : "Checksum BAD");
    oled.drawStr(0, 56, "Press to read again");
    return;
  }
  if (codeScroll >= codeCount) codeScroll = codeCount - 1;
  if (codeScroll < 0) codeScroll = 0;
  uint8_t c = codes[codeScroll];
  char head[24];
  snprintf(head, sizeof(head), "CODE %02X  %d/%d", c, codeScroll + 1, codeCount);
  oled.drawStr(0, 9, head);
  if (!codesOk) drawRight(9, "CHK?");
  oled.drawHLine(0, 11, 128);

  const char *text = XJ_DTC_TEXT[c] ? XJ_DTC_TEXT[c] : "UNRECOGNIZED DTC";
  char lines[5][24];
  oled.setFont(u8g2_font_6x10_tf);
  int n = wrapText(text, 128, lines, 5);
  for (int i = 0; i < n; i++) oled.drawStr(0, 22 + i * 10, lines[i]);
  if (codeCount > 1) {
    oled.setFont(u8g2_font_5x7_tf);
    drawRight(63, "press: next");
  }
}

static void drawBright() {
  oled.setFont(u8g2_font_helvB08_tf);
  oled.drawStr(0, 9, "BRIGHTNESS");
  char v[8];
  snprintf(v, sizeof(v), "%d%%", brightPct);
  oled.setFont(u8g2_font_logisoso16_tf);
  drawRight(24, v);
  // bar
  oled.drawFrame(0, 32, 128, 12);
  int w = (brightPct * 124) / 100;
  oled.drawBox(2, 34, w, 8);
  oled.setFont(u8g2_font_helvB08_tf);
  oled.drawStr(0, 60, "Turn: adjust  Press: save");
}

static void drawScreen() {
  oled.clearBuffer();
  switch (page) {
    case PAGE_MAIN: drawMain(); break;
    case PAGE_CHARGE: drawCharge(); break;
    case PAGE_FUEL: drawFuel(); break;
    case PAGE_SHIFT: drawShift(); break;
    case PAGE_CODES: drawCodes(); break;
    case PAGE_BRIGHT: drawBright(); break;
  }
  if (page <= PAGE_SHIFT && !anyFresh()) drawNoLink();
  oled.sendBuffer();
}

// =============================================================================
// Polling
// =============================================================================

// PIDs shown on each live page
static const uint8_t PAGE_PIDS[4][5] = {
  { 0x11, 0x05, 0x02, 0x0E, 0 },
  { 0x0A, 0x24, 0x2D, 0x0B, 0 },
  { 0x0E, 0x0D, 0x15, 0x07, 0x1B },
  { 0x11, 0x41, 0x0B, 0x07, 0 },
};
static const uint8_t PAGE_PID_COUNT[4] = { 4, 4, 5, 4 };
static int pollSlot = 0;
static uint32_t lastPollMs = 0;
static uint8_t failStreak = 0;

static void pollStep() {
  if (page > PAGE_SHIFT) {
    // on the code / brightness pages keep battery and rpm warm slowly
    if (millis() - lastPollMs < 1000) return;
  } else {
    if (millis() - lastPollMs < 40) return;
  }
  lastPollMs = millis();

  uint8_t pid;
  if (page <= PAGE_SHIFT) {
    int cnt = PAGE_PID_COUNT[page];
    if (pollSlot >= cnt) pollSlot = 0;
    pid = PAGE_PIDS[page][pollSlot];
    pollSlot = (pollSlot + 1) % cnt;
  } else {
    pid = (pollSlot++ & 1) ? 0x11 : 0x0A;
  }

  int idx = pidIndexOf(pid);
  uint8_t raw;
  if (sciReadParam(pid, &raw)) {
    pidRaw[idx] = raw;
    pidValid[idx] = true;
    pidTime[idx] = millis();
    lastGoodMs = millis();
    pcmSeen = true;
    failStreak = 0;
  } else {
    if (failStreak < 250) failStreak++;
    // After a run of failures, re-check byte order (e.g. key was off at power-up)
    if (failStreak > 0 && failStreak % 20 == 0) detectByteOrder();  // retry while the PCM stays quiet
  }
}

// =============================================================================
// Setup / loop
// =============================================================================

// Prototypes (the Arduino builder inserts its own prototypes above the enums)
static ButtonEvent pollButton();
static void sciReadCodes();

void setup() {
  Serial.begin(115200);  // USB debug log

  pinMode(PIN_ENC_A, INPUT_PULLUP);
  pinMode(PIN_ENC_B, INPUT_PULLUP);
  pinMode(PIN_ENC_SW, INPUT_PULLUP);
  encPrev = (digitalRead(PIN_ENC_A) << 1) | digitalRead(PIN_ENC_B);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_A), encISR, CHANGE);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_B), encISR, CHANGE);

  prefs.begin("xjmon", false);
  brightPct = prefs.getUChar("bright", BRIGHT_DEFAULT_PCT);
  if (brightPct < BRIGHT_MIN_PCT || brightPct > 100) brightPct = BRIGHT_DEFAULT_PCT;

#if !OLED_USE_SPI
  Wire.begin(PIN_OLED_SDA, PIN_OLED_SCL);
#endif
  oled.begin();
  applyBrightness();

  oled.clearBuffer();
  oled.setFont(u8g2_font_logisoso16_tf);
  oled.drawStr(4, 30, "XJ MONITOR");
  oled.setFont(u8g2_font_helvB08_tf);
  oled.drawStr(4, 48, "1991-95 SBEC  SCI");
  oled.sendBuffer();

  // SCI UART: hardware UART 1, inverted, RX/TX on the chosen pins.
  // Leave the RX pin as a plain input: no pull-up (an external pull-up on
  // SCI-TX blocked reception on the test car).
  pinMode(PIN_SCI_RX, INPUT);
  Serial1.begin(SCI_BAUD, SERIAL_8N1, PIN_SCI_RX, PIN_SCI_TX, true);

  delay(600);
  detectByteOrder();
  Serial.printf("XJ MONITOR start, byte order %s\n", nibbleSwap ? "swapped" : "normal");
}

void loop() {
  // knob turn
  int d = encoderDetents();
  if (d != 0) {
    if (page == PAGE_BRIGHT) {
      int b = (int)brightPct + d * BRIGHT_STEP_PCT;
      if (b < BRIGHT_MIN_PCT) b = BRIGHT_MIN_PCT;
      if (b > 100) b = 100;
      if (b != brightPct) { brightPct = (uint8_t)b; brightDirty = true; applyBrightness(); }
    } else {
      page = (page + d) % TURN_PAGES;
      if (page < 0) page += TURN_PAGES;
      pollSlot = 0;
    }
  }

  // knob press
  ButtonEvent ev = pollButton();
  if (ev == BTN_LONG) {
    if (page != PAGE_BRIGHT) { returnPage = page; page = PAGE_BRIGHT; }
  } else if (ev == BTN_SHORT) {
    if (page == PAGE_BRIGHT) {
      saveBrightness();
      page = returnPage == PAGE_BRIGHT ? PAGE_MAIN : returnPage;
      pollSlot = 0;
    } else if (page == PAGE_CODES && codesRead && !codesFailed && codeCount > 1) {
      if (codeScroll + 1 < codeCount) {
        codeScroll++;          // next stored code
      } else {
        codeScroll = 0;        // after the last one, ask the computer again
        sciReadCodes();
      }
    } else if (page == PAGE_CODES) {
      oled.clearBuffer();
      oled.setFont(u8g2_font_helvB10_tf);
      oled.drawStr(0, 36, "Reading codes...");
      oled.sendBuffer();
      sciReadCodes();
    } else {
      page = PAGE_CODES;
    }
  }

  pollStep();

  static uint32_t lastDraw = 0;
  if (millis() - lastDraw >= 100) {
    lastDraw = millis();
    drawScreen();
  }
}

// XJ SCI bridge: USB serial <-> Chrysler SCI bus (OBD1 SBEC engine computer).
//
// Turns a 5 V Arduino (Nano, Uno or Mega) into a USB adapter for the 7812.5 baud
// SCI line on 1991-1995 Jeep/Chrysler engine computers. OBD1 SCI is electrically
// inverted compared to a normal serial port; SoftwareSerial's inverse_logic flag
// handles that, so no inverter chip is needed.
//
// Wiring (as tested on a 1994 Cherokee 4.0, see docs/wiring.md):
//   D10 (Arduino RX) <---------------------- PCM SCI-TX  (the PCM talks on this one)
//   D11 (Arduino TX) ----------------------> PCM SCI-RX  (the PCM listens on this one)
//   GND              <---------------------- diagnostic connector ground
// No external pull-up on D10: on the test car a 1k pull-up to 5 V held the line high and nothing
// was ever received. The Nano's internal pull-up (enabled below) is enough.
//
// USB protocol (115200 baud):
//   On reset the bridge prints "XJBRIDGE 1.2" and waits for text commands:
//     PROBE   -> "IDLE HIGH% <0-100>"  how often D10 reads high over 200 ms
//     ID      -> "XJBRIDGE 1.2"        identify without resetting (1.1 and later)
//     (empty) -> "XJBRIDGE 1.2"        a bare newline also identifies (1.1 and later)
//     GO I    -> "OK INVERTED"         start bridging, inverted logic (OBD1)
//     GO N    -> "OK NORMAL"           start bridging, normal logic
//   After GO, every byte is passed straight through in both directions.
//   Send one byte at a time and wait for its echo: SoftwareSerial blocks
//   interrupts while it transmits, so a burst from the PC could be dropped.
//
// Leaving bridge mode (1.1 and later): while bridging, if the USB side has been
// quiet for at least 50 ms and then sends ESC "XJEXIT\n" (1B 58 4A 45 58 49 54 0A),
// the bridge stops forwarding, sends 00 to the PCM (so it stops repeating a value),
// goes back to command mode and prints "XJBRIDGE 1.2". The ESC and the bytes after
// it are held back and never reach the PCM unless a later byte fails to match, in
// which case the held bytes are forwarded exactly as if they had arrived normally.
// Version 1.0 had no way out of bridge mode except a reset.
//
// Status LED (1.2 and later), the onboard LED on D13:
//   Command mode (waiting for GO I / GO N): slow heartbeat, 120 ms on, 880 ms off.
//   Bridge mode: the LED turns on for ~25 ms each time a byte arrives from the PCM,
//   so it flickers while the computer is talking and stays off if the PCM goes quiet.
//   All LED timing uses millis() and never blocks, so SCI timing is unaffected.

#include <SoftwareSerial.h>
#include <new>

const uint8_t SCI_RX_PIN = 10;
const uint8_t SCI_TX_PIN = 11;
const long USB_BAUD = 115200;
const long SCI_BAUD = 7812;  // nominal 7812.5 baud

const char GREETING[] = "XJBRIDGE 1.2";
const uint8_t ESCAPE_BYTE = 0x1B;
const char ESCAPE_TAIL[] = "XJEXIT\n";  // must follow the ESC
const uint8_t ESCAPE_LEN = 8;           // ESC + 7 tail bytes
const unsigned long ESCAPE_GUARD_MS = 50;

alignas(SoftwareSerial) static uint8_t sciStorage[sizeof(SoftwareSerial)];
SoftwareSerial *sci = nullptr;

// Escape matcher state (bridge mode only).
uint8_t escBuf[ESCAPE_LEN];
uint8_t escLen = 0;          // bytes held back so far, 0 = not matching
unsigned long lastUsbByteMs = 0;
bool usbSeen = false;

// Status LED (non-blocking).
const unsigned long HEARTBEAT_ON_MS = 120;
const unsigned long HEARTBEAT_PERIOD_MS = 1000;
const unsigned long PCM_PULSE_MS = 25;
unsigned long pcmPulseUntilMs = 0;
bool pcmPulseActive = false;

void updateLed() {
  unsigned long now = millis();
  if (!sci) {
    // Command mode: slow heartbeat.
    pcmPulseActive = false;
    digitalWrite(LED_BUILTIN, (now % HEARTBEAT_PERIOD_MS) < HEARTBEAT_ON_MS ? HIGH : LOW);
    return;
  }
  // Bridge mode: on only while a recent PCM byte's pulse window is open.
  if (pcmPulseActive && (long)(now - pcmPulseUntilMs) >= 0) {
    pcmPulseActive = false;
    digitalWrite(LED_BUILTIN, LOW);
  }
}

void notePcmByte() {
  pcmPulseUntilMs = millis() + PCM_PULSE_MS;
  if (!pcmPulseActive) {
    pcmPulseActive = true;
    digitalWrite(LED_BUILTIN, HIGH);
  }
}

void setup() {
  pinMode(SCI_RX_PIN, INPUT_PULLUP);
  pinMode(SCI_TX_PIN, INPUT);  // don't drive the bus until told to
  pinMode(LED_BUILTIN, OUTPUT);
  digitalWrite(LED_BUILTIN, LOW);
  Serial.begin(USB_BAUD);
  Serial.println(GREETING);
}

// Percentage of samples where the PCM transmit line reads high over ~200 ms.
uint8_t probeIdle() {
  uint16_t high = 0;
  for (uint16_t i = 0; i < 2000; i++) {
    if (digitalRead(SCI_RX_PIN)) high++;
    delayMicroseconds(100);
  }
  return high / 20;
}

void handleCommands() {
  static char line[16];
  static uint8_t len = 0;

  while (Serial.available()) {
    char c = Serial.read();
    if (c == '\r') continue;
    if (c != '\n') {
      if (len < sizeof(line) - 1) line[len++] = c;
      continue;
    }
    line[len] = 0;
    len = 0;

    if (!strcmp(line, "PROBE")) {
      Serial.print(F("IDLE HIGH% "));
      Serial.println(probeIdle());
    } else if (!strcmp(line, "ID") || line[0] == 0) {
      Serial.println(GREETING);
    } else if (!strcmp(line, "GO I") || !strcmp(line, "GO N")) {
      bool inverted = line[3] == 'I';
      sci = new (sciStorage) SoftwareSerial(SCI_RX_PIN, SCI_TX_PIN, inverted);
      sci->begin(SCI_BAUD);
      digitalWrite(SCI_RX_PIN, HIGH);  // the internal pull-up: the only one this line needs
      escLen = 0;
      usbSeen = false;
      pcmPulseActive = false;
      digitalWrite(LED_BUILTIN, LOW);
      Serial.println(inverted ? F("OK INVERTED") : F("OK NORMAL"));
      Serial.flush();
      return;
    } else {
      Serial.println(F("ERR"));
    }
  }
}

// Forward anything held back by the escape matcher, in order.
void flushEscape() {
  for (uint8_t i = 0; i < escLen; i++) sci->write(escBuf[i]);
  escLen = 0;
}

void leaveBridge() {
  sci->write((uint8_t)0x00);  // tell the PCM to stop repeating a streamed value
  delay(5);
  sci->end();
  sci->~SoftwareSerial();
  sci = nullptr;
  pinMode(SCI_TX_PIN, INPUT);  // don't drive the bus while idle in command mode
  escLen = 0;
  Serial.println(GREETING);
}

void bridgeByte(uint8_t b) {
  unsigned long now = millis();
  bool quietBefore = !usbSeen || (now - lastUsbByteMs) >= ESCAPE_GUARD_MS;
  lastUsbByteMs = now;
  usbSeen = true;

  if (escLen == 0) {
    if (b == ESCAPE_BYTE && quietBefore) {
      escBuf[escLen++] = b;
      return;
    }
    sci->write(b);
    return;
  }

  uint8_t want = (escLen - 1 < strlen(ESCAPE_TAIL)) ? (uint8_t)ESCAPE_TAIL[escLen - 1] : 0xFF;
  if (b == want) {
    escBuf[escLen++] = b;
    if (escLen == ESCAPE_LEN) leaveBridge();
    return;
  }
  // Not the escape sequence: forward what was held, then handle this byte normally.
  flushEscape();
  if (b == ESCAPE_BYTE) {  // a fresh ESC right after a mismatch can't have had 50 ms of quiet
    sci->write(b);
    return;
  }
  sci->write(b);
}

void loop() {
  updateLed();
  if (!sci) {
    handleCommands();
    return;
  }
  while (sci && Serial.available()) bridgeByte((uint8_t)Serial.read());
  // A held ESC that never completes (the PC sent a real 1B and stopped) must not be lost.
  if (sci && escLen && !Serial.available() && (millis() - lastUsbByteMs) >= 250) flushEscape();
  while (sci && sci->available()) {
    Serial.write((uint8_t)sci->read());
    notePcmByte();
  }
  updateLed();
}

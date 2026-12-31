# XJ console monitor (standalone SBEC display in the lower console tray)

A small standalone gauge for a 1991–95 Jeep Cherokee XJ. It sits in the front tray of the lower center console (the spot the Thingiverse 7311588 blank panel replaces), reads the engine computer over the OBD1 SCI line, and shows live data on a 2.42" OLED. It works on its own: no laptop, no phone, no XJ Scan connection needed.

| File | What it is |
|---|---|
| `xj_monitor/xj_monitor.ino` | ESP32-C3 firmware (Arduino) |
| `xj_monitor/xj_dtc_table.h` | Fault-code text, generated from `src/lib/xj/dtc.ts` |
| `make_dtc_header.py` | Rebuilds that header if the app's code table changes |
| `make_console_monitor.py` | Parametric script that cuts the panel and builds the bezel |
| `xj_console_monitor_panel.stl` | Modified blank panel: OLED window, rear pocket, mounting holes, encoder hole |
| `xj_console_monitor_wedge_bezel.stl` | 10° tilt bezel that glues around the window |
| `monitor_stl_preview.png` | Rendered views of both parts |

The same STLs, scripts and this firmware are downloadable from the **Console Monitor** tab in XJ Scan (`/diag/`).

---

## 1. Printed parts

Based on **Jeep Cherokee XJ (pre-96) Center Console Gauge Pod or Switch Panel** by tommysalami69, Thingiverse thing 7311588, licensed CC BY-SA. These modified files carry the same license.

### Panel (`xj_console_monitor_panel.stl`)

Coordinates below are the blank STL's own (X across the console, Y front/back, Z up from the flat back). Pad centre is X +0.9, Y −83.2.

| Feature | Size / position |
|---|---|
| Blank plate | 180.0 × 77.9 mm, 103.0 mm including the 4 weld tabs |
| Raised pad | top at Z 4.0, flat back at Z 0; usable flat rectangle about 145 × 54.5 mm |
| OLED window | **57.0 × 30.0 mm**, centre X −12.1 (13 mm left of pad centre), Y −83.2 |
| Rear pocket | 73.2 × 44.2 mm, **1.0 mm deep** into the back, leaves 3.0 mm of panel; locates a 72 × 43 mm OLED PCB |
| OLED mounting holes | 4 × ⌀2.4 mm (M2 clearance) on a **66 × 37 mm pitch**. This pitch is assumed (3 mm in from each PCB corner). **Measure your board.** |
| Encoder hole | **⌀7.5 mm** for the EC11 M7 bushing, centre X +41.9, Y −83.2 (18 mm right of the OLED PCB edge) |

All of these sit inside the usable flat rectangle.

### Wedge bezel (`xj_console_monitor_wedge_bezel.stl`)

75.0 × 47.0 mm footprint, 57 × 30 mm window, 10° slope: 1.6 mm at the thin edge, **9.89 mm at the thick edge**. Glue it on the pad around the window. Turn it so the thick edge is on the side away from you if you want the frame to lean the view toward the driver; it is only a frame, the OLED itself stays flat behind the panel.

### Changing dimensions

Edit the `PARAMETERS` block at the top of `make_console_monitor.py` (window, PCB size, pocket depth, hole pitch, encoder position and gap, bezel size and angle), then:

```
pip install trimesh manifold3d numpy scipy rtree
python3 make_console_monitor.py
python3 make_console_monitor.py --pcb 61.5 39.5 --no-mount-holes    # Waveshare 2.42" board
```

Put `Jeep_XJ_Center_Console_Blank.stl` next to the script. The script prints where each feature lands and warns if anything falls outside the flat pad.

### Printing

- **ASA** is the best choice for a Jeep interior (heat and sun). **PETG** is fine too. The original designer used PLA for two years with no trouble, but preferred PETG or ASA.
- Print orientation: one pair of weld tabs dips about 3 mm **below** the flat back, and the other pair rises to about 16 mm, so neither side sits flat on the bed. Slice it flat-back down and let the slicer put supports under the plate (the plate then sits 3 mm up), or print it on edge with supports. Check the slicer preview before printing.
- Print the bezel flat side down.
- 0.2 mm layers, 3–4 walls.

### Fit checks before installing

1. **Depth behind the panel: you need at least 25 mm** in the console cavity. The EC11 body plus pins is about 20–25 mm deep; the OLED plus its header is about 8–12 mm. Measure with the original tray out.
2. Measure your OLED PCB outline, its viewing area, and the **mounting-hole spacing**. Common 7-pin 2.42" SSD1309 boards are 72 × 43 mm with a 57.0 × 29.5 mm viewing area; the Waveshare board is 61.5 × 39.5 mm. Regenerate if yours differs.
3. Check the EC11 bushing fits the 7.5 mm hole (standard is M7 × 0.75).
4. Install the panel the same way as the original tray: melt the four tabs to the console with a soldering iron.

---

## 2. Parts (BOM)

| Qty | Part | Notes |
|---|---|---|
| 1 | ESP32-C3 SuperMini | about 22.5 × 18 mm, USB-C |
| 1 | 2.42" 128×64 SSD1309 OLED, SPI (7-pin) | I2C also supported, see firmware `OLED_USE_SPI` |
| 1 | EC11 rotary encoder with push switch, with knob | M7 bushing |
| 1 | 12 V → 5 V buck converter, automotive rated | must survive load-dump spikes; a cheap unbranded buck can die on a spike |
| 1 | Inline fuse holder + **1 A** fuse | on the 12 V feed, close to where it taps power |
| 1 | TVS diode, e.g. SMBJ24A or P6KE24A | across the buck input to ground (cathode to +12 V) |
| 1 | 1N5819 Schottky diode (optional) | in series on +12 V for reverse-polarity protection |
| 1 | 10 kΩ + 20 kΩ resistors (or 1 kΩ + 2 kΩ) | divider for SCI-TX → ESP32 RX |
| – | Hookup wire, 1/4" male spade terminals | same spades as the XJ Scan plug |
| – | M2 screws + nuts (or threaded inserts / hot glue) | OLED to panel |
| 1 | Printed panel + bezel | ASA or PETG |

---

## 3. Wiring

### Power

```
switched 12 V (ignition-on circuit, NOT diagnostic plug cavity 6)
   ── 1 A fuse ── (optional 1N5819) ── buck IN+        buck IN− ── chassis / battery ground
                                        │  TVS diode across IN+ / IN−
                                      buck OUT 5 V ── ESP32-C3 "5V" pin
                                      buck OUT GND ── ESP32 GND
```

- Use a **switched** 12 V circuit so the monitor turns off with the key. A fuse-box tap or an ignition-switched accessory wire is fine. Do not use diagnostic plug cavity 6.
- Set or check the buck output is 5.0–5.2 V **before** connecting the ESP32.
- The TVS clamps spikes; the fuse protects the wiring if the buck or a wire shorts.

### SCI data lines

Diagnostic plug cavities (XJ Scan numbering, see `attachments/connector.md`): **2 = ground, 3 = PCM receive (about 5 V key on), 4 = PCM transmit (about 0 V key on), 6 = 12 V, never connect.** Meter every cavity first.

The PCM's SCI lines are **5 V logic**. ESP32-C3 GPIO pins are **3.3 V only** and are not 5 V tolerant.

**PCM transmit (cavity 4) → ESP32 RX (GPIO20), through a divider:**

```
cavity 4 (PCM SCI-TX) ──── 10 kΩ ──┬──── GPIO20 (SCI RX)
                                   │
                                 20 kΩ
                                   │
                                  GND
```

- 5 V × 20 / (10 + 20) = **3.33 V** at the ESP32 pin. 1 kΩ / 2 kΩ gives the same ratio.
- **No pull-up resistor** to 5 V or 3.3 V on this line. On the test car a 1 kΩ pull-up to 5 V held SCI-TX high and nothing was received (`attachments/wiring.md`). The divider's 20 kΩ goes to **ground**, not to a supply, so it does not hold the line high. It does load the line with 30 kΩ (3 kΩ with 1k/2k); if readings are flaky, use the 10k/20k values or a proper level shifter.
- The firmware leaves GPIO20 as a plain input (no internal pull-up).
- Alternative: a 5 V ↔ 3.3 V level-shifter module (BSS138 type). Feed its HV side from the buck's 5 V and LV side from the ESP32 3V3 pin.

**ESP32 TX (GPIO21) → PCM receive (cavity 3):**

- Direct wire. The ESP32 drives 3.3 V, and a 5 V logic input usually reads 3.3 V as high, but this has **not been tested on the Jeep**. If the monitor shows NO PCM and you suspect the computer never hears the requests, put the TX line through the level shifter (LV → HV direction) so it reaches 5 V.

**Ground:** ESP32 GND, buck GND and diagnostic plug **cavity 2** must all be joined.

### Pinout

| ESP32-C3 SuperMini | Connects to | Notes |
|---|---|---|
| 5V | buck 5 V output | |
| GND | buck GND, cavity 2 | common ground |
| GPIO20 | cavity 4 via 10k/20k divider | SCI RX, inverted UART |
| GPIO21 | cavity 3 | SCI TX |
| GPIO4 | OLED CLK / D0 | SPI clock |
| GPIO6 | OLED MOSI / D1 | SPI data (some modules label it SDA) |
| GPIO7 | OLED CS | |
| GPIO3 | OLED DC | |
| GPIO1 | OLED RES | set `PIN_OLED_RST = -1` if the module has no reset pin |
| 3V3 | OLED VCC | most modules also accept 5 V; 3.3 V is safe |
| GND | OLED GND | |
| GPIO0 | EC11 A | other side of A/B pair to GND |
| GPIO10 | EC11 B | |
| GPIO5 | EC11 SW | push switch, other side to GND |
| GND | EC11 common (C) and switch common | |

I2C OLED option (`#define OLED_USE_SPI 0`): SDA → GPIO8, SCL → GPIO9. Both are strapping pins; the I2C pull-ups keep them high at boot, which is what they need.

GPIO 8 is the on-board LED, GPIO 9 is the BOOT button, GPIO 18/19 are USB. None are used in the SPI build.

---

## 4. Firmware

### Upload

1. Arduino IDE → Boards Manager → install **esp32 by Espressif Systems** (3.x).
2. Library Manager → install **U8g2** by olikraus.
3. Open `xj_monitor/xj_monitor.ino` (the folder name must match the sketch name).
4. Tools → Board → **ESP32C3 Dev Module** (or "Nologo ESP32C3 Super Mini"). Enable **USB CDC On Boot** if you want the USB log.
5. Pick the port, Upload. If it won't upload, hold BOOT, tap RESET, release BOOT, and try again.

Built and checked here with arduino-cli, esp32 core 4.0.0 and U8g2 2.36.19: compiles with no warnings for the Nologo ESP32C3 Super Mini board in both SPI and I2C modes. **It has not been run on hardware or on the Jeep yet.**

### SCI settings

```cpp
Serial1.begin(7812, SERIAL_8N1, PIN_SCI_RX, PIN_SCI_TX, true);
```

- ESP32-C3 has two hardware UARTs; `Serial1` is the second one. USB logging stays on `Serial`.
- Signature in core 4.0.0: `begin(baud, config, rxPin, txPin, invert, timeout_ms, rxfifo_full_thrhd)`. `invert = true` flips RX and TX polarity in hardware, which OBD1 SCI needs (the line idles LOW).
- 7812.5 baud nominal. The baud value is a whole number, so 7812 is used, the same as the tested `xj_bridge.ino`; the error is under 0.01 %.

### Protocol (same as XJ Scan)

- Live value: send `14`, wait for echo, send the PID, wait for echo, read the value, send `00` to stop the repeats.
- Fault codes: send `10`, collect the reply until the line is quiet for 80 ms. Reply is `10`, one byte per code, `FD`/`FE` end markers, checksum. `10 FE ..` means no codes.
- Byte order: some computers swap the two 4-bit halves of each byte. At start-up the firmware tries normal, then swapped, and keeps the one where battery voltage (0x0A) reads 9–16.5 V, same test as XJ Scan.
- It only reads. It never sends erase (`17`), trim reset (`23 02`) or actuator tests.

### Pages and controls

Turn the knob to move through the pages.

| Page | Shows | PID and scaling |
|---|---|---|
| 1 Main Drive | RPM, Coolant °F, O2 V, LTFT % | 0x11 `raw×32`; 0x05 `1.8×(raw−128)+32`; 0x02 `raw×0.0196`; 0x0E `(raw−128)×100/384` |
| 2 Charging & Temp | Battery V, Target charging V, Batt/Amb temp °F, MAP psi | 0x0A `raw×0.0625`; 0x24 `raw×0.0625`; 0x2D temp formula; 0x0B `raw×0.059756` |
| 3 Fuel, Spark & Air | LTFT counts (and %), Idle fuel adapt counts, Spark °, TPS V, IAT °F | 0x0E `raw−128`; 0x0D `raw−128`; 0x15 `raw×0.5`; 0x07 `raw×0.0196`; 0x1B temp formula |
| 4 Speed, Gear & Shift | Speed mph (XJ ÷2 fix), RPM, AX-15 gear (`N` / `1–5`), and `UPSHIFT ^` / `SHIFT!` bar | 0x41 `raw×0.5`; 0x11 `raw×32`; 0x0B MAP; 0x07 TPS |
| 5 Fault Codes | Stored codes as hex with the XJ Scan text | `10` on demand |
| 6 Brightness | Contrast 10–100 % in 10 % steps | `u8g2.setContrast()` |

- **Short press**: on page 4, reads codes; if more than one is stored, each press shows the next, and after the last it reads again. On page 5, saves brightness and goes back. On other pages, jumps to page 4.
- **Long press (0.8 s)**: opens the brightness page from anywhere.
- Brightness is saved in flash (Preferences, namespace `xjmon`) and restored at the next key-on.
- A value that has not updated for 4 seconds shows `--`. `NO PCM` / `PCM LOST` appears when nothing is being received (key off, wiring).
- Only the PIDs on the current page are polled, so the screen updates several times a second.

Page 2 is set up for the hot-idle charging question: compare **BATT** (actual) with **TARGET** (what the computer is asking for) while watching **BATT TEMP**.

### If the picture is wrong

- Shifted, noisy or blank picture: change `NONAME2` to `NONAME0` in the two display constructor lines.
- Upside down: `#define OLED_ROTATION 2`.
- Knob works backwards: `ENC_DIRECTION = -1`.
- Pages skip or jump two at a time: change `ENC_STEPS_PER_DETENT` (2 or 4).

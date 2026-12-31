# XJ Scan — Complete Project & Diagnostic Reference
# Handed to JEEP BOT on 2026-12-19

This is the full working context from the multi-week development of XJ Scan and the diagnosis of a 1991–95 Jeep Cherokee 4.0 rich condition. Keep this as permanent reference.

## 1. What XJ Scan is

Browser-based shop tool for 1991–95 Jeep/Chrysler SBEC (OBD1 SCI) engine computers. Built as a TanStack Start + Vite web app that talks to an Arduino Nano bridge over the Web Serial API. Demo mode works without hardware.

Key files in the tarball:
- `src/` — the web app (routes, components/xj, lib/xj)
- `attachments/xj_bridge.ino` — the Nano firmware that must be uploaded
- `attachments/protocol.md`, `parameters.md`, `wiring.md`, `troubleshooting.md` — original docs
- `attachments/xj_protocol.py`, `xj_scan.py` — original Python CLI tools that the web app was based on
- Two CSV drive logs
- `public/diag/` — 3D-printable STLs (diag plug, Nano housing)

## 2. Hardware

**Bridge board:** Elegoo Nano Mini-B (CH340 USB chip, ATmega328P). Pins face down; 6-pin ICSP header on top. Mini-USB jack.

**Firmware (`xj_bridge.ino`):**
- SoftwareSerial on D10 (Arduino RX ← PCM SCI-TX) and D11 (Arduino TX → PCM SCI-RX)
- `inverse_logic = true` because OBD1 SCI is electrically inverted. No external inverter chip.
- Internal pull-up on D10. No external pull-up (a 1k to 5 V blocked reception on the test car).
- USB at 115200 baud.
- On reset prints `XJBRIDGE 1.0`.
- Text commands before bridging: `PROBE` (idle high %), `GO I` (start inverted bridge), `GO N` (start normal).
- After GO, every byte passes straight through both directions. Send one byte at a time from the PC side; SoftwareSerial blocks interrupts while transmitting.

**Wiring (tested on 1994 Cherokee 4.0):**
- D10 ← PCM SCI-TX (the line the PCM talks on)
- D11 → PCM SCI-RX (the line the PCM listens on)
- GND ↔ diagnostic connector ground
- Diagnostic connector is the 6-pin under-dash plug. Male printable plug exists so spade terminals can be inserted cleanly instead of loose probes.

**Upload notes:** Elegoo CH340 boards need “Old Bootloader” in the Arduino IDE and sometimes a manual reset when the programmer says “not in sync”. After upload, open Serial Monitor at 115200 and press the physical reset to see the banner.

**3D prints (in public/diag/):**
- `xj_diag_male.stl` / `xj_diag_plug.zip` — male end that goes around the OE female diagnostic connector, pockets for spade terminals, 11 mm pitch, blank 12 V corner, zip-tie groove.
- `xj_nano_minib.zip` — clamshell housing for the Elegoo Nano Mini-B (pins down, 6-pin on top). Pin well ~10 mm deep, corner pads, side zip-tie ears/slits, Mini-USB notch, wire exit, lid snap rebate. Designed to live under the dash, cable-tied, powered from a car USB port.

**Power:** 5 V from laptop USB or car USB. Display experiments (I2C OLED + EC11 encoder for a laptop-free dash gauge) were explored but not the current primary path. The web app is what is in use.

## 3. SCI Protocol (7812.5 baud, inverted)

Every byte the tools send is echoed by the computer. Send one byte, wait for the echo, then the next. Bursts get dropped.

| Command | What it does |
|---------|--------------|
| `10` | Read stored fault codes. Reply: `10`, one byte per code, then `FE`/`FD` end markers + checksum. `10 FE 0E` = no codes. |
| `14 <pid>` | Read one live parameter. Computer echoes, then repeats the value byte until it receives `00`. |
| `15 <hi> <lo>` | Read one byte of PCM memory (read-only). Whole 32 KB can be dumped. |
| `13 <id>` | Start an actuator test. `13 00` stops it. |
| `17` | Erase fault codes. **Also clears learned fuel trim.** |
| `19 <rpm/8>` | Ask the computer to hold an idle speed. Must be resent ~2×/s. Park only. |
| `23 02` | Reset long-term fuel trim to neutral (raw 128). Replies `F0`. |
| `1A <id>` | Switch tests (limited, not fully enumerated in the UI). |

**Actuator IDs available in the Tests tab:**
- Coils 1–3 (`01`–`03`)
- Injectors 1–6 (`04`–`06`, `1D`–`1F`) — these spray fuel; use briefly, outdoors
- Idle air control motor (`07`)
- Radiator fan (`08`), A/C clutch (`09`), ASD relay (`0A`), ASD fuel system (`1C`)
- Evap purge (`0B`), fuel pump relay (`33`)
- Alternator field (`0D`), tach output (`0E`)
- TCC (`0F`), overdrive solenoid (`16`), EGR (`10`)
- Cruise parts (`0C`, `1A`, `1B`, `2C`)
- All solenoids/relays (`14`) — avoid; prefer single tests

If the Jeep doesn’t have cruise, EGR, or an automatic, those buttons do nothing.

## 4. Live Parameters (from parameters.md and catalog.ts)

Default logged:
- `0x11` Engine speed — raw × 32 rpm
- `0x05` Coolant temp — 1.8 × (raw − 128) + 32 °F
- `0x1B` Intake air temp — same formula
- `0x07` TPS — raw × 0.0196 V
- `0x0B` MAP — raw × 0.059756 psi (healthy 4.0 idle usually 4–6 psi)
- `0x02` Upstream O2 — raw × 0.0196 V
- `0x0A` Battery — raw × 0.0625 V
- `0x15` Spark advance — raw × 0.5 °
- `0x0C` Target idle air — raw steps
- `0x41` Vehicle speed — raw mph. **Reads about double on the test Cherokee.** Halve it.
- `0x0E` Long-term fuel trim — raw − 128 counts. One count ≈ 0.26 % (1/384). Zero = no correction. Negative = removing fuel. Computer allows roughly raw 108–168 (−5.2 % to +10.4 %).
- `0x3B` Fuel system status — **does not answer** on many 1994 computers (always garbage / held). Closed loop is confirmed by the O2 swinging past ~0.45 V.

Also useful:
- `0x0D` Idle fuel adaptation — same scale as LTFT, idle cell only
- `0x42` Upstream O2 state — A0 lean, B1 rich, FF center
- `0x08` Minimum TPS voltage
- `0x06` / `0x1C` / `0x40` coolant / IAT / MAP sensor voltages
- `0x0F` Baro, `0x45` MAP vacuum
- `0x12` Cam/crank sync

**Important trim quirk:** Other tools (including ChryslerScanner) sometimes treat the high bit as a sign and report the opposite direction. Raw 110 is −4.7 %, not +21 %. The web app logs counts from 128.

## 5. Web App State (as of last changes)

- Palette is now red and black (bg `#0c0c0c`, surface `#141414`, accent `#c8102e`, warn `#ff5a5a`). Earlier forest/brass/oxblood palette was replaced at user request. Favicon and og.jpg were updated to match.
- Gauge cluster view: black background, up to 8 dials with needle + large number, metric picker, warmup preset.
- Live page, hookup guidance, demo mode, CSV logging, DTC read/erase, actuator tests, raw bytes panel.
- Logging currently keeps rows in memory (cap ~8000) and offers CSV download. Long logs can hitch the page because the whole table is copied. Suggested improvement (not yet built): stream/append via File System Access API or write to IndexedDB and keep only a short tail in React state.
- Polling: gauges and selected live params are unioned. Stale values marked “(held)”. Rate shown as readings/s.
- No board firmware change was required for the gauge view or color change — browser only.
- Brand assets: `public/favicon.svg`, `public/og.jpg` (red needle on black). site.json title “XJ Scan”, card custom, not a game.

## 6. Diagnostic History — User’s Jeep

Two logs exist in the tarball:
1. `xj_2026-12-12T15-13-40-581Z.csv` — earlier startup/warmup
2. `xj_2026-12-15T13-00-20-927Z.csv` — 25-minute drive (2636 rows, ~0.37–0.57 s per row)

**Findings from the 15 Dec drive:**
- Cold start at 68 °F. Fired at ~6 s, flared to 1440 rpm, settled ~900 rpm. No stumble in this capture. Battery dipped to 8.3 V on crank then charged 13.3–14.7 V.
- LTFT stayed at −24 counts (~ −6.25 %) for the entire drive, cold and hot, idle and cruise. It never moved. This is at or past the computer’s learned floor.
- O2 sensor switches (reaches ~0.04 V on overrun, ~0.92 V rich). It is not dead. On slow sampling the average looks rich-of-center because zirconia sensors sit high and dip lean briefly; many lean spikes are missed at ~2 samples/s.
- Hot idle MAP ~5.0 psi (normal 4–6). Not a vacuum leak.
- Coolant rose normally to ~192 °F. One single 243 °F sample was a glitch (neighbors were 185/189).
- Fuel-system status column is garbage on every row (all bits + held). Ignore it.
- Speed channel maxed at 113; on this Jeep it reads ~double, so ~55 mph real. Throttle never went wide open.
- End of log was a rev in park; TPS was held so don’t trust that number.

**What this means:**
- The −24 is a current correction, not leftover memory. A stale value would have walked back once the engine was hot and in closed loop. It didn’t.
- A failed fuel-pressure regulator (torn diaphragm or stuck at 39 psi with vacuum) does not fit well. A torn diaphragm usually puts liquid fuel in the vacuum hose and makes the idle obviously worse. A rail stuck at 39 instead of 31 is ~12 % extra fuel; SBEC short-term can still move the mixture enough that the O2 would be centered if the sensor is honest. The drive was too normal for that.
- The hard facts are: trim pegged negative at the floor, O2 still switches, MAP and coolant look normal, no code 52-style stuck-rich behavior.

**Recommended next tests (factory-style, using the scanner):**
1. Hot, coolant >180 °F, hold ~1500 rpm. Log only O2 voltage, O2 state, MAP, LTFT, and idle fuel adaptation (0x0D). Drop slow channels so O2 updates faster.
2. Force lean: pull a small vacuum hose. MAP must rise. O2 must fall under 0.3 V. If MAP moves and O2 stays high → sensor or wire problem. If O2 dives lean → sensor can see oxygen, so high readings mean real extra fuel.
3. Force rich / pressure check: put the hose back, pull the fuel-pressure regulator vacuum hose. O2 should climb and stay >0.6 V. With a gauge: ~31 psi with hose connected, rises 8–10 psi with hose off. No fuel should come out of the hose. If pressure behaves and no fuel in the hose, the regulator is not the cause.
4. Compare the two trim cells (0x0E current cell vs 0x0D idle cell) after hot idle and after steady cruise. Both pegged → problem in every cell (pressure or sensor). Only idle pegged → idle-only (injector seep, purge).
5. Read codes first. No code 52 means the computer never called the sensor stuck rich.
6. Reset trim with `23 02` only if you want to watch the relearn. Do not reset before a drive you want to compare. After reset it starts at 0 and the next hot drive shows how fast and in which cells it returns.

**Reset method in the app:**
Stop live data. Live tab → Raw bytes → type `23 02` → Send. Expect reply `F0`. Key on is enough. Do not use Erase (`17`) unless you also want codes gone; that clears trim too.

## 7. Color / UI History

User originally asked for a classier XJ-inspired palette (forest black #101614, hunter #18211c, parchment #f3efe4, antique brass #c6a15a, oxblood #6e2e2a). Later asked for red and black. Current tokens are the red/black set. Gauge needles use the accent color.

## 8. What the Bot Should Be Able to Do

- Analyze new CSV logs the same way (phase the drive, O2 by coolant band, idle vs cruise, watch for held values, ignore the fuel-system column).
- Answer wiring, upload, protocol, and command questions from the docs above.
- If given the source, edit the web app, add features (better logging, more PIDs, etc.), run the dev server, and preview.
- Hardware is remote: the bot cannot see a Nano plugged into the user’s Mac. Live Jeep data still requires the user to open the app in their own browser.

## 9. Key Files to Read First

- `attachments/protocol.md`
- `attachments/parameters.md`
- `attachments/wiring.md`
- `attachments/xj_bridge.ino`
- `src/lib/xj/catalog.ts` (parameter scaling and actuator list)
- `src/lib/xj/session.ts` (polling, logging, commands)
- `src/components/xj/scan-app.tsx` and `gauge-cluster.tsx`
- `src/styles.css` (current palette)

This document plus the tarball is the complete handoff.

# XJ Scan

Diagnostics for 1991–95 Jeep/Chrysler SBEC engine computers (OBD1 SCI), built for a 1992 Cherokee XJ 4.0L.

Live web app: https://xj-scan.flinger.app

The app is a client-only Vite + React + TypeScript + Tailwind single-page app. It talks to the Jeep through the browser Web Serial API and an Arduino Nano. It needs no backend, database, auth, or environment variables.

## Quick start

Node 22 or newer (see `.nvmrc`).

```sh
npm install
npm run dev
```

Then open the URL Vite prints (usually http://localhost:5173). Use **Try the demo** to run without hardware.

```sh
npm test
npm run typecheck
npm run build
npm run preview
```

`npm run build` writes static files to `dist/`.

## Hardware

The Nano is a USB serial bridge. Three wires go from the diagnostic plug to the Nano. The Nano is powered from the laptop USB port, never from the car.

| Plug cavity | What it is | Nano pin |
|---|---|---|
| 2 | Ground | GND |
| 3 | PCM receive | D11 |
| 4 | PCM transmit | D10 |
| 6 | Switched 12 V | **Never connect to data or any Nano pin** |

SCI is 7812.5 baud, inverted 5 V. The PCM echoes each byte. Full pinout, meter checks, and wiring notes are in [`docs/`](docs/).

## Flash the Nano

1. Install the [Arduino IDE](https://www.arduino.cc/en/software) or `arduino-cli`.
2. Open [`firmware/xj_bridge.ino`](firmware/xj_bridge.ino).
3. Select **Arduino Nano**, the matching processor (`ATmega328P` or **Old Bootloader** on many clones), and the USB port.
4. Upload. If the upload says “not in sync”, switch the bootloader setting and try again.
5. Open Serial Monitor at **115200**. Press reset. The board should print `XJBRIDGE 1.2`.

`firmware/xj_sniff.ino` is a wiring debug sketch. Upload `xj_bridge.ino` again before using the app.

## Browser requirements

Web Serial works in desktop **Chrome** or **Edge**, on **HTTPS** or **localhost**. Firefox and Safari cannot open the Nano. Demo mode still runs in those browsers.

## Deploy as a static site

Build once, then host the `dist/` folder on Netlify, Vercel, GitHub Pages, or any static host.

```sh
npm ci
npm run build
```

- **Netlify / Vercel / any static host:** publish directory `dist`. No environment variables.
- **GitHub Pages:** serve the site from the domain root (user/org site or a custom domain). The app uses root-absolute asset paths such as `/diag/...`.

The live site at https://xj-scan.flinger.app is this same client-only app.

## Folders

- `/` — the XJ Scan web app (`package.json`, `src/`, `public/`)
- `firmware/` — Arduino Nano bridge (`xj_bridge.ino`, XJBRIDGE) and sniffer sketches
- `console-monitor/` — planned console display: ESP32-C3 firmware, printable panel STLs (based on Thingiverse thing 7311588, CC BY-SA), DTC table, wiring
- `tools/` — Python scripts: protocol library, scanner, drive report, PID sweep, ROM check
- `docs/` — protocol, parameters, connector pinout, wiring, troubleshooting
- `logs/` — drive logs (CSV) from Dec 12, 15, 22 and 28, 2026
- `analysis/` — fuel trim analysis scripts and notes
- `wip/pcm-reader/` — unfinished read-only PCM program reader (not live, not tested on the Jeep)

Lovable import notes and a project map are in [`PORTING.md`](PORTING.md).

The earlier Flinger/app-builder tree (`web-app/`, with auth, server, migrations, and preview scaffolding) is not used by the live site. That snapshot is kept on the git tag `legacy-flinger-web-app`.

## Key facts

- SCI: 7812.5 baud, inverted 5 V, PCM echoes each byte.
- Diagnostic plug: cavity 2 ground; 3 PCM receive (to Nano D11); 4 PCM transmit (to Nano D10); 6 switched 12 V — never connect to data.
- LTFT = raw − 128 counts, about 0.26% per count. Speed PID reads about double on this Jeep.
- Standard live gauges include idle fuel adaptation (`0x0D`) so Drive Report can compare it with LTFT. Codes can reset learned trim (`23 02`) without erasing fault codes. Tests can hold idle and read one memory byte.
- No Chrysler ROM images are included.

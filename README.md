# XJ Scan

Diagnostics for 1991–95 Jeep/Chrysler SBEC engine computers (OBD1 SCI), built for a 1992 Cherokee XJ 4.0L.

Live web app: https://xj-scan.flinger.app

## Folders
- `web-app/` – the XJ Scan web app (Vite + React + TypeScript), the exact source that is live. Uses Web Serial to talk to the Nano bridge. `npm install`, `npm run dev`.
- `firmware/` – Arduino Nano bridge (`xj_bridge.ino`, XJBRIDGE) and sniffer sketches.
- `console-monitor/` – planned console display: ESP32-C3 firmware, printable panel STLs (based on Thingiverse thing 7311588, CC BY-SA), DTC table, wiring.
- `tools/` – Python scripts: protocol library, scanner, drive report, PID sweep, ROM check.
- `docs/` – protocol, parameters, connector pinout, wiring, troubleshooting.
- `logs/` – drive logs (CSV) from Dec 12, 15, 22 and 28, 2026.
- `analysis/` – fuel trim analysis scripts and notes.
- `wip/pcm-reader/` – unfinished read-only PCM program reader (not live, not tested on the Jeep).

## Key facts
- SCI: 7812.5 baud, inverted 5 V, PCM echoes each byte.
- Diagnostic plug: cavity 2 ground; 3 PCM receive (to Nano D11); 4 PCM transmit (to Nano D10); 6 switched 12 V – never connect to data.
- LTFT = raw − 128 counts, about 0.26% per count. Speed PID reads about double on this Jeep.
- No Chrysler ROM images are included.

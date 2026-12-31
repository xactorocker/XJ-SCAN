#!/usr/bin/env python3
"""Builds xj_dtc_table.h for xj_monitor.ino from the XJ Scan app's fault-code table
(src/lib/xj/dtc.ts), so the OLED shows the same text as the web app.

  python3 make_dtc_header.py [path/to/dtc.ts] [output.h]
"""
import os, re, sys

here = os.path.dirname(os.path.abspath(__file__))
src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(here, "..", "..", "src", "lib", "xj", "dtc.ts")
out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(here, "xj_dtc_table.h")

entries = {}
for m in re.finditer(r'^\s*(\d+):\s*"((?:[^"\\]|\\.)*)"', open(src, encoding="utf-8").read(), re.M):
    code = int(m.group(1))
    if code > 255:
        continue
    entries[code] = m.group(2)

lines = [
    "// Chrysler SBEC fault-code text, indexed by the code byte the computer sends after 0x10.",
    "// Generated from src/lib/xj/dtc.ts by make_dtc_header.py. Do not edit by hand.",
    "// The web app shows the code byte in hex (for example 0x29 = 41 = IGNITION COIL #3 PRIMARY CIRCUIT).",
    "#pragma once",
    "#include <Arduino.h>",
    "",
    "static const char *const XJ_DTC_TEXT[256] = {",
]
for code in range(256):
    text = entries.get(code)
    if text is None:
        lines.append("  nullptr,")
    else:
        lines.append('  "%s",  // 0x%02X (%d)' % (text.replace('"', '\\"'), code, code))
lines += ["};", ""]
open(out, "w", encoding="utf-8").write("\n".join(lines))
print(f"wrote {out}: {len(entries)} codes")

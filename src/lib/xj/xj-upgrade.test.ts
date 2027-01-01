import assert from "node:assert/strict";
import test from "node:test";
import { ByteQueue } from "./byte-queue.ts";
import { analyzeDrive, driveFromRows, parseDriveCsv } from "./drive-analysis.ts";
import { BRIDGE_ESCAPE, explainProbe, Link, parseProbePct, swapNibbles } from "./link.ts";
import { driveToCsv } from "./log-store.ts";
import type { BytePort } from "./port.ts";
import { activePidsForState, connectPort, disconnect, planPollCycle, selectPids, useScan } from "./session.ts";
import { sleep } from "./time.ts";

/**
 * Faithful simulator of XJBRIDGE 1.2 (matches src/assets/xj_bridge.ino):
 * - 200 ms probe delay (configurable for fast tests)
 * - Supports initial greeting, delayed/duplicate greeting, starting in bridge mode,
 *   starting silent in command mode, key ON/OFF toggling, nibble-swapped PCM, and 0x15 ROM reads.
 */
class SimBridgePort implements BytePort {
  private queue = new ByteQueue();
  private line = "";
  private closed = false;
  private escIdx = 0;
  private sciState: "cmd" | "pid" | "stream" | "mem_hi" | "mem_lo" = "cmd";
  private memHi = 0;

  bridging: boolean;
  keyOn: boolean;
  pcmSwap: boolean;
  probeDelayMs: number;
  probeHighPctKeyOff = 100;
  probeHighPctKeyOn = 0;
  rom: Record<number, number> = { 0x8002: 0x56, 0x8003: 0x03, 0x8004: 0x01, 0x8005: 0x17 };
  pidValues: Record<number, number> = {
    0x0a: Math.round(13.8 / 0.0625), // 13.8 V
    0x11: Math.round(800 / 32),      // 800 rpm
    0x02: Math.round(0.75 / 0.0196), // 0.75 V O2
    0x05: 128 + 85,                  // warm coolant
    0x0b: Math.round(5.0 / 0.059756),
    0x07: Math.round(0.75 / 0.0196),
    0x1b: 128 + 30,
    0x41: 0,                         // 0x00 value byte test!
    0x0e: 128 - 4,
    0x0d: 128 + 10,
  };

  constructor(opts: {
    greet?: boolean;
    duplicateGreetingDelayMs?: number;
    startInBridgeMode?: boolean;
    keyOn?: boolean;
    pcmSwap?: boolean;
    probeDelayMs?: number;
  } = {}) {
    this.bridging = opts.startInBridgeMode ?? false;
    this.keyOn = opts.keyOn ?? false;
    this.pcmSwap = opts.pcmSwap ?? false;
    this.probeDelayMs = opts.probeDelayMs ?? 40;
    if (opts.greet !== false && !this.bridging) {
      this.emitText("XJBRIDGE 1.2\r\n");
      if (opts.duplicateGreetingDelayMs) {
        setTimeout(() => {
          if (!this.closed) this.emitText("XJBRIDGE 1.2\r\n");
        }, opts.duplicateGreetingDelayMs);
      }
    }
  }

  async write(data: Uint8Array): Promise<void> {
    for (const byte of data) {
      if (this.closed) return;
      if (!this.bridging) {
        this.onCommandByte(byte);
      } else {
        this.onBridgeByte(byte);
      }
    }
  }

  readByte(timeoutMs: number): Promise<number | null> {
    return this.queue.read(timeoutMs);
  }

  resetInput() {
    this.queue.reset();
  }

  async close() {
    this.closed = true;
    this.queue.cancel();
  }

  private onCommandByte(byte: number) {
    if (byte === 13) return;
    if (byte !== 10) {
      this.line += String.fromCharCode(byte);
      return;
    }
    const cmd = this.line;
    this.line = "";
    if (cmd === "PROBE") {
      const pct = this.keyOn ? this.probeHighPctKeyOn : this.probeHighPctKeyOff;
      setTimeout(() => {
        if (!this.closed) this.emitText(`IDLE HIGH% ${pct}\r\n`);
      }, this.probeDelayMs);
    } else if (cmd === "ID" || cmd === "") {
      this.emitText("XJBRIDGE 1.2\r\n");
    } else if (cmd === "GO I") {
      this.bridging = true;
      this.sciState = "cmd";
      this.escIdx = 0;
      this.emitText("OK INVERTED\r\n");
    } else if (cmd === "GO N") {
      this.bridging = true;
      this.sciState = "cmd";
      this.escIdx = 0;
      this.emitText("OK NORMAL\r\n");
    } else {
      this.emitText("ERR\r\n");
    }
  }

  private lastSciAt = 0;
  private usbSeen = false;

  private onBridgeByte(raw: number) {
    const now = Date.now();
    const quietBefore = !this.usbSeen || now - this.lastSciAt >= 50;
    this.lastSciAt = now;
    this.usbSeen = true;

    if (this.escIdx === 0) {
      if (raw === 0x1b && quietBefore) {
        this.escIdx = 1;
        return;
      }
    } else if (raw === BRIDGE_ESCAPE[this.escIdx]) {
      this.escIdx += 1;
      if (this.escIdx === BRIDGE_ESCAPE.length) {
        this.escIdx = 0;
        this.bridging = false;
        this.sciState = "cmd";
        setTimeout(() => {
          if (!this.closed) this.emitText("XJBRIDGE 1.2\r\n");
        }, 5);
      }
      return;
    } else {
      const held = this.escIdx;
      this.escIdx = 0;
      for (let i = 0; i < held; i++) this.onPcmByte(BRIDGE_ESCAPE[i]);
      this.onPcmByte(raw);
      return;
    }
    this.onPcmByte(raw);
  }

  private onPcmByte(raw: number) {
    if (!this.keyOn) return; // PCM silent when key OFF / bench

    const b = this.pcmSwap ? swapNibbles(raw) : raw;
    const out = (v: number) => this.queue.push((this.pcmSwap ? swapNibbles(v) : v) & 0xff);

    if (this.sciState === "mem_hi") {
      this.memHi = b;
      out(b);
      this.sciState = "mem_lo";
      return;
    }
    if (this.sciState === "mem_lo") {
      const addr = ((this.memHi << 8) | b) & 0xffff;
      out(b);
      out(this.rom[addr] ?? 0x00);
      this.sciState = "cmd";
      return;
    }
    if (this.sciState === "pid") {
      const val = this.pidValues[b] ?? 0;
      out(b);
      out(val);
      out(val);
      this.sciState = "stream";
      return;
    }
    if (this.sciState === "stream" && b === 0x00) {
      out(0x00);
      this.sciState = "cmd";
      return;
    }
    out(b);
    if (b === 0x14) this.sciState = "pid";
    else if (b === 0x15) this.sciState = "mem_hi";
    else if (b === 0x10) {
      // No stored codes: 10 FE 0E
      out(0xfe);
      out((0x10 + 0xfe) & 0xff);
      this.sciState = "cmd";
    } else {
      this.sciState = "cmd";
    }
  }

  private emitText(text: string) {
    this.queue.pushBytes(new TextEncoder().encode(text));
  }
}

test("parseProbePct and explainProbe reject XJBRIDGE 1.2 and parse IDLE HIGH% accurately", () => {
  assert.equal(parseProbePct("XJBRIDGE 1.2"), null);
  assert.equal(explainProbe("XJBRIDGE 1.2", true), "could not read");
  assert.equal(parseProbePct("IDLE HIGH% 100"), 100);
  assert.match(explainProbe("IDLE HIGH% 100", true), /idles HIGH/);
  assert.equal(parseProbePct("IDLE HIGH% 0"), 0);
  assert.match(explainProbe("IDLE HIGH% 0", true), /idles LOW/);
});

test("Link.open succeeds on bench (key OFF) with delayed/duplicate greetings", async () => {
  const info: string[] = [];
  const port = new SimBridgePort({ greet: true, duplicateGreetingDelayMs: 25, keyOn: false, probeDelayMs: 60 });
  const link = await Link.open(port, { inverted: true, onInfo: (t) => info.push(t) });
  assert.equal(link.bridgeVersion, "XJBRIDGE 1.2");
  assert.equal(link.probeHighPct, 100);
  assert.ok(info.some((l) => l.includes("IDLE HIGH% 100") && l.includes("line idles HIGH")));
  await link.close();
});

test("Link.open reconnects cleanly when Nano is already in bridge mode (repeated 3x)", async () => {
  for (let i = 0; i < 3; i++) {
    const info: string[] = [];
    const port = new SimBridgePort({ startInBridgeMode: true, keyOn: false, probeDelayMs: 50 });
    const link = await Link.open(port, { inverted: true, onInfo: (t) => info.push(t) });
    assert.equal(link.bridgeVersion, "XJBRIDGE 1.2");
    assert.equal(link.probeHighPct, 100);
    assert.ok(info.some((l) => l.includes("IDLE HIGH% 100")));
    assert.ok(info.some((l) => l.includes("Bridge running: OK INVERTED")));
    await link.close();
  }
});

test("Link.open handles Nano already in command mode (missed greeting, ERR to escape)", async () => {
  const info: string[] = [];
  const port = new SimBridgePort({ greet: false, startInBridgeMode: false, keyOn: false, probeDelayMs: 50 });
  const link = await Link.open(port, { inverted: true, onInfo: (t) => info.push(t) });
  assert.equal(link.bridgeVersion, "XJBRIDGE 1.2");
  assert.equal(link.probeHighPct, 100);
  assert.ok(info.some((l) => l.includes("IDLE HIGH% 100")));
  await link.close();
});

test("Link.readRaw handles 0x00 values and consecutive reads without shifting, plus readPartNumber", async () => {
  const port = new SimBridgePort({ keyOn: true, probeDelayMs: 10 });
  const link = await Link.open(port, { inverted: true, onInfo: () => {} });
  const pn = await link.readPartNumber();
  assert.equal(pn, "56030117");
  // Read speed (0x00 value!) followed immediately by RPM and battery
  for (let i = 0; i < 5; i++) {
    assert.equal(await link.readParam(0x41), 0);
    assert.equal(await link.readParam(0x11), 800);
    assert.equal(await link.readParam(0x0a), 13.81);
  }
  await link.close();
});

test("Session handles bench key-OFF -> key-ON -> key-OFF -> key-ON without disconnecting or corrupting byte order", async () => {
  const port = new SimBridgePort({ startInBridgeMode: true, keyOn: false, pcmSwap: true, probeDelayMs: 20 });
  await connectPort(port, "serial", "Bench Nano");
  assert.equal(useScan.getState().status, "ready");
  assert.equal(useScan.getState().pcmTalking, false);
  assert.equal(useScan.getState().pcmState, "waiting");
  assert.equal(useScan.getState().bridgeVersion, "XJBRIDGE 1.2");
  assert.equal(Object.keys(useScan.getState().values).length, 0);
  assert.equal(useScan.getState().readMisses, 0);

  // Turn key ON (with nibble-swapped PCM!)
  port.keyOn = true;
  for (let i = 0; i < 40 && !useScan.getState().pcmTalking; i++) await sleep(100);
  assert.equal(useScan.getState().pcmTalking, true);
  assert.equal(useScan.getState().pcmState, "online");
  assert.equal(useScan.getState().pcmPartNumber, "56030117");
  // Wait for at least 1 logged row
  for (let i = 0; i < 30 && useScan.getState().rows.length === 0; i++) await sleep(50);
  assert.ok(useScan.getState().rows.length >= 1);
  const cols = useScan.getState().logColumns;
  assert.ok(cols.includes("Gear"));
  assert.ok(cols.includes("Est MPG (mpg)"));

  // Turn key OFF during session
  port.keyOn = false;
  for (let i = 0; i < 80 && useScan.getState().pcmTalking; i++) await sleep(100);
  assert.equal(useScan.getState().status, "ready"); // still connected!
  assert.equal(useScan.getState().pcmTalking, false);
  assert.equal(useScan.getState().pcmState, "waiting");
  assert.equal(Object.keys(useScan.getState().values).length, 0); // no stale readings

  // Turn key ON again
  port.keyOn = true;
  for (let i = 0; i < 40 && !useScan.getState().pcmTalking; i++) await sleep(100);
  assert.equal(useScan.getState().pcmTalking, true);
  assert.equal(useScan.getState().pcmState, "online");

  await disconnect();
  assert.equal(useScan.getState().status, "idle");
});

test("Speed upgrades: O2-only polls 1 PID per cycle and fast/slow planning rotates slow PIDs", () => {
  selectPids([0x02]);
  const pids = activePidsForState({
    selected: [0x02],
    gauges: [0x05, 0x0a, 0x02, 0x0e, null, null],
    driveView: false,
    gaugesView: false,
  });
  assert.deepEqual(pids, [0x02]);
  const plan0 = planPollCycle(pids, useScan.getState().fastPids, 0);
  assert.deepEqual(plan0.asked, [0x02]);

  // Mixed fast + slow
  const mixed = [0x11, 0x05, 0x1b, 0x02];
  const fast = [0x11, 0x02];
  const c0 = planPollCycle(mixed, fast, 0);
  assert.deepEqual(c0.asked, [0x11, 0x02, 0x05]);
  const c1 = planPollCycle(mixed, fast, c0.nextCursor);
  assert.deepEqual(c1.asked, [0x11, 0x02, 0x1b]);
});

test("Drive Report compares 0x0D idle adaptation vs 0x0E LTFT and preserves ECU Part # in CSV", () => {
  const columns = ["Engine speed (rpm)", "Coolant temp (°F)", "Long-term fuel trim (counts)", "Idle fuel adaptation (counts)", "Gear", "Est MPG (mpg)"];
  const rows = [
    { t: "2026-12-27T17:00:00.000Z", elapsed: 0, cells: ["768 rpm", "190 °F", "+2", "+18", "N", ""] },
    { t: "2026-12-27T17:00:01.000Z", elapsed: 1, cells: ["768 rpm", "190 °F", "+2", "+19", "N", ""] },
    { t: "2026-12-27T17:00:02.000Z", elapsed: 2, cells: ["2100 rpm", "192 °F", "+1", "+18", "3", "18.5"] },
  ];
  const csv = driveToCsv({ columns, rows, ecuPartNumber: "56030117" });
  assert.ok(csv.includes('"ECU Part #"'));
  assert.ok(csv.includes('"56030117"'));
  assert.ok(csv.includes('"Gear"'));
  assert.ok(csv.includes('"Est MPG (mpg)"'));

  const parsed = parseDriveCsv(csv, "Test CSV");
  assert.equal(parsed.ecuPartNumber, "56030117");
  const report = analyzeDrive(parsed);
  assert.equal(report.ecuPartNumber, "56030117");
  assert.equal(report.fuel.idleAdapt.median, 18);
  assert.equal(report.fuel.ltft.median, 2);
  assert.ok(report.fuel.idleVsLtftDelta !== null && report.fuel.idleVsLtftDelta >= 16);
  assert.match(report.fuel.idleVsLtftNote ?? "", /vacuum leak/i);

  // Also test driveFromRows directly
  const fromRows = driveFromRows(rows, columns, "Session", "56030117");
  assert.equal(fromRows.ecuPartNumber, "56030117");
});

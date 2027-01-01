import { ByteQueue } from "./byte-queue";
import type { BytePort } from "./port";
import { sleep } from "./time";

/**
 * A pretend Nano plugged into a 1994 4.0 with a manual (AX-15) swap.
 * Same conversation shape as the real bridge, so the screen can be learned with no Jeep.
 *
 * The demo drives a loop: idle, gentle 1→2→3→4→5 shifts (light throttle, so the economy
 * upshift light comes on), a 5th-gear cruise, a coast-down, then a hard pull in 3rd past
 * the high-RPM shift point, and back to a stop.
 */

type Frame = { t: number; rpm: number; mph: number; map: number; tps: number };

// AX-15 ratios with a 3.07 axle and 29" tires (the defaults): rpm per mph.
const RPM_PER_MPH = [3.83, 2.33, 1.44, 1.0, 0.79].map((ratio) => (336 * ratio * 3.07) / 29);

function gearFrame(t: number, gear: number, mph: number, map: number, tps: number, slip = 1): Frame {
  return { t, rpm: Math.max(760, mph * RPM_PER_MPH[gear - 1] * slip), mph, map, tps };
}

const FRAMES: Frame[] = [
  { t: 0, rpm: 760, mph: 0, map: 4.8, tps: 0.72 },
  { t: 3, rpm: 780, mph: 0, map: 4.8, tps: 0.72 },
  // 1st, gentle
  { t: 4, rpm: 1300, mph: 2.5, map: 7.5, tps: 1.3 },
  gearFrame(7, 1, 8, 7.2, 1.3),
  gearFrame(10, 1, 13, 7.4, 1.4),
  gearFrame(12, 1, 15.5, 7.6, 1.45),
  // 1→2
  { t: 12.8, rpm: 1700, mph: 15.8, map: 5.5, tps: 0.8 },
  gearFrame(13.6, 2, 16.5, 7.0, 1.35),
  gearFrame(16, 2, 20, 7.0, 1.35),
  gearFrame(19, 2, 25.5, 7.2, 1.4),
  // 2→3
  { t: 19.8, rpm: 1750, mph: 25.8, map: 5.5, tps: 0.8 },
  gearFrame(20.6, 3, 26.5, 6.8, 1.3),
  gearFrame(23, 3, 32, 6.9, 1.35),
  gearFrame(26, 3, 41, 7.0, 1.4),
  // 3→4
  { t: 26.8, rpm: 1800, mph: 41.3, map: 5.6, tps: 0.8 },
  gearFrame(27.6, 4, 42, 6.8, 1.35),
  gearFrame(30, 4, 48, 6.9, 1.4),
  gearFrame(33, 4, 56.5, 7.0, 1.45),
  // 4→5
  { t: 33.8, rpm: 1950, mph: 56.8, map: 5.6, tps: 0.8 },
  gearFrame(34.6, 5, 57.5, 6.6, 1.35),
  gearFrame(38, 5, 60, 6.5, 1.35),
  gearFrame(41, 5, 60, 6.4, 1.3),
  // coast down in 5th (closed throttle)
  gearFrame(44, 5, 54, 3.0, 0.72),
  gearFrame(47, 5, 47, 2.9, 0.72),
  // downshift to 3rd, then a hard pull
  { t: 48, rpm: 2600, mph: 45, map: 5.0, tps: 0.9 },
  gearFrame(49, 3, 44, 9.5, 2.6),
  gearFrame(51, 3, 52, 12.6, 4.3),
  gearFrame(53, 3, 62, 13.0, 4.5),
  gearFrame(55, 3, 71, 13.2, 4.5),
  gearFrame(56.5, 3, 77, 13.3, 4.5),
  gearFrame(58, 3, 80, 13.3, 4.5),
  // lift and slow to a stop
  { t: 60, rpm: 3200, mph: 74, map: 3.0, tps: 0.72 },
  gearFrame(63, 4, 52, 3.0, 0.72),
  gearFrame(66, 4, 36, 3.2, 0.72),
  { t: 68, rpm: 1500, mph: 24, map: 3.4, tps: 0.72 },
  { t: 70, rpm: 1000, mph: 10, map: 4.0, tps: 0.72 },
  { t: 72, rpm: 770, mph: 0, map: 4.8, tps: 0.72 },
  { t: 75, rpm: 760, mph: 0, map: 4.8, tps: 0.72 },
];

const LOOP_SECONDS = FRAMES[FRAMES.length - 1].t;

export function demoFrame(seconds: number): Frame {
  const t = ((seconds % LOOP_SECONDS) + LOOP_SECONDS) % LOOP_SECONDS;
  let i = 0;
  while (i < FRAMES.length - 2 && FRAMES[i + 1].t <= t) i += 1;
  const a = FRAMES[i];
  const b = FRAMES[i + 1];
  const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  const mix = (x: number, y: number) => x + (y - x) * f;
  return { t, rpm: mix(a.rpm, b.rpm), mph: mix(a.mph, b.mph), map: mix(a.map, b.map), tps: mix(a.tps, b.tps) };
}

export class DemoPort implements BytePort {
  private queue = new ByteQueue();
  private bridging = false;
  private state: "cmd" | "pid" | "stream" | "mem_hi" | "mem_lo" | "trim" | "idle" = "cmd";
  private memHi = 0;
  private ltftRaw = 120;
  private idleAdaptRaw = 122;
  private idleHoldRpm: number | null = null;
  private idleHoldAt = 0;
  private escIdx = 0;
  private lastSciAt = 0;
  private usbSeen = false;
  private line = "";
  private codes = [0x1c, 0x29];
  private readonly t0 = Date.now();
  private closed = false;

  constructor() {
    this.queue.pushBytes(new TextEncoder().encode("XJBRIDGE 1.2 (DEMO)\r\n"));
  }

  async write(data: Uint8Array): Promise<void> {
    for (const raw of data) {
      if (this.closed) return;
      if (!this.bridging) {
        this.commandByte(raw);
        continue;
      }
      await sleep(2);
      this.onSci(raw);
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

  private commandByte(byte: number) {
    if (byte !== 10) {
      if (byte !== 13) this.line += String.fromCharCode(byte);
      return;
    }
    const command = this.line.trim();
    this.line = "";
    if (command === "PROBE") this.emitText("IDLE HIGH% 0\r\n");
    else if (command === "ID" || command === "") this.emitText("XJBRIDGE 1.2 (DEMO)\r\n");
    else if (command === "GO I") {
      this.emitText("OK INVERTED\r\n");
      this.bridging = true;
    } else if (command === "GO N") {
      this.emitText("OK NORMAL\r\n");
      this.bridging = true;
    } else this.emitText("ERR\r\n");
  }

  private onSci(byte: number) {
    // Match the Nano bridge: ESC starts XJEXIT only after 50 ms of quiet. A live PID
    // byte of 0x1B (intake air temp) must pass through to the PCM.
    const ESC = [0x1b, 0x58, 0x4a, 0x45, 0x58, 0x49, 0x54, 0x0a];
    const now = Date.now();
    const quietBefore = !this.usbSeen || now - this.lastSciAt >= 50;
    this.lastSciAt = now;
    this.usbSeen = true;

    if (this.escIdx === 0) {
      if (byte === 0x1b && quietBefore) {
        this.escIdx = 1;
        return;
      }
      this.onPcm(byte);
      return;
    }

    if (byte === ESC[this.escIdx]) {
      this.escIdx += 1;
      if (this.escIdx === ESC.length) {
        this.escIdx = 0;
        this.bridging = false;
        this.state = "cmd";
        this.emitText("XJBRIDGE 1.2 (DEMO)\r\n");
      }
      return;
    }

    const held = this.escIdx;
    this.escIdx = 0;
    for (let i = 0; i < held; i++) this.onPcm(ESC[i]);
    this.onPcm(byte);
  }

  private onPcm(byte: number) {
    if (this.state === "mem_hi") {
      this.memHi = byte;
      this.emit(byte);
      this.state = "mem_lo";
      return;
    }
    if (this.state === "mem_lo") {
      const addr = ((this.memHi << 8) | byte) & 0xffff;
      const rom: Record<number, number> = { 0x8002: 0x56, 0x8003: 0x03, 0x8004: 0x01, 0x8005: 0x17 };
      this.emit(byte, rom[addr] ?? 0x00);
      this.state = "cmd";
      return;
    }
    if (this.state === "trim") {
      this.emit(byte);
      if (byte === 0x02) {
        this.ltftRaw = 128;
        this.idleAdaptRaw = 128;
        this.emit(0xf0);
      }
      this.state = "cmd";
      return;
    }
    if (this.state === "idle") {
      this.emit(byte);
      this.idleHoldRpm = byte * 8;
      this.idleHoldAt = Date.now();
      this.state = "cmd";
      return;
    }
    if (this.state === "pid") {
      const value = this.rawValue(byte);
      this.emit(byte, value, value, value);
      this.state = "stream";
      return;
    }
    if (this.state === "stream" && byte === 0x00) {
      this.emit(0x00);
      this.state = "cmd";
      return;
    }
    this.emit(byte);
    if (byte === 0x14) this.state = "pid";
    else if (byte === 0x15) this.state = "mem_hi";
    else if (byte === 0x23) this.state = "trim";
    else if (byte === 0x19) this.state = "idle";
    else if (byte === 0x10) {
      const body = [0x10, ...this.codes, 0xfd];
      const sum = body.reduce((total, item) => (total + item) & 0xff, 0);
      this.emit(...body.slice(1), sum);
      this.state = "cmd";
    } else if (byte === 0x17) {
      this.codes = [];
      this.ltftRaw = 128;
      this.idleAdaptRaw = 128;
      this.emit(0xe0);
      this.state = "cmd";
    } else this.state = "cmd";
  }

  private rawValue(pid: number): number {
    const t = (Date.now() - this.t0) / 1000;
    const frame = demoFrame(t);
    const moving = frame.mph >= 1;
    const jitter = moving ? 0 : 30 * Math.random();
    const holding = this.idleHoldRpm !== null && Date.now() - this.idleHoldAt < 1500;
    if (!holding) this.idleHoldRpm = null;
    const rpm = holding && this.idleHoldRpm !== null ? this.idleHoldRpm : frame.rpm + jitter + (moving ? (Math.random() - 0.5) * 30 : 0);
    const rpmRaw = rpm / 32;
    const warm = Math.min(1, t / 120);
    const load = Math.min(1, Math.max(0, (frame.map - 4) / 9));
    const table: Record<number, number> = {
      0x11: rpmRaw,
      0x10: rpmRaw,
      0x05: 128 + (25 + 63 * warm),
      0x1b: 128 + 32,
      0x07: (frame.tps + (Math.random() - 0.5) * 0.02) / 0.0196,
      0x08: 0.76 / 0.0196,
      0x0b: (frame.map + (Math.random() - 0.5) * 0.15) / 0.059756,
      0x0f: 14.5 / 0.059756,
      0x45: (14.5 - frame.map) / 0.059756,
      0x02: (Math.floor(t * 1.5) % 2 ? 0.1 : 0.8) / 0.0196,
      0x0a: (14.1 - (moving ? 0 : 0)) / 0.0625,
      0x24: 14.2 / 0.0625,
      0x15: (10 + 22 * load) / 0.5,
      0x47: (10 + 22 * load) / 0.5,
      0x0c: moving ? 10 : 32,
      // Speed 0x41 reads about double on this XJ, and the app's ÷ 2 fix is on by default.
      0x41: frame.mph * 2,
      0x3b: warm > 0.4 ? 0x02 : 0x01,
      0x0e: this.ltftRaw,
      0x0d: this.idleAdaptRaw,
      0x2d: 128 + (85 - 32) / 1.8,
      0x06: 1.8 / 0.0196,
      0x1c: 2.9 / 0.0196,
      0x40: 1.4 / 0.0196,
      0x42: Math.floor(t * 1.5) % 2 === 0 ? 0xb1 : 0xa0,
      0x12: 0x10,
    };
    return Math.trunc(table[pid] ?? 0) & 0xff;
  }

  private emit(...values: number[]) {
    for (const value of values) this.queue.push(value & 0xff);
  }

  private emitText(text: string) {
    this.queue.pushBytes(new TextEncoder().encode(text));
  }
}

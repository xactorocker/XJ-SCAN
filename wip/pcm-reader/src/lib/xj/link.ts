import { batteryFromRaw, paramByPid } from "./catalog";
import type { BytePort } from "./port";
import { sleep as sleepMs } from "./time";

export class LinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LinkError";
  }
}

export function hexByte(value: number): string {
  return (value & 0xff).toString(16).toUpperCase().padStart(2, "0");
}

export function hexs(data: number[]): string {
  return data.map(hexByte).join(" ");
}

export function swapNibbles(value: number): number {
  return ((value << 4) & 0xf0) | ((value >> 4) & 0x0f);
}

/** Parse percentage from an "IDLE HIGH% <n>" probe line, or null if not a probe reply. */
export function parseProbePct(probe: string): number | null {
  const match = /^IDLE\s+HIGH%\s+(\d+(?:\.\d+)?)\b/i.exec(probe.trim());
  if (!match) return null;
  const pct = Number(match[1]);
  return Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : null;
}

export function explainProbe(probe: string, inverted: boolean): string {
  const pct = parseProbePct(probe);
  if (pct === null) return "could not read";
  if (inverted) {
    if (pct < 10) return "line idles LOW: looks right for OBD1 with the key ON";
    if (pct > 90) return "line idles HIGH: key OFF, SCI wires swapped, or not connected";
    return "line is busy or noisy: check the ground wire";
  }
  if (pct > 90) return "line idles HIGH: looks right for normal logic";
  return "line does not idle HIGH: this computer probably needs inverted (OBD1) mode";
}

export type OpenOptions = {
  inverted: boolean;
  onInfo: (text: string) => void;
  onRaw?: (text: string) => void;
  /** Pulse DTR to reset the Nano. Returns false if the USB chip refused the signal. */
  pulseDtr?: () => Promise<boolean | void>;
};

/** Guard-timed escape that takes XJBRIDGE 1.1+ out of bridge mode: 50 ms quiet, then ESC "XJEXIT\n". */
export const BRIDGE_ESCAPE = Uint8Array.of(0x1b, 0x58, 0x4a, 0x45, 0x58, 0x49, 0x54, 0x0a);

export function describeBytes(bytes: number[]): string {
  if (!bytes.length) return "0 bytes received";
  const shown = bytes.slice(-32);
  const hex = shown.map(hexByte).join(" ");
  const ascii = shown.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("");
  const more = bytes.length > shown.length ? ` (last ${shown.length} of ${bytes.length})` : "";
  return `${bytes.length} byte${bytes.length === 1 ? "" : "s"} received${more}: ${hex}  "${ascii}"`;
}

export class Link {
  nibbleSwap = false;
  /** Greeting/identify line the bridge answered with, e.g. "XJBRIDGE 1.2" ("" if unknown). */
  bridgeVersion = "";
  /** Idle-high percentage reported by PROBE during open, or null if unreadable. */
  probeHighPct: number | null = null;

  constructor(
    private port: BytePort,
    private onInfo: (text: string) => void,
    private onRaw?: (text: string) => void,
  ) {}

  static async open(port: BytePort, options: OpenOptions): Promise<Link> {
    const link = new Link(port, options.onInfo, options.onRaw);
    const seen: number[] = [];
    try {
      // 1. A Nano that just reset (port open usually toggles DTR) greets by itself.
      let banner = await link.waitForMarker(["XJBRIDGE"], 1500, seen);
      let alive = banner !== null;

      // 2. No greeting: the Nano may still be in bridge mode from the last session, or it
      //    greeted before the browser started listening. Ask it directly, one command at a time.
      if (!alive) {
        options.onInfo("No greeting yet. Asking the bridge to identify.");
        const reply = await link.askBridge(seen);
        if (reply?.includes("XJBRIDGE")) banner = reply;
        alive = reply !== null;
        if (alive && !banner) options.onInfo(`Bridge answered in command mode: ${reply}`);
      }

      // 3. Still nothing: reset the Nano over DTR and try again.
      if (!alive && options.pulseDtr) {
        options.onInfo("No answer. Resetting the Nano.");
        const pulsed = await options.pulseDtr();
        if (pulsed === false) options.onInfo("The USB chip did not accept the reset signal.");
        banner = await link.waitForMarker(["XJBRIDGE"], 2500, seen);
        alive = banner !== null;
        if (!alive) {
          const reply = await link.askBridge(seen);
          if (reply?.includes("XJBRIDGE")) banner = reply;
          alive = reply !== null;
          if (alive && !banner) options.onInfo(`Bridge answered in command mode: ${reply}`);
        }
      }

      if (!alive) {
        const failure = port.failure?.();
        throw new LinkError(
          `No bridge answered (${describeBytes(seen)}). ${
            failure
              ? failure
              : seen.length
                ? "Something is sending data, but it is not the XJ Bridge sketch."
                : "The Nano sent nothing. Upload the XJ Bridge sketch, close Arduino's Serial Monitor, and use a data USB cable."
          }`,
        );
      }

      options.onInfo(`Bridge found: ${banner ?? "XJBRIDGE (identified by reply)"}`);
      const versionMatch = banner ? /XJBRIDGE(?:\s+\d+(?:\.\d+)*)?/.exec(banner) : null;
      link.bridgeVersion = versionMatch ? versionMatch[0].replace(/\s+/g, " ") : "XJBRIDGE";

      // Drain any delayed/duplicate greetings or escape replies before starting PROBE.
      await link.drainQuiet(80, 350);
      port.resetInput();

      await link.writeText("PROBE\n");
      const probe = await link.readExpectedLine((line) => parseProbePct(line) !== null, 1200);
      link.probeHighPct = parseProbePct(probe);
      options.onInfo(`PCM transmit line idle check: ${probe || "(no reply)"}  ->  ${explainProbe(probe, options.inverted)}`);

      await link.writeText(options.inverted ? "GO I\n" : "GO N\n");
      const ok = await link.readExpectedLine((line) => line.startsWith("OK"), 1000);
      if (!ok.startsWith("OK")) throw new LinkError(`Bridge did not start (got ${JSON.stringify(ok)})`);
      options.onInfo(`Bridge running: ${ok}`);
      port.resetInput();
      return link;
    } catch (error) {
      await port.close();
      throw error;
    }
  }

  /**
   * Get a bridge that is already running back into command mode and make it identify itself.
   * Sends one command at a time so no queued reply (like a 200 ms PROBE) can collide with later commands.
   * Compatible with XJBRIDGE 1.2, 1.1, and 1.0.
   */
  private async askBridge(seen: number[]): Promise<string | null> {
    // 1. Send guard-timed escape in case the Nano is still in bridge mode.
    await sleepMs(60);
    await this.port.write(BRIDGE_ESCAPE);
    // In bridge mode (1.1+), leaveBridge() prints "XJBRIDGE 1.x".
    // In command mode, unknown command prints "ERR".
    const escReply = await this.waitForMarker(["XJBRIDGE", "ERR"], 350, seen);
    if (escReply?.includes("XJBRIDGE")) {
      await this.drainQuiet(60, 200);
      return escReply;
    }

    // 2. Ask for ID alone (supported by 1.1+ in command mode).
    await this.drainQuiet(40, 150);
    await this.writeText("ID\n");
    const idReply = await this.waitForMarker(["XJBRIDGE", "ERR"], 500, seen);
    if (idReply?.includes("XJBRIDGE")) {
      await this.drainQuiet(60, 200);
      return idReply;
    }

    // 3. Fallback for XJBRIDGE 1.0 (which does not know ID, only PROBE).
    await this.drainQuiet(40, 150);
    await this.writeText("PROBE\n");
    const probeReply = await this.waitForMarker(["IDLE HIGH%", "XJBRIDGE"], 800, seen);
    await this.drainQuiet(60, 200);
    return probeReply ?? idReply ?? escReply;
  }

  /** Drain bytes until the port is quiet for quietMs (bounded by maxMs). */
  private async drainQuiet(quietMs: number, maxMs: number): Promise<void> {
    const stop = Date.now() + maxMs;
    while (Date.now() < stop) {
      const wait = Math.min(quietMs, Math.max(1, stop - Date.now()));
      const byte = await this.port.readByte(wait);
      if (byte === null) return;
    }
  }

  /** Best effort: tell the PCM to stop repeating a streamed value. */
  async stopPcm() {
    try {
      await this.port.write(Uint8Array.of(this.nibbleSwap ? swapNibbles(0x00) : 0x00));
    } catch {
      // port already gone
    }
  }

  async close() {
    await this.stopPcm();
    // Put XJBRIDGE 1.1+ back in command mode: 60 ms of quiet (>= 50 ms guard), then ESC "XJEXIT\n".
    // Best effort: if USB is already gone this just fails quietly.
    await sleepMs(60);
    try {
      await this.port.write(BRIDGE_ESCAPE);
      await sleepMs(40);
    } catch {
      // port already gone
    }
    await this.port.close();
  }

  async readParam(pid: number): Promise<number | string> {
    return paramByPid(pid).decode(await this.readRaw(pid));
  }

  async readRaw(pid: number): Promise<number> {
    this.port.resetInput();
    await this.sendWithEcho(0x14);
    await this.sendWithEcho(pid);
    const value = await this.getByte(250);
    await this.putByte(0x00);
    // The computer repeats the value until 00, then echoes 00 (~1.3 ms per SCI byte).
    // Stop draining as soon as we see the 00 echo (when value itself isn't 00) or after a short quiet gap.
    await this.drainAfterStop(value);
    if (value === null) throw new LinkError(`No value for parameter ${hexByte(pid)}`);
    return value;
  }

  private async drainAfterStop(value: number | null): Promise<void> {
    const deadline = Date.now() + 18;
    let first = true;
    while (Date.now() < deadline) {
      const wait = Math.min(first ? 6 : 3, Math.max(1, deadline - Date.now()));
      const byte = await this.getByte(wait);
      first = false;
      if (byte === null) return;
      if (value !== null && value !== 0x00 && byte === 0x00) {
        // Saw the 0x00 stop echo; wait one brief quiet tick in case a trailing byte was in flight.
        await this.getByte(2);
        return;
      }
    }
  }

  /** Times a memory read had to be retried (echo mismatch, missing echo, or missing value). */
  memoryRetries = 0;

  /**
   * Wait until the SCI line has been quiet for quietMs (bounded by maxMs), then drop anything left.
   * Used before a memory read and after any failed one, so a late byte can never be taken as the
   * next echo or value and shift every following byte.
   */
  async resyncSci(quietMs = 25, maxMs = 400): Promise<void> {
    await this.drainQuiet(quietMs, maxMs);
    this.port.resetInput();
  }

  /** Wait for the echo of one byte we sent. Unlike sendWithEcho, any other byte is an error, not skipped. */
  private async expectEcho(byte: number, timeoutMs: number): Promise<void> {
    const got = await this.getByte(timeoutMs);
    if (got === byte) return;
    if (got === null) {
      const problem = this.port.failure?.();
      if (problem) throw new LinkError(problem);
      throw new LinkError(`No echo for byte ${hexByte(byte)}`);
    }
    throw new LinkError(`Echo mismatch: sent ${hexByte(byte)}, got ${hexByte(got)}`);
  }

  /**
   * Read one byte of read-only PCM memory via SCI command 15 <hi> <lo>.
   * The computer echoes 15, hi and lo, then sends the value once. Each echo must be exactly the
   * next byte received; a stray byte fails the attempt instead of being skipped. Failed attempts
   * resync (wait for quiet) and retry. A real 0x00 value is returned as 0x00.
   */
  async readMemoryByte(address: number, tries = 4): Promise<number> {
    const hi = (address >> 8) & 0xff;
    const lo = address & 0xff;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < tries; attempt++) {
      if (attempt > 0) {
        this.memoryRetries += 1;
        await this.resyncSci();
      } else {
        this.port.resetInput();
      }
      try {
        await this.putByte(0x15);
        await this.expectEcho(0x15, 250);
        await this.putByte(hi);
        await this.expectEcho(hi, 250);
        await this.putByte(lo);
        await this.expectEcho(lo, 250);
        const value = await this.getByte(250);
        if (value === null) {
          const problem = this.port.failure?.();
          if (problem) throw new LinkError(problem);
          throw new LinkError(`No memory byte at $${hexByte(hi)}${hexByte(lo)}`);
        }
        return value;
      } catch (error) {
        if (this.port.failure?.()) throw error;
        lastError = error;
      }
    }
    // Leave the line clean for whatever comes next.
    await this.resyncSci();
    throw lastError instanceof Error ? lastError : new LinkError(`Memory read failed at $${hexByte(hi)}${hexByte(lo)}`);
  }

  /**
   * Read the SBEC part number from read-only memory $8002-$8005 (per protocol.md, e.g. 56 02 73 84 -> "56027384").
   * Reads it twice and only accepts it when both passes agree, so one shifted or garbled pass is not shown.
   * Returns null if the PCM does not answer or the bytes look invalid.
   */
  async readPartNumber(): Promise<string | null> {
    try {
      const readOnce = async () => {
        const bytes: number[] = [];
        for (const addr of [0x8002, 0x8003, 0x8004, 0x8005]) {
          await this.resyncSci(15, 200);
          bytes.push(await this.readMemoryByte(addr));
        }
        return bytes.map(hexByte).join("");
      };
      let agreed: string | null = null;
      let previous = await readOnce();
      for (let pass = 0; pass < 2 && agreed === null; pass++) {
        const next = await readOnce();
        if (next === previous) agreed = next;
        previous = next;
      }
      if (agreed === null) return null;
      if (agreed === "00000000" || agreed === "FFFFFFFF") return null;
      return agreed;
    } catch {
      return null;
    }
  }

  async detectByteOrder(): Promise<{ swap: boolean; volts: number } | null> {
    for (const swap of [false, true]) {
      this.nibbleSwap = swap;
      try {
        const volts = batteryFromRaw(await this.readRaw(0x0a));
        if (volts >= 9 && volts <= 16.5) return { swap, volts };
      } catch (error) {
        if (!(error instanceof LinkError)) throw error;
      }
    }
    this.nibbleSwap = false;
    return null;
  }

  async readCodes(): Promise<{ codes: number[]; ok: boolean; raw: number[] }> {
    this.port.resetInput();
    await this.putByte(0x10);
    const data = await this.collect(250, 80);
    if (!data.length || data[0] !== 0x10) {
      throw new LinkError(`Unexpected fault code response: ${data.length ? hexs(data) : "nothing"}`);
    }
    if (data.length < 2) return { codes: [], ok: false, raw: data };
    const sum = data.slice(0, -1).reduce((total, byte) => (total + byte) & 0xff, 0);
    const codes = data.slice(1, -1).filter((code) => code !== 0xfd && code !== 0xfe);
    return { codes, ok: sum === data[data.length - 1], raw: data };
  }

  async eraseCodes(): Promise<number[]> {
    this.port.resetInput();
    await this.putByte(0x17);
    return this.collect(250, 80);
  }

  async rawSend(data: number[]): Promise<number[]> {
    this.port.resetInput();
    const received: number[] = [];
    for (const byte of data) {
      await this.putByte(byte);
      received.push(...(await this.collect(250, 30)));
    }
    return received;
  }

  async collect(firstMs: number, quietMs: number, maxMs = 1000): Promise<number[]> {
    const out: number[] = [];
    const stop = Date.now() + maxMs;
    let byte = await this.getByte(firstMs);
    while (byte !== null) {
      out.push(byte);
      if (Date.now() >= stop) break;
      byte = await this.getByte(quietMs);
    }
    return out;
  }

  private async sendWithEcho(byte: number) {
    await this.putByte(byte);
    const deadline = Date.now() + 250;
    const other: number[] = [];
    while (true) {
      const got = await this.getByte(Math.max(0, deadline - Date.now()));
      if (got === byte) return;
      if (got === null) {
        if (other.length) throw new LinkError(`Echo mismatch: sent ${hexByte(byte)}, got ${hexs(other)}`);
        throw new LinkError(`No echo for byte ${hexByte(byte)}`);
      }
      other.push(got);
      if (other.length > 16) throw new LinkError(`Echo mismatch: sent ${hexByte(byte)}, got ${hexs(other)}`);
    }
  }

  private async putByte(byte: number) {
    const raw = this.nibbleSwap ? swapNibbles(byte) : byte & 0xff;
    await this.port.write(Uint8Array.of(raw));
    this.onRaw?.(`TX ${hexByte(raw)}`);
  }

  private async getByte(timeoutMs: number): Promise<number | null> {
    const raw = await this.port.readByte(timeoutMs);
    if (raw === null) return null;
    this.onRaw?.(`RX ${hexByte(raw)}`);
    return this.nibbleSwap ? swapNibbles(raw) : raw;
  }

  private async writeText(text: string) {
    await this.port.write(new TextEncoder().encode(text));
  }

  /** Read complete lines until one contains a marker. Records every byte received into seen. */
  private async waitForMarker(markers: string[], timeoutMs: number, seen: number[]): Promise<string | null> {
    const deadline = Date.now() + timeoutMs;
    let buf = "";
    while (Date.now() < deadline) {
      const byte = await this.port.readByte(Math.max(1, deadline - Date.now()));
      if (byte === null) {
        if (this.port.failure?.()) return null;
        continue;
      }
      seen.push(byte);
      if (byte === 10 || byte === 13) {
        const line = buf.trim();
        buf = "";
        if (line && markers.some((m) => line.includes(m))) return line;
        continue;
      }
      buf += String.fromCharCode(byte);
      if (buf.length > 240) buf = buf.slice(-240);
    }
    const line = buf.trim();
    return line && markers.some((m) => line.includes(m)) ? line : null;
  }

  /** Read lines until one matches predicate, skipping any stray leftover lines (e.g. duplicate greetings). */
  private async readExpectedLine(match: (line: string) => boolean, timeoutMs: number): Promise<string> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    let lastLine = "";
    while (Date.now() < deadline) {
      const line = await this.readLine(Math.max(1, deadline - Date.now()));
      if (!line) continue;
      lastLine = line;
      if (match(line)) return line;
    }
    return lastLine;
  }

  private async readLine(timeoutMs: number): Promise<string> {
    const deadline = Date.now() + Math.max(0, timeoutMs);
    let buf = "";
    while (Date.now() < deadline) {
      const byte = await this.port.readByte(Math.max(1, deadline - Date.now()));
      if (byte === null) break;
      if (byte === 10) {
        const line = buf.trim();
        if (line) return line;
        buf = "";
        continue;
      }
      if (byte !== 13) buf += String.fromCharCode(byte);
      if (buf.length > 240) buf = buf.slice(-240);
    }
    return buf.trim();
  }
}

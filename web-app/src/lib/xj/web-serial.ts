import { ByteQueue } from "./byte-queue";
import type { BytePort } from "./port";
import { sleep } from "./time";

type NativePort = {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
  setSignals(signals: { dataTerminalReady?: boolean }): Promise<void>;
  addEventListener?(type: string, listener: (event: Event) => void): void;
  removeEventListener?(type: string, listener: (event: Event) => void): void;
};

type SerialApi = {
  requestPort: () => Promise<NativePort>;
  getPorts?: () => Promise<NativePort[]>;
};

function serialApi(): SerialApi | undefined {
  if (typeof navigator === "undefined") return undefined;
  const candidate = navigator as Navigator & { serial?: SerialApi };
  return candidate.serial;
}

export function browserHasSerial(): boolean {
  return serialApi() !== undefined;
}

function isCh340(port: NativePort): boolean {
  try {
    return port.getInfo().usbVendorId === 0x1a86;
  } catch {
    return false;
  }
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  return String(error);
}

export class WebSerialPort implements BytePort {
  readonly label: string;
  private queue = new ByteQueue();
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private running = true;
  private closed = false;
  private problem: string | null = null;
  private onDisconnect = () => {
    this.markFailed("The Nano was unplugged from USB (or the USB cable dropped out).");
  };

  private constructor(private native: NativePort) {
    const info = native.getInfo();
    if (info.usbVendorId === 0x1a86) this.label = "CH340 Nano";
    else if (info.usbVendorId === 0x2341 || info.usbVendorId === 0x2a03) this.label = "Arduino";
    else if (info.usbVendorId) this.label = `USB ${info.usbVendorId.toString(16)}`;
    else this.label = "Serial port";
  }

  /**
   * Must be called directly from a click so the browser still treats it as a user gesture.
   * If exactly one previously allowed CH340 port is present, reuse it without the picker.
   * Pass pick = true to always show the picker.
   */
  static async request(pick = false): Promise<WebSerialPort> {
    const api = serialApi();
    if (!api) {
      throw new Error("This browser has no serial port. Use Chrome or Edge. Safari cannot talk to the Nano.");
    }
    let native: NativePort | null = null;
    if (!pick && api.getPorts) {
      try {
        const known = (await api.getPorts()).filter(isCh340);
        if (known.length === 1) native = known[0];
      } catch {
        native = null;
      }
    }
    if (!native) native = await api.requestPort();
    try {
      await native.open({ baudRate: 115200 });
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      // A port left open by an earlier attempt in this tab can be reused as-is.
      const alreadyOpen = name === "InvalidStateError" && native.readable !== null;
      if (!alreadyOpen) {
        throw new Error(
          `Could not open the serial port (${describe(error)}). Close Arduino's Serial Monitor or any other tab using the Nano, unplug and replug USB, then try again.`,
        );
      }
    }
    const port = new WebSerialPort(native);
    if (!native.writable) throw new Error("The serial port has no write channel.");
    port.writer = native.writable.getWriter();
    native.addEventListener?.("disconnect", port.onDisconnect);
    void port.pump();
    return port;
  }

  /**
   * Auto-reconnect: reopen an already-permitted port without any picker (no user gesture needed).
   * Prefers the same native port object that dropped, then a single permitted CH340.
   */
  static async reopenKnown(preferred?: WebSerialPort | null): Promise<WebSerialPort> {
    const api = serialApi();
    if (!api) throw new Error("This browser has no serial port.");
    let native: NativePort | null = preferred?.native ?? null;
    if (api.getPorts) {
      const ports = await api.getPorts();
      if (native && !ports.includes(native)) native = null;
      if (!native) {
        const ch340 = ports.filter(isCh340);
        if (ch340.length === 1) native = ch340[0];
        else if (ports.length === 1) native = ports[0];
      }
    }
    if (!native) throw new Error("The Nano is not available on USB yet.");
    try {
      await native.open({ baudRate: 115200 });
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      const alreadyOpen = name === "InvalidStateError" && native.readable !== null;
      if (!alreadyOpen) throw new Error(`Could not reopen the serial port (${describe(error)}).`);
    }
    const port = new WebSerialPort(native);
    if (!native.writable) throw new Error("The serial port has no write channel.");
    port.writer = native.writable.getWriter();
    native.addEventListener?.("disconnect", port.onDisconnect);
    void port.pump();
    return port;
  }

  /** True if the browser already has permission for a CH340 port. */
  static async hasKnownPort(): Promise<boolean> {
    const api = serialApi();
    if (!api?.getPorts) return false;
    try {
      return (await api.getPorts()).some(isCh340);
    } catch {
      return false;
    }
  }

  /** Reset the Nano through DTR: low, high, then one more toggle for chips that miss the first edge. */
  async pulseDtr(): Promise<boolean> {
    try {
      await this.native.setSignals({ dataTerminalReady: false });
      await sleep(150);
      await this.native.setSignals({ dataTerminalReady: true });
      await sleep(150);
      await this.native.setSignals({ dataTerminalReady: false });
      await sleep(150);
      await this.native.setSignals({ dataTerminalReady: true });
      return true;
    } catch {
      // Some USB chips ignore DTR. Opening the port already resets most Nanos.
      return false;
    }
  }

  failure(): string | null {
    return this.problem;
  }

  async write(data: Uint8Array) {
    if (this.problem) throw new Error(this.problem);
    if (!this.writer) throw new Error("Serial port is closed.");
    try {
      await this.writer.write(data);
    } catch (error) {
      this.markFailed(`Writing to the Nano failed (${describe(error)}). The USB connection dropped.`);
      throw error;
    }
  }

  readByte(timeoutMs: number) {
    return this.queue.read(timeoutMs);
  }

  resetInput() {
    this.queue.reset();
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.running = false;
    this.queue.cancel();
    this.native.removeEventListener?.("disconnect", this.onDisconnect);
    try {
      await this.reader?.cancel();
    } catch {
      // already closed
    }
    try {
      this.reader?.releaseLock();
    } catch {
      // still locked by a pending read; cancel above releases it shortly
    }
    this.reader = null;
    try {
      this.writer?.releaseLock();
    } catch {
      // already released
    }
    this.writer = null;
    try {
      await this.native.close();
    } catch {
      // already closed
    }
  }

  private markFailed(reason: string) {
    if (this.closed || this.problem) return;
    this.problem = reason;
    this.queue.cancel();
  }

  private async pump() {
    const readable = this.native.readable;
    if (!readable) {
      this.markFailed("The serial port has no read channel.");
      return;
    }
    const reader = readable.getReader();
    this.reader = reader;
    try {
      while (this.running) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) this.queue.pushBytes(value);
      }
      this.markFailed("The serial port stopped delivering data (USB disconnected or the port was closed).");
    } catch (error) {
      this.markFailed(`Reading from the Nano failed (${describe(error)}). The USB connection dropped.`);
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
      if (this.reader === reader) this.reader = null;
    }
  }
}

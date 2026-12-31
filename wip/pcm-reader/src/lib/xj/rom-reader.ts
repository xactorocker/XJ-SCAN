/**
 * Read-only PCM program reader: copies $8000-$FFFF one byte at a time with SCI command 15.
 * It only ever asks the link for memory bytes (15) and the engine speed (14 11, to confirm the
 * engine is off). It never sends write, erase, reset, actuator, or flash commands.
 */
import { LinkError } from "./link";
import { ROM_BASE, ROM_SIZE } from "./rom-analysis";
import type { RomCheckpoint } from "./rom-store";

export type RomLink = {
  readMemoryByte(address: number, tries?: number): Promise<number>;
  readRaw(pid: number): Promise<number>;
  resyncSci(quietMs?: number, maxMs?: number): Promise<void>;
  memoryRetries: number;
};

export const BLOCK_SIZE = 256;
export const SPOT_CHECKS_PER_BLOCK = 3;
export const RPM_CHECK_EVERY = 1024;
/** Addresses re-read before a resume to confirm it is the same computer. */
export const CHECKPOINT_ADDRESSES = [0x8000, 0x8001, 0x8002, 0x8003, 0x8004, 0x8005, 0x8006, 0x8007, 0xc000, 0xfff0, 0xfffe, 0xffff];

export type RomReadResult =
  | { status: "complete"; data: Uint8Array }
  | { status: "paused"; done: number }
  | { status: "cancelled"; done: number }
  | { status: "error"; done: number; message: string; linkLost: boolean };

export type RomReadHooks = {
  /** Called after each byte and after spot checks. */
  onProgress?: (done: number) => void;
  /** Save progress (called every block and whenever the read stops). */
  onCheckpoint?: (data: Uint8Array, done: number) => Promise<void> | void;
  onNote?: (text: string, bad?: boolean) => void;
  onSpotMismatch?: (text: string) => void;
  shouldPause?: () => boolean;
  shouldCancel?: () => boolean;
  /** Link went away (USB unplugged, disconnected). */
  linkGone?: () => string | null;
  /** Demo reads skip the engine-running check. */
  skipRpmCheck?: boolean;
  rpmCheckEvery?: number;
};

/** Read engine speed (raw x 32). Returns null if the PCM does not answer. */
export async function readEngineRpm(link: RomLink): Promise<number | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const raw = await link.readRaw(0x11);
      return raw * 32;
    } catch (error) {
      if (!(error instanceof LinkError)) throw error;
      await link.resyncSci();
    }
  }
  return null;
}

export async function readCheckpoints(link: RomLink): Promise<RomCheckpoint[]> {
  const out: RomCheckpoint[] = [];
  for (const address of CHECKPOINT_ADDRESSES) out.push({ address, value: await link.readMemoryByte(address) });
  return out;
}

export function compareCheckpoints(saved: RomCheckpoint[], now: RomCheckpoint[]): string[] {
  const diffs: string[] = [];
  for (const cp of saved) {
    const match = now.find((n) => n.address === cp.address);
    if (!match) continue;
    if (match.value !== cp.value) {
      diffs.push("$" + cp.address.toString(16).toUpperCase() + ": saved " + cp.value.toString(16).toUpperCase().padStart(2, "0") + ", now " + match.value.toString(16).toUpperCase().padStart(2, "0"));
    }
  }
  return diffs;
}

function spotAddresses(blockStart: number, blockEnd: number, seed: number): number[] {
  const span = blockEnd - blockStart;
  if (span <= 0) return [];
  const picks = new Set<number>();
  let s = (seed * 2654435761) >>> 0;
  for (let k = 0; k < SPOT_CHECKS_PER_BLOCK && picks.size < span; k++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    picks.add(blockStart + (s % span));
  }
  return [...picks].sort((a, b) => a - b);
}

/**
 * Read from offset start (bytes already read) to the end. data holds the bytes read so far.
 * Returns when complete, paused, cancelled, or on an error. Never fills a gap with a made-up value:
 * if a byte cannot be read, the read stops at the last good byte.
 */
export async function readRomRange(
  link: RomLink,
  data: Uint8Array,
  start: number,
  hooks: RomReadHooks = {},
): Promise<RomReadResult> {
  let done = start;
  const rpmEvery = hooks.rpmCheckEvery ?? RPM_CHECK_EVERY;
  const stopCheck = async (): Promise<RomReadResult | null> => {
    if (hooks.shouldCancel?.()) {
      await hooks.onCheckpoint?.(data, done);
      return { status: "cancelled", done };
    }
    if (hooks.shouldPause?.()) {
      await hooks.onCheckpoint?.(data, done);
      return { status: "paused", done };
    }
    const gone = hooks.linkGone?.();
    if (gone) {
      await hooks.onCheckpoint?.(data, done);
      return { status: "error", done, message: gone, linkLost: true };
    }
    return null;
  };

  const engineCheck = async (): Promise<RomReadResult | null> => {
    if (hooks.skipRpmCheck) return null;
    const rpm = await readEngineRpm(link);
    if (rpm === null) {
      await hooks.onCheckpoint?.(data, done);
      return { status: "error", done, message: "The engine computer stopped answering. Progress is saved; turn the key on (engine off) and resume.", linkLost: false };
    }
    if (rpm > 0) {
      await hooks.onCheckpoint?.(data, done);
      return { status: "error", done, message: "The engine is running (" + Math.round(rpm) + " rpm). Reading the code needs key on, engine off. Progress is saved.", linkLost: false };
    }
    return null;
  };

  await link.resyncSci();
  {
    const early = await engineCheck();
    if (early) return early;
  }

  while (done < ROM_SIZE) {
    const stopped = await stopCheck();
    if (stopped) return stopped;

    const address = ROM_BASE + done;
    let value: number;
    try {
      value = await link.readMemoryByte(address);
    } catch (error) {
      await hooks.onCheckpoint?.(data, done);
      const gone = hooks.linkGone?.();
      return {
        status: "error",
        done,
        message: gone ?? ("Could not read $" + address.toString(16).toUpperCase() + " after several tries (" + (error instanceof Error ? error.message : String(error)) + "). Stopped at the last good byte; nothing was filled in."),
        linkLost: Boolean(gone),
      };
    }
    data[done] = value;
    done += 1;
    hooks.onProgress?.(done);

    const blockEnd = done % BLOCK_SIZE === 0 || done === ROM_SIZE;
    if (!blockEnd) continue;

    // Spot-check a few bytes of the block just read.
    const blockStart = Math.floor((done - 1) / BLOCK_SIZE) * BLOCK_SIZE;
    const picks = spotAddresses(blockStart, done, blockStart / BLOCK_SIZE + 1);
    for (const offset of picks) {
      const stopped2 = await stopCheck();
      if (stopped2) return stopped2;
      let again: number;
      try {
        again = await link.readMemoryByte(ROM_BASE + offset);
      } catch (error) {
        await hooks.onCheckpoint?.(data, done);
        const gone = hooks.linkGone?.();
        return { status: "error", done, message: gone ?? ("Spot check at $" + (ROM_BASE + offset).toString(16).toUpperCase() + " failed: " + (error instanceof Error ? error.message : String(error))), linkLost: Boolean(gone) };
      }
      if (again !== data[offset]) {
        // Read it a third time to see which value repeats.
        let third: number | null = null;
        try {
          third = await link.readMemoryByte(ROM_BASE + offset);
        } catch {
          third = null;
        }
        const addrText = "$" + (ROM_BASE + offset).toString(16).toUpperCase();
        if (third === again) {
          hooks.onNote?.("Spot check " + addrText + " differed once; the re-read agreed with the second read, so the byte was corrected.", true);
          data[offset] = again;
          hooks.onSpotMismatch?.(addrText + " corrected after re-read");
        } else if (third === data[offset]) {
          hooks.onNote?.("Spot check " + addrText + " differed once, then matched the original. Kept.");
        } else {
          hooks.onSpotMismatch?.(addrText + " kept changing on re-read");
          hooks.onNote?.("Spot check " + addrText + " kept changing. Flagged in the summary.", true);
        }
      }
    }
    await hooks.onCheckpoint?.(data, done);

    if (done % rpmEvery === 0 && done < ROM_SIZE) {
      const running = await engineCheck();
      if (running) return running;
    }
  }
  await hooks.onCheckpoint?.(data, done);
  return { status: "complete", data };
}

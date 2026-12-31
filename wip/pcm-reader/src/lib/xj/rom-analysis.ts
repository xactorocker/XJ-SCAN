/** Analysis of a 32 KB SBEC program image ($8000-$FFFF). Pure functions, no I/O. */

export const ROM_BASE = 0x8000;
export const ROM_SIZE = 0x8000;

const hex2 = (b: number) => b.toString(16).toUpperCase().padStart(2, "0");
const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, "0");

export function romPartNumber(rom: Uint8Array): string {
  if (rom.length < 6) return "";
  return [rom[2], rom[3], rom[4], rom[5]].map(hex2).join("");
}

export function romHeaderHex(rom: Uint8Array, count = 8): string {
  return Array.from(rom.slice(0, count)).map(hex2).join(" ");
}

/**
 * Public 1991-95 Jeep ROMs start "01 00 56 02 xx xx" (one starts "11 00 56 02").
 * An unusual header is only a warning: it can be a different layout, and the dump is still kept.
 */
export function headerWarning(rom: Uint8Array): string | null {
  if (rom.length < 6) return "The image is too short to check its header.";
  const looks5602 = rom[2] === 0x56 && rom[3] === 0x02;
  if (looks5602) return null;
  const part = romPartNumber(rom);
  return (
    "Header $" + hex4(ROM_BASE) + " starts " + romHeaderHex(rom) + ". Public 1991-95 Jeep images start 01 00 56 02 xx xx, " +
    "with the part number (56 02 ...) at $8002. This one reads " + part + " at $8002-$8005. " +
    "That can be a different layout, or a read that slipped. The dump is kept; check the spot-check results below."
  );
}

export type TrimLimits = {
  found: boolean;
  patternAddress?: number;
  register?: number;
  minAddress?: number;
  maxAddress?: number;
  minRaw?: number;
  maxRaw?: number;
  minCounts?: number;
  maxCounts?: number;
  minPercent?: number;
  maxPercent?: number;
};

/** counts from 128, 1 count = 1/384 of fuel. */
function countsToPercent(counts: number): number {
  return Math.round((counts / 384) * 1000) / 10;
}

/**
 * Find the long-term trim limit check by pattern, not by fixed address:
 *   D6 rr F1 aa aa 25 xx F1 bb bb 23 xx 86 80 97 rr
 * aa = address of the minimum, bb = address of the maximum.
 */
export function findTrimLimits(rom: Uint8Array): TrimLimits {
  for (let i = 0; i + 16 <= rom.length; i++) {
    if (
      rom[i] === 0xd6 &&
      rom[i + 2] === 0xf1 &&
      rom[i + 5] === 0x25 &&
      rom[i + 7] === 0xf1 &&
      rom[i + 10] === 0x23 &&
      rom[i + 12] === 0x86 &&
      rom[i + 13] === 0x80 &&
      rom[i + 14] === 0x97 &&
      rom[i + 15] === rom[i + 1]
    ) {
      const minAddress = (rom[i + 3] << 8) | rom[i + 4];
      const maxAddress = (rom[i + 8] << 8) | rom[i + 9];
      const out: TrimLimits = { found: true, patternAddress: ROM_BASE + i, register: rom[i + 1], minAddress, maxAddress };
      const inRom = (a: number) => a >= ROM_BASE && a < ROM_BASE + rom.length;
      if (inRom(minAddress) && inRom(maxAddress)) {
        out.minRaw = rom[minAddress - ROM_BASE];
        out.maxRaw = rom[maxAddress - ROM_BASE];
        out.minCounts = out.minRaw - 128;
        out.maxCounts = out.maxRaw - 128;
        out.minPercent = countsToPercent(out.minCounts);
        out.maxPercent = countsToPercent(out.maxCounts);
      }
      return out;
    }
  }
  return { found: false };
}

export function findBytes(rom: Uint8Array, pattern: number[]): number[] {
  const hits: number[] = [];
  for (let i = 0; i + pattern.length <= rom.length; i++) {
    let ok = true;
    for (let j = 0; j < pattern.length; j++) {
      if (rom[i + j] !== pattern[j]) {
        ok = false;
        break;
      }
    }
    if (ok) hits.push(ROM_BASE + i);
  }
  return hits;
}

export const MULTIPLIER_PATTERN = [0x86, 0x01, 0xd6, 0x0b, 0xbd];
export const RESET_PATTERN = [0x86, 0x80, 0x97, 0x0a, 0x97, 0x0b];

export type RomSummary = {
  partNumber: string;
  headerHex: string;
  headerWarning: string | null;
  limits: TrimLimits;
  multiplierAddresses: number[];
  resetAddresses: number[];
  sha256: string;
  zeroBytes: number;
};

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return "";
  const copy = new Uint8Array(data.length);
  copy.set(data);
  const digest = await subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest)).map(hex2).join("");
}

export async function summarizeRom(rom: Uint8Array): Promise<RomSummary> {
  let zeroBytes = 0;
  for (const b of rom) if (b === 0) zeroBytes++;
  return {
    partNumber: romPartNumber(rom),
    headerHex: romHeaderHex(rom),
    headerWarning: headerWarning(rom),
    limits: findTrimLimits(rom),
    multiplierAddresses: findBytes(rom, MULTIPLIER_PATTERN),
    resetAddresses: findBytes(rom, RESET_PATTERN),
    sha256: await sha256Hex(rom),
    zeroBytes,
  };
}

export function romFileName(partNumber: string, date: Date, demo: boolean): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  const part = (partNumber || "unknown").replace(/[^0-9A-Za-z]/g, "");
  return (demo ? "DEMO_" : "") + "pcm_" + part + "_" + y + "-" + m + "-" + d + ".bin";
}

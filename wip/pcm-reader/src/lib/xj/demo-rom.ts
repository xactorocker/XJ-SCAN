/**
 * Synthetic 32 KB "PCM" image for demo mode only. It is NOT a Chrysler ROM: apart from the
 * header layout and the three short fuel-trim code signatures the reader looks for, every byte
 * is generated from a formula. Part number bytes spell a made-up "5602DE30".
 */
export const DEMO_ROM_PART = "5602DE30";

export function buildDemoRom(): Uint8Array {
  const rom = new Uint8Array(0x8000);
  let x = 0x2d3a;
  for (let i = 0; i < rom.length; i++) {
    // xorshift-ish filler so the demo image looks like code, with plenty of 0x00 bytes.
    x ^= (x << 7) & 0xffff;
    x ^= x >> 9;
    x ^= (x << 8) & 0xffff;
    const v = x & 0xff;
    rom[i] = i % 11 === 0 ? 0x00 : v;
  }
  const header = [0x01, 0x00, 0x56, 0x02, 0xde, 0x30, 0xb1, 0x56, 0x02, 0xde, 0x30, 0xb1];
  rom.set(header, 0);
  // Long-term trim limits: min 104 at $8634, max 168 at $8633.
  rom[0x8634 - 0x8000] = 104;
  rom[0x8633 - 0x8000] = 168;
  rom.set([0xd6, 0x0b, 0xf1, 0x86, 0x34, 0x25, 0x05, 0xf1, 0x86, 0x33, 0x23, 0x06, 0x86, 0x80, 0x97, 0x0b], 0xc132 - 0x8000);
  rom.set([0x86, 0x01, 0xd6, 0x0b, 0xbd], 0xc5cc - 0x8000);
  rom.set([0x86, 0x80, 0x97, 0x0a, 0x97, 0x0b], 0xcab6 - 0x8000);
  return rom;
}

let cached: Uint8Array | null = null;
export function demoRomByte(address: number): number {
  if (!cached) cached = buildDemoRom();
  const offset = address - 0x8000;
  return offset >= 0 && offset < cached.length ? cached[offset] : 0xff;
}

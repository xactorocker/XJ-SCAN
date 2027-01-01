import assert from "node:assert/strict";
import test from "node:test";
import { STANDARD_PIDS } from "./catalog.ts";
import { DemoPort } from "./demo-port.ts";
import { idleAdaptVsLtft } from "./drive-analysis.ts";
import { Link } from "./link.ts";
import { connectDemo, disconnect, resetFuelTrim, useScan } from "./session.ts";
import { sleep } from "./time.ts";

async function drain(port: DemoPort, waitMs = 20): Promise<number[]> {
  const out: number[] = [];
  while (true) {
    const byte = await port.readByte(waitMs);
    if (byte === null) break;
    out.push(byte);
  }
  return out;
}

async function openDemoLink(): Promise<{ port: DemoPort; link: Link }> {
  const port = new DemoPort();
  const link = await Link.open(port, { inverted: true, onInfo: () => {} });
  return { port, link };
}

test("standard live PIDs include idle fuel adaptation so logs can compare it with LTFT", () => {
  assert.ok(STANDARD_PIDS.includes(0x0d));
  assert.ok(STANDARD_PIDS.includes(0x0e));
});

test("idle adapt vs LTFT notes match the Drive Report thresholds", () => {
  assert.match(idleAdaptVsLtft(18, 2).note, /vacuum leak/i);
  assert.match(idleAdaptVsLtft(-12, 2).note, /fuel pressure|injector|EVAP/i);
  assert.match(idleAdaptVsLtft(14, 12).note, /track together/i);
  assert.match(idleAdaptVsLtft(-6, -8).note, /near neutral/i);
  assert.equal(idleAdaptVsLtft(0, -8).delta, 8);
});

test("demo PCM answers intake air temp PID 0x1B, trim reset, idle hold, and a memory byte", async () => {
  const { link } = await openDemoLink();
  const intake = await link.readParam(0x1b);
  assert.equal(typeof intake, "number");
  assert.equal(await link.readParam(0x0e), -8);
  assert.equal(await link.readParam(0x0d), -6);
  assert.equal(await link.readMemoryByte(0x8002), 0x56);

  const trimReply = await link.resetFuelTrim();
  assert.ok(trimReply.includes(0xf0));
  assert.equal(await link.readParam(0x0e), 0);
  assert.equal(await link.readParam(0x0d), 0);

  await link.holdIdle(Math.round(1216 / 8));
  assert.equal(await link.readParam(0x11), 1216);
  await link.close();
});

test("live demo fuel-trim reset keeps answering F0", async () => {
  await connectDemo();
  for (let i = 0; i < 40 && !useScan.getState().pcmTalking; i++) await sleep(50);
  assert.equal(useScan.getState().pcmTalking, true);
  await sleep(200);
  for (let i = 0; i < 8; i++) {
    const before = useScan.getState().lines.length;
    await resetFuelTrim();
    const lines = useScan.getState().lines.slice(before).map((line) => line.text);
    assert.ok(
      lines.some((text) => text.includes("Fuel trim reset response: F0")),
      `reset ${i} failed: ${lines.join(" | ")}`,
    );
  }
  await disconnect();
});

test("demo bridge still greets as XJBRIDGE 1.2", async () => {
  const port = new DemoPort();
  const greeting = await drain(port, 30);
  assert.match(new TextDecoder().decode(Uint8Array.from(greeting)), /XJBRIDGE 1\.2/);
  await port.close();
});

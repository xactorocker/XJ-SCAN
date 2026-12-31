import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";

const data = new Map<string, string>();
const globals = globalThis as Record<string, unknown>;
Object.defineProperty(globals, "window", { configurable: true, writable: true, value: globalThis });
Object.defineProperty(globals, "localStorage", {
  configurable: true,
  writable: true,
  value: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, String(value)); },
    removeItem: (key: string) => { data.delete(key); },
  },
});
registerHooks({
  resolve(specifier, context, nextResolve) {
    try { return nextResolve(specifier, context); }
    catch (error) {
      if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) return nextResolve(specifier + ".ts", context);
      throw error;
    }
  },
});

let loads = 0;
async function reload() {
  return import("./driver.ts?learn=" + ++loads) as Promise<typeof import("./driver.ts")>;
}

function drive(d: typeof import("./driver.ts"), rpm: number, mph: number, from: number, to: number, step = 250) {
  for (let t = from; t <= to; t += step) {
    d.tickDriver({ rpm, mph, map: 7, tps: 1.3, iat: 80, live: true }, t);
  }
  return to;
}

test("learns the direct-drive scale from steady gears and persists it", async () => {
  data.clear();
  const d = await reload();
  assert.equal(d.useDriver.getState().readout.gearingLabel, "Gearing: Estimated");
  let t = 0;
  t = drive(d, 35.7 * 40, 40, t, t + 4000);
  t += 250;
  t = drive(d, 51.4 * 30, 30, t, t + 4000);
  t += 250;
  drive(d, 35.7 * 42, 42, t, t + 3000);
  const readout = d.useDriver.getState().readout;
  assert.equal(readout.gearingSource, "learned");
  assert.equal(readout.gearingLabel, "Gearing: Learned");
  assert.ok(Math.abs(readout.gearScale - 35.7) < 1.2, String(readout.gearScale));
  const saved = JSON.parse(data.get("xj-scan-gear-scale")!);
  assert.equal(saved.source, "learned");

  const again = await reload();
  assert.equal(again.useDriver.getState().readout.gearingSource, "estimated");
  again.tickDriver({ rpm: 1500, mph: 42, map: 7, tps: 1.3, iat: 80, live: true }, 1000);
  assert.equal(again.useDriver.getState().readout.gearingSource, "learned");
});

test("tap calibration locks the scale and reset returns to the estimate", async () => {
  data.clear();
  const d = await reload();
  drive(d, 51.4 * 30, 30, 0, 3000);
  assert.equal(d.calibrateGear(3, 3000), true);
  let readout = d.useDriver.getState().readout;
  assert.equal(readout.gearingSource, "calibrated");
  assert.equal(readout.gearingLabel, "Gearing: Calibrated");
  assert.equal(readout.gear, "3");
  assert.ok(Math.abs(readout.gearScale - 51.4 / 1.44) < 1.5, String(readout.gearScale));
  const locked = readout.gearScale;
  drive(d, 35.7 * 40, 40, 3250, 8000);
  assert.equal(d.useDriver.getState().readout.gearScale, locked);
  assert.equal(d.useDriver.getState().readout.gearingSource, "calibrated");

  d.resetLearnedGearing();
  readout = d.useDriver.getState().readout;
  assert.equal(readout.gearingSource, "estimated");
  assert.equal(readout.gearingLabel, "Gearing: Estimated");
  assert.equal(data.has("xj-scan-gear-scale"), false);
  assert.ok(Math.abs(readout.gearScale - (336 * 3.07) / 29) < 1e-6);
});

test("holds the last gear briefly through a shift instead of dropping to N", async () => {
  data.clear();
  const d = await reload();
  drive(d, 36 * 40, 40, 0, 1500);
  assert.equal(d.useDriver.getState().readout.gear, "4");
  // Between 4th and 3rd.
  d.tickDriver({ rpm: 46 * 40, mph: 40, map: 6, tps: 0.8, iat: 80, live: true }, 1750);
  d.tickDriver({ rpm: 46 * 40, mph: 40, map: 6, tps: 0.8, iat: 80, live: true }, 2500);
  assert.equal(d.useDriver.getState().readout.gear, "4");
  for (let t = 2750; t <= 6500; t += 250) {
    d.tickDriver({ rpm: 46 * 40, mph: 40, map: 6, tps: 0.8, iat: 80, live: true }, t);
  }
  assert.equal(d.useDriver.getState().readout.gear, "N");
});

test("does not use a held RPM and speed pair to change gear", async () => {
  data.clear();
  const d = await reload();
  drive(d, 36 * 40, 40, 0, 1500);
  assert.equal(d.useDriver.getState().readout.gear, "4");
  d.tickDriver({ rpm: 84 * 20, mph: 20, map: 7, tps: 1.2, iat: 80, live: true, ratioFresh: false }, 2000);
  assert.equal(d.useDriver.getState().readout.gear, "4");
});

test("economy upshift light stays off in 5th", async () => {
  data.clear();
  const d = await reload();
  d.updateDriverSettings({ mode: "economy", ecoRpm: 2200 });
  drive(d, 28.2 * 70, 70, 0, 2000);
  const readout = d.useDriver.getState().readout;
  assert.equal(readout.gear, "5");
  assert.notEqual(readout.shift, "eco");
});

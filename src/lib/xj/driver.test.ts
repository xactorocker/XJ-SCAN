import assert from "node:assert/strict";
import test, { after } from "node:test";
import { registerHooks } from "node:module";

const KEY = "xj-scan-driver-settings";
const MIGRATION_KEY = "xj-scan-driver-settings-axle-3.07-migrated";
const data = new Map<string, string>();
const globals = globalThis as Record<string, unknown>;
const previous = {
  window: Object.getOwnPropertyDescriptor(globals, "window"),
  localStorage: Object.getOwnPropertyDescriptor(globals, "localStorage"),
};
const storage = {
  getItem: (key: string) => data.get(key) ?? null,
  setItem: (key: string, value: string) => {
    data.set(key, String(value));
  },
  removeItem: (key: string) => {
    data.delete(key);
  },
};
for (const [name, value] of Object.entries({
  window: globalThis,
  localStorage: storage,
})) {
  Object.defineProperty(globals, name, {
    configurable: true,
    writable: true,
    value,
  });
}
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier)) {
        return nextResolve(specifier + ".ts", context);
      }
      throw error;
    }
  },
});

type Driver = typeof import("./driver.ts");
let loads = 0;
async function reload(): Promise<Driver> {
  return import("./driver.ts?load=" + ++loads) as Promise<Driver>;
}

after(() => {
  hooks.deregister();
  for (const [name, descriptor] of Object.entries(previous)) {
    if (descriptor) Object.defineProperty(globals, name, descriptor);
    else delete globals[name];
  }
});

const oldSettings = {
  axleRatio: 3.55,
  tireInches: 29,
  ecoRpm: 2400,
  shiftRpm: 4200,
  mode: "economy",
  chime: true,
  injectorLbHr: 24,
};

test("default drivetrain is a 3.07 axle with 29 inch tires", async () => {
  data.clear();
  const d = await reload();
  assert.equal(d.DEFAULT_DRIVER_SETTINGS.axleRatio, 3.07);
  assert.equal(d.DEFAULT_DRIVER_SETTINGS.tireInches, 29);
  assert.deepEqual(d.useDriver.getState().settings, d.DEFAULT_DRIVER_SETTINGS);
  assert.equal(storage.getItem(MIGRATION_KEY), "1");
  d.updateDriverSettings({ axleRatio: 3.55 });
  const again = await reload();
  assert.equal(again.useDriver.getState().settings.axleRatio, 3.55);
});

test("default gears match the logged rpm per mph", async () => {
  data.clear();
  const d = await reload();
  const cases: [number, number][] = [
    [138.7, 1],
    [84, 2],
    [51.4, 3],
    [35.7, 4],
    [28.2, 5],
  ];
  for (const [ratio, gear] of cases) {
    assert.equal(
      d.gearFromRatio(ratio * 20, 20, d.DEFAULT_DRIVER_SETTINGS),
      gear,
      String(ratio),
    );
  }
});

test("migrates saved old defaults once and preserves other settings", async () => {
  data.clear();
  const saved = { ...oldSettings, futureSetting: "keep" };
  data.set(KEY, JSON.stringify(saved));
  const trip = JSON.stringify({ miles: 12, gallons: 0.6 });
  data.set("xj-scan-driver-trip", trip);
  const d = await reload();
  const expected = { ...oldSettings, axleRatio: 3.07 };
  assert.deepEqual(d.useDriver.getState().settings, expected);
  assert.deepEqual(JSON.parse(data.get(KEY)!), { ...saved, axleRatio: 3.07 });
  assert.equal(storage.getItem(MIGRATION_KEY), "1");
  assert.equal(data.get("xj-scan-driver-trip"), trip);

  const reloaded = await reload();
  assert.deepEqual(reloaded.useDriver.getState().settings, expected);
  reloaded.updateDriverSettings({ axleRatio: 3.55 });
  const deliberate = await reload();
  assert.deepEqual(deliberate.useDriver.getState().settings, oldSettings);

  deliberate.resetDriverSettings();
  assert.equal(deliberate.useDriver.getState().settings.axleRatio, 3.07);
  assert.equal(deliberate.useDriver.getState().settings.tireInches, 29);
});

test("leaves custom saved axle and tire settings unchanged", async () => {
  for (const custom of [
    { ...oldSettings, axleRatio: 4.1 },
    { ...oldSettings, tireInches: 31 },
    { ...oldSettings, axleRatio: 4.56, tireInches: 33 },
  ]) {
    data.clear();
    const raw = JSON.stringify(custom);
    data.set(KEY, raw);
    const d = await reload();
    assert.deepEqual(d.useDriver.getState().settings, custom);
    assert.equal(data.get(KEY), raw);
    assert.equal(storage.getItem(MIGRATION_KEY), "1");
    d.updateDriverSettings({ axleRatio: 3.55, tireInches: 29 });
    const again = await reload();
    assert.equal(again.useDriver.getState().settings.axleRatio, 3.55);
  }
});

test("demo drive detects every gear with the default calibration", async () => {
  data.clear();
  const d = await reload();
  const { demoFrame } = await import("./demo-port.ts");
  for (const [seconds, gear] of [
    [10, 1],
    [16, 2],
    [23, 3],
    [30, 4],
    [38, 5],
  ] as const) {
    const f = demoFrame(seconds);
    assert.equal(
      d.gearFromRatio(f.rpm, f.mph, d.DEFAULT_DRIVER_SETTINGS),
      gear,
    );
    assert.ok(
      Math.abs(
        f.rpm / f.mph - d.expectedRpmPerMph(d.AX15_RATIOS[gear - 1], 3.07, 29),
      ) < 1e-9,
    );
  }
});

test("MPG remains independent of gear calibration", async () => {
  data.clear();
  const d = await reload();
  const gph = d.estimateGallonsPerHour(8, 2000, 80);
  const input = { rpm: 2000, mph: 40, map: 8, tps: 1.5, iat: 80, live: true };
  d.tickDriver(input, 1000);
  const first = d.useDriver.getState().readout.instantMpg;
  d.updateDriverSettings({ axleRatio: 3.55 });
  d.tickDriver(input, 2000);
  const second = d.useDriver.getState().readout.instantMpg;
  assert.ok(gph > 0);
  assert.ok(first !== null && second !== null);
  assert.ok(Math.abs(first - 40 / gph) < 1e-9);
  assert.ok(Math.abs(second - 40 / gph) < 1e-9);
});

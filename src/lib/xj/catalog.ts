import { DTC } from "./dtc";

export type Param = {
  pid: number;
  name: string;
  unit: string;
  hint?: string;
  defaultOn: boolean;
  decode: (raw: number) => number | string;
};

const roundTo = (value: number, places: number) => {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
};

export function batteryFromRaw(raw: number): number {
  return roundTo(raw * 0.0625, 2);
}

function volts(raw: number) {
  return roundTo(raw * 0.0196, 3);
}

function tempF(raw: number) {
  return Math.round(1.8 * (raw - 128) + 32);
}

function psi(raw: number) {
  return roundTo(raw * 0.059756, 2);
}

function fuelStatus(raw: number) {
  const names = ["OPEN LOOP", "CLOSED LOOP", "OPEN LOOP / DRIVE", "OPEN LOOP / DTC", "CLOSED LOOP / DTC"];
  const set = names.filter((_, bit) => raw & (1 << bit));
  return set.length ? set.join(" | ") : "N/A";
}

function o2State(raw: number) {
  if (raw === 0xa0) return "LEAN";
  if (raw === 0xb1) return "RICH";
  if (raw === 0xff) return "CENTER";
  return "N/A";
}

const CRUISE_CUTOUT = [
  "ON/OFF SW",
  "SPEED SEN",
  "RPM LIMIT",
  "BRAKE SW",
  "P/N SW",
  "RPM/SPEED",
  "CLUTCH",
  "DTC PRESENT",
  "KEY OFF",
  "ACTIVE",
  "CLUTCH UP",
  "N/A",
  "SW DTC",
  "CANCEL SW",
  "TPS LIMP-IN",
  "12V DTC",
];

const CRUISE_STATE = [
  "ON/OFF SW",
  "SPEED SEN",
  "RPM LIMIT",
  "BRAKE SW",
  "P/N SW",
  "RPM/SPEED",
  "CLUTCH",
  "DTC PRESENT",
  "ALLOWED",
  "ACTIVE",
  "CLUTCH UP",
  "N/A",
  "SW DTC",
  "CANCEL SW",
  "TPS LIMP-IN",
  "12V DTC",
];

function cruiseStatus(raw: number) {
  const last = CRUISE_CUTOUT[raw >> 4] ?? "N/A";
  const now = CRUISE_STATE[raw & 0x0f] ?? "N/A";
  const low = raw & 0x0f;
  if (low === 8 || low === 9) return `${now} (last cutout ${last})`;
  return `DENIED ${now} (last cutout ${last})`;
}

function syncState(raw: number) {
  return raw & 0x10 ? "IN-SYNC" : "ENGINE STOPPED";
}

const identity = (raw: number) => raw;

export const PARAMS: Param[] = [
  { pid: 0x11, name: "Engine speed", unit: "rpm", defaultOn: true, decode: (r) => r * 32 },
  { pid: 0x05, name: "Coolant temp", unit: "°F", defaultOn: true, decode: tempF },
  { pid: 0x1b, name: "Intake air temp", unit: "°F", defaultOn: true, decode: tempF },
  { pid: 0x07, name: "Throttle position", unit: "V", defaultOn: true, decode: volts },
  {
    pid: 0x0b,
    name: "MAP",
    unit: "psi",
    defaultOn: true,
    decode: psi,
    hint: "Manifold pressure. Idle on a healthy 4.0 is usually around 4–6 psi, not 14.",
  },
  { pid: 0x02, name: "Upstream O2", unit: "V", defaultOn: true, decode: volts },
  { pid: 0x0a, name: "Battery voltage", unit: "V", defaultOn: true, decode: batteryFromRaw },
  { pid: 0x15, name: "Spark advance", unit: "°", defaultOn: true, decode: (r) => roundTo(r * 0.5, 1) },
  { pid: 0x0c, name: "Target idle air", unit: "steps", defaultOn: true, decode: identity },
  {
    pid: 0x41,
    name: "Vehicle speed",
    unit: "mph",
    defaultOn: true,
    decode: identity,
    hint: "On the test Cherokee this reads about double the speedometer. Compare yours before you trust it.",
  },
  {
    pid: 0x3b,
    name: "Fuel system",
    unit: "",
    defaultOn: false,
    decode: fuelStatus,
    hint: "A lot of 1994 computers never answer this. Closed loop shows up as the O2 sensor swinging past 0.45 V.",
  },
  {
    pid: 0x0e,
    name: "Long-term fuel trim",
    unit: "counts",
    defaultOn: true,
    decode: (r) => r - 128,
    hint: "Zero means no correction. Below zero the computer is removing fuel. One count is about 0.26% of the fuel. Other tools that show a huge + or − percent are using the wrong formula.",
  },
  { pid: 0x08, name: "Minimum TPS voltage", unit: "V", defaultOn: false, decode: volts },
  { pid: 0x06, name: "Coolant sensor voltage", unit: "V", defaultOn: false, decode: volts },
  { pid: 0x1c, name: "Intake air sensor voltage", unit: "V", defaultOn: false, decode: volts },
  { pid: 0x40, name: "MAP sensor voltage", unit: "V", defaultOn: false, decode: volts },
  { pid: 0x0f, name: "Barometric pressure", unit: "psi", defaultOn: false, decode: psi },
  { pid: 0x24, name: "Target charging voltage", unit: "V", defaultOn: true, decode: batteryFromRaw },
  { pid: 0x42, name: "Upstream O2 state", unit: "", defaultOn: false, decode: o2State },
  { pid: 0x12, name: "Cam/crank sync", unit: "", defaultOn: false, decode: syncState },
  { pid: 0x09, name: "Knock sensor voltage", unit: "V", defaultOn: false, decode: volts },
  { pid: 0x2d, name: "Ambient / battery temp", unit: "°F", defaultOn: true, decode: tempF },
  { pid: 0x01, name: "Battery temp sensor voltage", unit: "V", defaultOn: false, decode: volts },
  { pid: 0x45, name: "MAP vacuum", unit: "psi", defaultOn: false, decode: psi },
  { pid: 0x47, name: "Spark advance (second)", unit: "°", defaultOn: false, decode: (r) => roundTo(r * 0.5, 1) },
  { pid: 0x46, name: "Delta throttle", unit: "V", defaultOn: false, decode: volts },
  {
    pid: 0x10,
    name: "PID 10",
    unit: "raw",
    defaultOn: false,
    decode: identity,
    hint: "On the test computer this matches rpm ÷ 32. It is not a fuel command, despite the name in other tools.",
  },
  { pid: 0x13, name: "Key-on cycles, error 1", unit: "", defaultOn: false, decode: identity },
  { pid: 0x1e, name: "Key-on cycles, error 2", unit: "", defaultOn: false, decode: identity },
  { pid: 0x1f, name: "Key-on cycles, error 3", unit: "", defaultOn: false, decode: identity },
  { pid: 0x1d, name: "Cruise set speed", unit: "mph", defaultOn: false, decode: (r) => roundTo(r * 0.5, 1) },
  { pid: 0x20, name: "Cruise status", unit: "", defaultOn: false, decode: cruiseStatus },
  { pid: 0x27, name: "Theft alarm status", unit: "raw", defaultOn: false, decode: identity },
  {
    pid: 0x0d,
    name: "Idle fuel adaptation",
    unit: "counts",
    defaultOn: true,
    decode: (r) => r - 128,
    hint: "Same idea as long-term trim: zero is neutral. A big gap versus LTFT at idle points to a vacuum leak or an idle-only fuel problem.",
  },
  { pid: 0x22, name: "PID 22", unit: "raw", defaultOn: false, decode: identity },
  { pid: 0x23, name: "PID 23", unit: "raw", defaultOn: false, decode: identity },
];

export const PARAMS_BY_PID: Record<number, Param> = Object.fromEntries(PARAMS.map((param) => [param.pid, param]));

export function paramByPid(pid: number): Param {
  const param = PARAMS_BY_PID[pid];
  if (!param) throw new Error(`Unknown parameter ${pid.toString(16)}`);
  return param;
}

export function present(pid: number, value: number | string): { primary: string; secondary: string } {
  const param = paramByPid(pid);
  if (typeof value === "number" && (pid === 0x0e || pid === 0x0d)) {
    const pct = value * (100 / 384);
    const sign = value > 0 ? "+" : "";
    return { primary: `${sign}${value}`, secondary: `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}% fuel` };
  }
  if (pid === 0x41 && typeof value === "number") {
    return { primary: String(value), secondary: "mph as reported" };
  }
  if (typeof value === "number") return { primary: String(value), secondary: param.unit };
  return { primary: value, secondary: param.unit };
}

export function describeCode(code: number): string {
  return DTC[code] ?? "UNRECOGNIZED DTC";
}

export type Actuator = { id: number; name: string; caution: string };

const ACTUATOR_NAMES: [number, string][] = [
  [0x01, "Ignition coil 1"],
  [0x02, "Ignition coil 2"],
  [0x03, "Ignition coil 3"],
  [0x04, "Injector 1"],
  [0x05, "Injector 2"],
  [0x06, "Injector 3"],
  [0x1d, "Injector 4"],
  [0x1e, "Injector 5"],
  [0x1f, "Injector 6"],
  [0x07, "Idle air control motor"],
  [0x08, "Radiator fan relay"],
  [0x09, "A/C clutch relay"],
  [0x0a, "Auto shutdown relay"],
  [0x0b, "Evap purge solenoid"],
  [0x0c, "Cruise control solenoids"],
  [0x0d, "Alternator field"],
  [0x0e, "Tachometer output"],
  [0x0f, "Torque converter clutch relay"],
  [0x10, "EGR solenoid"],
  [0x14, "All solenoids / relays"],
  [0x16, "Transmission overdrive solenoid"],
  [0x1a, "Cruise vent solenoid"],
  [0x1b, "Cruise vacuum solenoid"],
  [0x1c, "ASD fuel system"],
  [0x2c, "Cruise 12 V feed"],
  [0x33, "Fuel pump relay"],
];

function actuatorCaution(id: number): string {
  if (id === 0x04 || id === 0x05 || id === 0x06 || id === 0x1d || id === 0x1e || id === 0x1f) {
    return "This sprays fuel into the intake. A few seconds, then stop. Not in a closed garage.";
  }
  if (id >= 0x01 && id <= 0x03) return "This fires that ignition coil.";
  if (id === 0x33) return "This runs the fuel pump and pressurizes the rail.";
  if (id === 0x08) return "The radiator fan relay clicks. The fan may start.";
  if (id === 0x0a || id === 0x1c) return "This clicks the auto-shutdown relay, which feeds the injectors and coils.";
  if (id === 0x14) return "This turns on a pile of solenoids and relays at once. The pump may run. Prefer a single test.";
  if (id === 0x07) return "This moves the idle-air motor.";
  return "The computer will switch this output on.";
}

export const ACTUATORS: Actuator[] = ACTUATOR_NAMES.map(([id, name]) => ({
  id,
  name,
  caution: actuatorCaution(id),
}));

export const STANDARD_PIDS = PARAMS.filter((param) => param.defaultOn).map((param) => param.pid);
export const O2_ONLY_PIDS = [0x02];
export const WARMUP_PIDS = [0x11, 0x05, 0x0b, 0x02, 0x0e, 0x0c];
/** Gauge presets: polled PIDs plus the gauge slots they fill (8 slots on the cluster). */
export const CHARGING_PIDS = [0x0a, 0x24, 0x2d, 0x11];
export const FUEL_TRIM_PIDS = [0x0e, 0x0d, 0x02, 0x0b, 0x05, 0x11];
export const DEFAULT_GAUGES: (number | null)[] = [...WARMUP_PIDS, null, null];
export const GAUGE_SLOTS = 8;

/** One LTFT/idle-adapt count is 100/384 % of fuel (about 0.26 %). */
export function trimPercent(counts: number): number {
  return counts * (100 / 384);
}

export function formatTrimPercent(counts: number): string {
  const pct = trimPercent(counts);
  return (pct > 0 ? "+" : "") + pct.toFixed(1) + "%";
}

/** Speed 0x41 reads about double on Ethan's XJ; the ÷ 2 fix halves it for display only. */
export function presentScaled(
  pid: number,
  value: number | string,
  options: { speedHalf?: boolean } = {},
): { primary: string; secondary: string } {
  if (pid === 0x41 && typeof value === "number") {
    if (options.speedHalf) {
      const mph = value / 2;
      return { primary: Number.isInteger(mph) ? String(mph) : mph.toFixed(1), secondary: "mph (÷ 2 XJ fix)" };
    }
    return { primary: String(value), secondary: "mph as reported" };
  }
  if (typeof value === "number" && (pid === 0x0e || pid === 0x0d)) {
    const sign = value > 0 ? "+" : "";
    return { primary: sign + value, secondary: formatTrimPercent(value) + " fuel · counts" };
  }
  return present(pid, value);
}

const GAUGE_SPAN: Record<number, { min: number; max: number }> = {
  0x11: { min: 0, max: 5500 },
  0x05: { min: 0, max: 260 },
  0x1b: { min: 0, max: 250 },
  0x07: { min: 0, max: 5 },
  0x0b: { min: 0, max: 15 },
  0x02: { min: 0, max: 1 },
  0x0a: { min: 10, max: 16 },
  0x15: { min: 0, max: 50 },
  0x0c: { min: 0, max: 200 },
  0x41: { min: 0, max: 80 },
  0x0e: { min: -40, max: 40 },
  0x08: { min: 0, max: 5 },
  0x06: { min: 0, max: 5 },
  0x1c: { min: 0, max: 5 },
  0x40: { min: 0, max: 5 },
  0x0f: { min: 10, max: 16 },
  0x24: { min: 10, max: 16 },
  0x09: { min: 0, max: 5 },
  0x2d: { min: 0, max: 160 },
  0x01: { min: 0, max: 5 },
  0x45: { min: 0, max: 15 },
  0x47: { min: 0, max: 50 },
  0x46: { min: 0, max: 5 },
  0x0d: { min: -40, max: 40 },
  0x1d: { min: 0, max: 80 },
};

export function gaugeSpan(pid: number): { min: number; max: number } | null {
  if (GAUGE_SPAN[pid]) return GAUGE_SPAN[pid];
  const sample = PARAMS_BY_PID[pid]?.decode(128);
  return typeof sample === "number" ? { min: 0, max: 255 } : null;
}

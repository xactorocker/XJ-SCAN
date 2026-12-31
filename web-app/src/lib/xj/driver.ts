/**
 * Manual-swap driver features: gear indicator, shift light, and MPG.
 *
 * PIDs used (all verified in catalog.ts):
 *   0x11 Engine speed (rpm), 0x41 Vehicle speed (mph, ÷2 when the XJ fix is on),
 *   0x0B MAP (psi, absolute), 0x07 Throttle position (V), 0x1B Intake air temp (°F).
 * catalog.ts has no verified injector pulse width PID, so MPG is a MAP speed-density estimate.
 */
import { create } from "zustand";

export const AX15_RATIOS = [3.83, 2.33, 1.44, 1.0, 0.79] as const;
export const AXLE_PRESETS = [3.07, 3.55, 4.1, 4.56] as const;
export const TIRE_PRESETS = [29, 30, 31, 33] as const;
export const INJECTOR_PRESETS = [19, 21, 24] as const;

export type ShiftMode = "both" | "economy" | "high" | "off";

export type DriverSettings = {
  axleRatio: number;
  tireInches: number;
  ecoRpm: number;
  shiftRpm: number;
  mode: ShiftMode;
  chime: boolean;
  injectorLbHr: number;
};

export const DEFAULT_DRIVER_SETTINGS: DriverSettings = {
  axleRatio: 3.07,
  tireInches: 29,
  ecoRpm: 2200,
  shiftRpm: 4500,
  mode: "both",
  chime: false,
  injectorLbHr: 19,
};

const SETTINGS_KEY = "xj-scan-driver-settings";
const AXLE_MIGRATION_KEY = "xj-scan-driver-settings-axle-3.07-migrated";
const TRIP_KEY = "xj-scan-driver-trip";

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function sanitize(input: Partial<DriverSettings>): DriverSettings {
  const d = DEFAULT_DRIVER_SETTINGS;
  const num = (value: unknown, fallback: number, min: number, max: number) =>
    typeof value === "number" && Number.isFinite(value) ? clamp(value, min, max) : fallback;
  const mode: ShiftMode = ["both", "economy", "high", "off"].includes(input.mode as string)
    ? (input.mode as ShiftMode)
    : d.mode;
  return {
    axleRatio: num(input.axleRatio, d.axleRatio, 2, 6.5),
    tireInches: num(input.tireInches, d.tireInches, 20, 45),
    ecoRpm: num(input.ecoRpm, d.ecoRpm, 1200, 4000),
    shiftRpm: num(input.shiftRpm, d.shiftRpm, 2500, 5200),
    mode,
    chime: typeof input.chime === "boolean" ? input.chime : d.chime,
    injectorLbHr: num(input.injectorLbHr, d.injectorLbHr, 5, 80),
  };
}

function readSettings(): DriverSettings {
  try {
    if (typeof localStorage === "undefined") return { ...DEFAULT_DRIVER_SETTINGS };
    const raw = localStorage.getItem(SETTINGS_KEY);
    const saved = raw ? (JSON.parse(raw) as Partial<DriverSettings>) : null;
    const settings = raw
      ? sanitize(saved as Partial<DriverSettings>)
      : { ...DEFAULT_DRIVER_SETTINGS };
    if (localStorage.getItem(AXLE_MIGRATION_KEY) !== "1") {
      try {
        if (saved && saved.axleRatio === 3.55 && saved.tireInches === 29) {
          localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...saved, axleRatio: 3.07 }));
          settings.axleRatio = 3.07;
        }
        localStorage.setItem(AXLE_MIGRATION_KEY, "1");
      } catch {
        // Keep retrying on later loads if the migration could not be saved.
      }
    }
    return settings;
  } catch {
    return { ...DEFAULT_DRIVER_SETTINGS };
  }
}

export type Trip = { miles: number; gallons: number };

function readTrip(): Trip {
  try {
    if (typeof localStorage === "undefined") return { miles: 0, gallons: 0 };
    const raw = localStorage.getItem(TRIP_KEY);
    if (!raw) return { miles: 0, gallons: 0 };
    const parsed = JSON.parse(raw) as Partial<Trip>;
    return {
      miles: typeof parsed.miles === "number" && parsed.miles >= 0 ? parsed.miles : 0,
      gallons: typeof parsed.gallons === "number" && parsed.gallons >= 0 ? parsed.gallons : 0,
    };
  } catch {
    return { miles: 0, gallons: 0 };
  }
}

export type ShiftState = "idle" | "eco" | "pre" | "shift";

export type GearingSource = "estimated" | "learned" | "calibrated";

export type DriverReadout = {
  /** "—" before data, "N", or "1".."5". */
  gear: string;
  gearNumber: number | null;
  rpmPerMph: number | null;
  /** rpm per mph in 4th gear (direct drive). */
  gearScale: number;
  gearingSource: GearingSource;
  /** Short status for the setup panel. */
  gearingLabel: string;
  shift: ShiftState;
  /** Smoothed instant MPG, null when stopped / no data. */
  instantMpg: number | null;
  /** True when coasting with the throttle closed (fuel cut / very lean), shown as 99+. */
  decel: boolean;
  tripMpg: number | null;
  tripMiles: number;
  tripGallons: number;
  mph: number | null;
  rpm: number | null;
  hasData: boolean;
};

type DriverState = {
  settings: DriverSettings;
  readout: DriverReadout;
};

const EMPTY_READOUT: DriverReadout = {
  gear: "—",
  gearNumber: null,
  rpmPerMph: null,
  gearScale: 0,
  gearingSource: "estimated",
  gearingLabel: "Gearing: Estimated",
  shift: "idle",
  instantMpg: null,
  decel: false,
  tripMpg: null,
  tripMiles: 0,
  tripGallons: 0,
  mph: null,
  rpm: null,
  hasData: false,
};

export const useDriver = create<DriverState>(() => ({
  settings: { ...DEFAULT_DRIVER_SETTINGS },
  readout: { ...EMPTY_READOUT },
}));

let loaded = false;
function ensureLoaded() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  const trip = readTrip();
  useDriver.setState({
    settings: readSettings(),
    readout: { ...EMPTY_READOUT, tripMiles: trip.miles, tripGallons: trip.gallons, tripMpg: tripMpgOf(trip) },
  });
}

function tripMpgOf(trip: Trip): number | null {
  return trip.gallons > 0.0005 && trip.miles > 0.01 ? trip.miles / trip.gallons : null;
}

export function updateDriverSettings(patch: Partial<DriverSettings>) {
  ensureLoaded();
  const settings = sanitize({ ...useDriver.getState().settings, ...patch });
  useDriver.setState({ settings });
  try {
    localStorage.setItem(AXLE_MIGRATION_KEY, "1");
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // storage unavailable
  }
}

export function resetDriverSettings() {
  updateDriverSettings({ ...DEFAULT_DRIVER_SETTINGS });
}

export function resetTrip() {
  trip = { miles: 0, gallons: 0 };
  smoothMpg = null;
  useDriver.setState({
    readout: { ...useDriver.getState().readout, tripMiles: 0, tripGallons: 0, tripMpg: null, instantMpg: null },
  });
  try {
    localStorage.setItem(TRIP_KEY, JSON.stringify(trip));
  } catch {
    // storage unavailable
  }
}

export function expectedRpmPerMph(gearRatio: number, axleRatio: number, tireInches: number): number {
  return (336 * gearRatio * axleRatio) / tireInches;
}

export const GEAR_TOLERANCE = 0.12;

/** Returns 1..5 for a matched gear, or null for neutral / clutch / no match. */
export function gearFromRatio(
  rpm: number,
  mph: number,
  settings: Pick<DriverSettings, "axleRatio" | "tireInches">,
): number | null {
  if (!(mph >= 2) || !(rpm > 300)) return null;
  const ratio = rpm / mph;
  let best: number | null = null;
  let bestErr = Infinity;
  AX15_RATIOS.forEach((gearRatio, index) => {
    const expected = expectedRpmPerMph(gearRatio, settings.axleRatio, settings.tireInches);
    const err = Math.abs(ratio - expected) / expected;
    if (err <= GEAR_TOLERANCE && err < bestErr) {
      bestErr = err;
      best = index + 1;
    }
  });
  return best;
}

const PSI_TO_KPA = 6.894757;
const DISPLACEMENT_L = 4.0;
const VE = 0.78;
const AFR = 14.7;
const GASOLINE_G_PER_L = 745;
const LITERS_PER_GALLON = 3.785;
/** 6.15 lb/gal gasoline. */
export const LB_PER_GALLON = (GASOLINE_G_PER_L * LITERS_PER_GALLON) / 453.592;

/**
 * Speed-density fuel estimate for the 4.0L HO.
 * Air per cycle (4-stroke) = VE × 4.0 L × MAP/101.325 × 293.15/T.
 */
export function estimateGallonsPerHour(mapPsi: number, rpm: number, iatF: number | null): number {
  if (!(mapPsi > 0) || !(rpm > 200)) return 0;
  const tempK = ((iatF ?? 80) - 32) * (5 / 9) + 273.15;
  const airLitersPerCycle = VE * DISPLACEMENT_L * ((mapPsi * PSI_TO_KPA) / 101.325) * (293.15 / tempK);
  const airGramsPerHour = airLitersPerCycle * 1.204 * (rpm / 2) * 60;
  const fuelGallonsPerHour = airGramsPerHour / AFR / (GASOLINE_G_PER_L * LITERS_PER_GALLON);
  return Math.max(0, fuelGallonsPerHour);
}

/** TPS in volts → approximate % of travel (closed ≈ 0.6 V, wide open ≈ 4.5 V). */
export function tpsPercent(volts: number): number {
  return clamp(((volts - 0.6) / (4.5 - 0.6)) * 100, 0, 100);
}

export type DriverSample = {
  rpm: number | null;
  /** Already corrected for the ÷2 XJ speed fix. */
  mph: number | null;
  /**
   * When false, RPM and speed were not both freshly read together.
   * Gear detection then holds the last gear instead of using a mixed pair.
   * Omitted means the pair is usable (tests and older callers).
   */
  ratioFresh?: boolean;
  map: number | null;
  tps: number | null;
  iat: number | null;
  live: boolean;
};

let trip: Trip = { miles: 0, gallons: 0 };
let tripLoaded = false;
let lastTick: number | null = null;
let smoothMpg: number | null = null;
let lastSave = 0;
let gearCandidate: number | null = null;
let gearCandidateCount = 0;
let shownGear: number | null = null;

function saveTrip(now: number, force = false) {
  if (!force && now - lastSave < 3000) return;
  lastSave = now;
  try {
    localStorage.setItem(TRIP_KEY, JSON.stringify(trip));
  } catch {
    // storage unavailable
  }
}


const SCALE_KEY = "xj-scan-gear-scale";
const ENTER_TOLERANCE = 0.1;
const STAY_TOLERANCE = 0.16;
const SWITCH_HOLD_MS = 450;
const UNMATCHED_HOLD_MS = 2800;
const STEADY_LOOKBACK_MS = 900;
const LEARN_MIN_SAMPLES = 8;

type ScaleSource = GearingSource;

let gearScale: number | null = null;
let gearingSource: ScaleSource = "estimated";
let scaleLocked = false;
let scaleLoaded = false;
let smoothRatio: number | null = null;
let ratioHistory: { t: number; ratio: number; mph: number }[] = [];
let steadyRatios: number[] = [];
let lastSteadyRatio: number | null = null;
let lastSteadyAt = 0;
let pendingGear: number | null = null;
let pendingSince = 0;
let unmatchedSince: number | null = null;
let lastGearAt = 0;

function fallbackScale(settings: Pick<DriverSettings, "axleRatio" | "tireInches">): number {
  return expectedRpmPerMph(1, settings.axleRatio, settings.tireInches);
}

function currentScale(settings: Pick<DriverSettings, "axleRatio" | "tireInches">): number {
  return gearScale ?? fallbackScale(settings);
}

function gearingLabelOf(): string {
  if (gearingSource === "calibrated") return "Gearing: Calibrated";
  if (gearingSource === "learned") return "Gearing: Learned";
  return "Gearing: Estimated";
}

function loadScale() {
  if (scaleLoaded) return;
  scaleLoaded = true;
  try {
    if (typeof localStorage === "undefined") return;
    const raw = localStorage.getItem(SCALE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as { scale?: unknown; source?: unknown; locked?: unknown };
    if (typeof parsed.scale === "number" && parsed.scale > 12 && parsed.scale < 120) {
      gearScale = parsed.scale;
      gearingSource = parsed.source === "calibrated" ? "calibrated" : "learned";
      scaleLocked = parsed.locked === true || gearingSource === "calibrated";
    }
  } catch {
    // storage unavailable
  }
}

function saveScale() {
  try {
    if (typeof localStorage === "undefined") return;
    if (gearScale === null || gearingSource === "estimated") {
      localStorage.removeItem(SCALE_KEY);
      return;
    }
    localStorage.setItem(
      SCALE_KEY,
      JSON.stringify({ scale: gearScale, source: gearingSource, locked: scaleLocked }),
    );
  } catch {
    // storage unavailable
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function clusterRatios(values: number[]): { center: number; count: number }[] {
  const sorted = [...values].sort((a, b) => a - b);
  const groups: number[][] = [];
  for (const value of sorted) {
    const group = groups[groups.length - 1];
    const prev = group ? group[group.length - 1] : null;
    if (!group || prev === null || Math.abs(value - prev) / prev > 0.06) groups.push([value]);
    else group.push(value);
  }
  const minCount = Math.max(6, Math.ceil(values.length * 0.08));
  return groups
    .filter((group) => group.length >= minCount)
    .map((group) => ({ center: median(group), count: group.length }));
}

type ScaleFit = { scale: number; matched: number; weight: number; error: number };

function scoreScale(scale: number, clusters: { center: number; count: number }[]): ScaleFit | null {
  if (!(scale > 12 && scale < 120)) return null;
  const ordered = [...clusters].sort((a, b) => b.center - a.center);
  const used = new Set<number>();
  let matched = 0;
  let weight = 0;
  let error = 0;
  let lastGear = 0;
  for (const cluster of ordered) {
    let bestGear = -1;
    let bestErr = Infinity;
    AX15_RATIOS.forEach((gearRatio, index) => {
      const expected = scale * gearRatio;
      const err = Math.abs(cluster.center - expected) / expected;
      if (err < bestErr) {
        bestErr = err;
        bestGear = index + 1;
      }
    });
    // Every cluster has to land on a gear. Skipping a cluster lets an off-by-one scale win.
    if (bestErr > 0.08) return null;
    if (used.has(bestGear) || bestGear <= lastGear) return null;
    used.add(bestGear);
    lastGear = bestGear;
    matched += 1;
    weight += cluster.count;
    error += bestErr * cluster.count;
  }
  if (!matched) return null;
  // Cluster spacing must match the spacing of the gears they were assigned to.
  const assigned: { center: number; gear: number }[] = [];
  for (const cluster of ordered) {
    let bestGear = -1;
    let bestErr = Infinity;
    AX15_RATIOS.forEach((gearRatio, index) => {
      const expected = scale * gearRatio;
      const err = Math.abs(cluster.center - expected) / expected;
      if (err < bestErr) {
        bestErr = err;
        bestGear = index + 1;
      }
    });
    if (bestErr <= 0.08) assigned.push({ center: cluster.center, gear: bestGear });
  }
  for (let i = 0; i < assigned.length; i++) {
    for (let j = i + 1; j < assigned.length; j++) {
      const observed = assigned[i].center / assigned[j].center;
      const expected = AX15_RATIOS[assigned[i].gear - 1] / AX15_RATIOS[assigned[j].gear - 1];
      if (Math.abs(observed - expected) / expected > 0.1) return null;
    }
  }
  return { scale, matched, weight, error };
}

/** Pick a direct-drive scale from steady rpm/mph clusters, refusing off-by-one fits. */
function fitLearnedScale(clusters: { center: number; count: number }[], reference: number): number | null {
  if (!clusters.length || !(reference > 0)) return null;
  const candidates: number[] = [reference];
  for (const cluster of clusters) {
    for (const gearRatio of AX15_RATIOS) candidates.push(cluster.center / gearRatio);
  }
  const fits: ScaleFit[] = [];
  for (const scale of candidates) {
    const fit = scoreScale(scale, clusters);
    if (!fit) continue;
    const duplicate = fits.some((item) => Math.abs(item.scale - fit.scale) / fit.scale < 0.02);
    if (!duplicate) fits.push(fit);
  }
  if (!fits.length) return null;
  fits.sort((a, b) => b.matched - a.matched || b.weight - a.weight || a.error - b.error);
  const best = fits[0];
  const rival = fits.find(
    (fit) => fit !== best && Math.abs(fit.scale - best.scale) / best.scale > 0.12,
  );
  const nearReference = Math.abs(best.scale - reference) / reference <= 0.15;
  const bestDist = Math.abs(best.scale - reference) / reference;
  if (best.matched >= 2) {
    if (rival && rival.matched === best.matched && rival.weight >= best.weight * 0.85) {
      const rivalDist = Math.abs(rival.scale - reference) / reference;
      if (rivalDist + 0.04 < bestDist) return null;
    }
    // A mapping far from the axle/tire starting point needs to beat that starting point.
    if (bestDist > 0.18) {
      const fallbackFit = scoreScale(reference, clusters);
      if (fallbackFit && fallbackFit.matched >= best.matched) return null;
    }
    return best.scale;
  }
  // One cluster can be assigned to more than one gear. Only accept it near the starting estimate.
  if (nearReference) return best.scale;
  return null;
}

function maybeLearn(settings: Pick<DriverSettings, "axleRatio" | "tireInches">) {
  if (scaleLocked) return;
  if (steadyRatios.length < LEARN_MIN_SAMPLES) return;
  const clusters = clusterRatios(steadyRatios);
  const reference = fallbackScale(settings);
  const fitted = fitLearnedScale(clusters, reference);
  if (fitted === null) return;
  // Stay near the axle/tire starting estimate unless three gear clusters agree.
  // Two clusters can share spacing with a neighboring gear pair (1-2 vs 2-3).
  if (Math.abs(fitted - reference) / reference > 0.18) return;
  const next = gearScale === null ? fitted : gearScale + (fitted - gearScale) * 0.35;
  if (gearScale !== null && Math.abs(next - gearScale) / gearScale < 0.004 && gearingSource === "learned") return;
  gearScale = next;
  gearingSource = "learned";
  saveScale();
}

function noteSteady(now: number, ratio: number, mph: number) {
  ratioHistory.push({ t: now, ratio, mph });
  ratioHistory = ratioHistory.filter((item) => now - item.t <= 4000);
  const earlier = [...ratioHistory].reverse().find((item) => now - item.t >= STEADY_LOOKBACK_MS);
  if (!earlier) return;
  if (mph < 8 || ratio < 15) return;
  if (Math.abs(mph - earlier.mph) > 2) return;
  if (Math.abs(ratio - earlier.ratio) / earlier.ratio > 0.05) return;
  lastSteadyRatio = ratio;
  lastSteadyAt = now;
  steadyRatios.push(ratio);
  if (steadyRatios.length > 80) steadyRatios.shift();
}

function matchGear(ratio: number, scale: number, previous: number | null): number | null {
  let best: number | null = null;
  let bestErr = Infinity;
  AX15_RATIOS.forEach((gearRatio, index) => {
    const expected = scale * gearRatio;
    const err = Math.abs(ratio - expected) / expected;
    if (err < bestErr) {
      bestErr = err;
      best = index + 1;
    }
  });
  if (previous !== null) {
    const expected = scale * AX15_RATIOS[previous - 1];
    const prevErr = Math.abs(ratio - expected) / expected;
    if (prevErr <= STAY_TOLERANCE) {
      if (best !== null && best !== previous && bestErr <= ENTER_TOLERANCE && bestErr + 0.03 < prevErr) {
        return best;
      }
      return previous;
    }
  }
  if (best !== null && bestErr <= ENTER_TOLERANCE) return best;
  return null;
}

export function calibrateGear(gear: number, now = Date.now()): boolean {
  ensureLoaded();
  loadScale();
  if (!Number.isInteger(gear) || gear < 1 || gear > 5) return false;
  const recent = lastSteadyRatio !== null && now - lastSteadyAt <= 4000 ? lastSteadyRatio : null;
  if (recent === null) return false;
  gearScale = recent / AX15_RATIOS[gear - 1];
  gearingSource = "calibrated";
  scaleLocked = true;
  saveScale();
  shownGear = gear;
  pendingGear = gear;
  pendingSince = now;
  unmatchedSince = null;
  const readout = useDriver.getState().readout;
  useDriver.setState({
    readout: {
      ...readout,
      gear: String(gear),
      gearNumber: gear,
      gearScale,
      gearingSource,
      gearingLabel: gearingLabelOf(),
    },
  });
  return true;
}

export function resetLearnedGearing() {
  ensureLoaded();
  loadScale();
  gearScale = null;
  gearingSource = "estimated";
  scaleLocked = false;
  steadyRatios = [];
  lastSteadyRatio = null;
  saveScale();
  const settings = useDriver.getState().settings;
  const readout = useDriver.getState().readout;
  useDriver.setState({
    readout: {
      ...readout,
      gearScale: fallbackScale(settings),
      gearingSource,
      gearingLabel: gearingLabelOf(),
    },
  });
}

/** Feed the latest readings. Called on a timer by the driver hook. */
export function tickDriver(sample: DriverSample, now = Date.now()) {
  ensureLoaded();
  if (!tripLoaded) {
    tripLoaded = true;
    trip = readTrip();
  }
  const { settings } = useDriver.getState();
  const { rpm, mph, map, tps } = sample;
  const hasData = sample.live && rpm !== null;

  loadScale();
  // Gear from a smoothed rpm/mph ratio, with hysteresis and a short hold through shifts.
  let gearNumber: number | null = null;
  const ratioUsable = sample.ratioFresh !== false;
  if (hasData && mph !== null && rpm !== null && mph < 2) {
    shownGear = null;
    pendingGear = null;
    unmatchedSince = null;
    smoothRatio = null;
    gearNumber = null;
  } else if (hasData && mph !== null && rpm !== null && ratioUsable) {
    const ratio = rpm / mph;
    smoothRatio = smoothRatio === null ? ratio : smoothRatio + (ratio - smoothRatio) * 0.4;
    noteSteady(now, smoothRatio, mph);
    maybeLearn(settings);
    const scale = currentScale(settings);
    const raw = matchGear(smoothRatio, scale, shownGear);
    if (raw !== null && raw === shownGear) {
      pendingGear = raw;
      unmatchedSince = null;
    } else if (raw !== null) {
      if (pendingGear !== raw) {
        pendingGear = raw;
        pendingSince = now;
      }
      if (shownGear === null || now - pendingSince >= SWITCH_HOLD_MS) {
        shownGear = raw;
        unmatchedSince = null;
        lastGearAt = now;
      }
    } else {
      pendingGear = null;
      if (shownGear !== null) {
        if (unmatchedSince === null) unmatchedSince = now;
        if (now - unmatchedSince >= UNMATCHED_HOLD_MS) shownGear = null;
      }
    }
    gearNumber = shownGear;
  } else if (hasData && mph !== null && rpm !== null) {
    // Held or misaligned sample: keep showing the last gear.
    gearNumber = shownGear;
  } else {
    shownGear = null;
    pendingGear = null;
    unmatchedSince = null;
    smoothRatio = null;
  }

  // Shift light.
  let shift: ShiftState = "idle";
  if (hasData && rpm !== null && settings.mode !== "off") {
    const highOn = settings.mode === "both" || settings.mode === "high";
    const ecoOn = settings.mode === "both" || settings.mode === "economy";
    if (highOn && rpm >= settings.shiftRpm) shift = "shift";
    else if (highOn && rpm >= settings.shiftRpm - 400) shift = "pre";
    if (shift === "idle" && ecoOn && gearNumber !== null && gearNumber <= 4 && rpm >= settings.ecoRpm) {
      let lightLoad = true;
      if (map !== null || tps !== null) {
        lightLoad = (map !== null && map < 9.5) || (tps !== null && tpsPercent(tps) < 45);
      }
      // Coasting with a closed throttle is not an upshift moment.
      const coasting = tps !== null ? tpsPercent(tps) < 6 : map !== null && map < 3.2;
      if (coasting) lightLoad = false;
      if (lightLoad) shift = "eco";
    }
  }

  // Fuel + trip integration.
  const dt = lastTick === null ? 0 : Math.min(5, Math.max(0, (now - lastTick) / 1000));
  lastTick = now;
  const gph = hasData && rpm !== null && map !== null ? estimateGallonsPerHour(map, rpm, sample.iat) : null;
  const moving = mph !== null && mph >= 2;
  const closedThrottle = tps !== null ? tpsPercent(tps) < 6 : map !== null && map < 3.2;
  const decel = Boolean(hasData && moving && rpm !== null && rpm > 1300 && closedThrottle);

  if (hasData && dt > 0) {
    if (mph !== null) trip.miles += (mph * dt) / 3600;
    if (gph !== null && !decel) trip.gallons += (gph * dt) / 3600;
    saveTrip(now);
  }

  let instantMpg: number | null = null;
  if (hasData && moving && mph !== null) {
    if (decel) {
      instantMpg = 99;
      smoothMpg = 99;
    } else if (gph !== null && gph > 0.01) {
      const raw = Math.min(99, mph / gph);
      smoothMpg = smoothMpg === null ? raw : smoothMpg + (raw - smoothMpg) * 0.25;
      instantMpg = smoothMpg;
    }
  } else {
    smoothMpg = null;
  }

  const readout: DriverReadout = {
    gear: !hasData || mph === null ? "—" : gearNumber === null ? "N" : String(gearNumber),
    gearNumber,
    rpmPerMph: hasData && rpm !== null && mph !== null && mph >= 2 ? rpm / mph : null,
    gearScale: currentScale(settings),
    gearingSource,
    gearingLabel: gearingLabelOf(),
    shift,
    instantMpg,
    decel,
    tripMpg: tripMpgOf(trip),
    tripMiles: trip.miles,
    tripGallons: trip.gallons,
    mph,
    rpm,
    hasData: Boolean(hasData),
  };
  useDriver.setState({ readout });
}

export function formatMpg(value: number | null, decel = false): string {
  if (value === null) return "—";
  if (decel || value >= 99) return "99+";
  return value >= 20 ? value.toFixed(0) : value.toFixed(1);
}

if (typeof window !== "undefined") ensureLoaded();

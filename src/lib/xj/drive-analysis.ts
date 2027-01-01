/**
 * Drive analysis for XJ Scan: parses live/saved session rows and exported CSV logs,
 * and turns them into cooling, fuel-trim, charging and hot-idle verdicts plus
 * timestamped anomaly markers.
 *
 * Logged cells that end in "(held)" are repeats of an older reading (the PID was not
 * polled on that sweep). They are NEVER treated as fresh readings here.
 */
import { PARAMS } from "./catalog";

export type VerdictLevel = "good" | "watch" | "issue" | "info";

export type DriveRow = { t: string; elapsed: number; cells: string[] };

export type ChannelKey =
  | "rpm"
  | "coolant"
  | "iat"
  | "tps"
  | "map"
  | "o2"
  | "battery"
  | "spark"
  | "iac"
  | "speed"
  | "ltft"
  | "idleAdapt"
  | "target"
  | "battTemp";

export const CHANNEL_PID: Record<ChannelKey, number> = {
  rpm: 0x11,
  coolant: 0x05,
  iat: 0x1b,
  tps: 0x07,
  map: 0x0b,
  o2: 0x02,
  battery: 0x0a,
  spark: 0x15,
  iac: 0x0c,
  speed: 0x41,
  ltft: 0x0e,
  idleAdapt: 0x0d,
  target: 0x24,
  battTemp: 0x2d,
};

/** One logged row. Only fresh numeric readings are kept in "fresh". */
export type Sample = {
  t: number;
  time: string;
  fresh: Partial<Record<ChannelKey, number>>;
};

export type DriveData = {
  label: string;
  samples: Sample[];
  present: ChannelKey[];
  rowCount: number;
  heldCells: number;
  ecuPartNumber?: string;
};

export type Series = { t: number; v: number }[];

export type AnomalyKind = "voltage-dip" | "high-coolant" | "sensor-spike" | "o2-flatline" | "ltft-shift";

export type Anomaly = {
  kind: AnomalyKind;
  label: string;
  t: number;
  time: string;
  endT: number;
  detail: string;
  level: "watch" | "issue";
};

export type Verdict = { level: VerdictLevel; headline: string; detail: string };

export type ThermostatReport = {
  startTemp: number | null;
  timeTo140: number | null;
  timeTo180: number | null;
  steadyMedian: number | null;
  steadyMin: number | null;
  steadyMax: number | null;
  glitches: number;
  verdict: Verdict;
};

export type TrimStats = { median: number | null; min: number | null; max: number | null; n: number };

export type FuelReport = {
  ltft: TrimStats;
  ltftIdle: TrimStats;
  ltftCruise: TrimStats;
  idleAdapt: TrimStats;
  idleAdaptAtIdle: TrimStats;
  idleVsLtftDelta: number | null;
  idleVsLtftNote: string | null;
  o2Min: number | null;
  o2Max: number | null;
  o2AvgHot: number | null;
  pctRich: number | null;
  pctLean: number | null;
  crossingsPerMin: number | null;
  closedLoopPct: number | null;
  verdict: Verdict;
};

export type VoltStats = { avg: number | null; min: number | null; max: number | null; n: number };

export type ChargingReport = {
  all: VoltStats;
  idle: VoltStats;
  cruise: VoltStats;
  hotIdleActual: number | null;
  hotIdleTarget: number | null;
  hasTarget: boolean;
  battTempMin: number | null;
  battTempMax: number | null;
  verdict: Verdict;
};

export type HotIdleReport = {
  mapMedian: number | null;
  mapMin: number | null;
  mapMax: number | null;
  iacMedian: number | null;
  iacMin: number | null;
  iacMax: number | null;
  rpmMedian: number | null;
  samples: number;
  verdict: Verdict;
};

export type DriveReport = {
  label: string;
  ecuPartNumber?: string;
  startedAt: string;
  durationS: number;
  rows: number;
  heldCells: number;
  present: ChannelKey[];
  thermostat: ThermostatReport;
  fuel: FuelReport;
  charging: ChargingReport;
  hotIdle: HotIdleReport;
  anomalies: Anomaly[];
  series: Record<ChannelKey, Series>;
};

export const LTFT_PCT_PER_COUNT = 100 / 384;

export function ltftPercent(counts: number): number {
  return counts * LTFT_PCT_PER_COUNT;
}

// ---------------------------------------------------------------- parsing

/** Minimal RFC-4180 CSV reader (quotes, doubled quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c !== "")) rows.push(row);
  return rows;
}

function normHeader(header: string): string {
  return header
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const HEADER_ALIASES: Record<string, ChannelKey> = {
  "engine speed": "rpm",
  rpm: "rpm",
  "coolant temp": "coolant",
  "coolant temperature": "coolant",
  "intake air temp": "iat",
  "throttle position": "tps",
  "throttle position sensor": "tps",
  map: "map",
  "manifold pressure": "map",
  "upstream o2": "o2",
  "upstream o2 sensor": "o2",
  "battery voltage": "battery",
  "spark advance": "spark",
  "target idle air": "iac",
  "target iac position": "iac",
  "vehicle speed": "speed",
  "long term fuel trim": "ltft",
  "idle fuel adaptation": "idleAdapt",
  "target charging voltage": "target",
  "ambient battery temp": "battTemp",
  "battery temp": "battTemp",
};

function channelForHeader(header: string): ChannelKey | null {
  const norm = normHeader(header);
  if (HEADER_ALIASES[norm]) return HEADER_ALIASES[norm];
  for (const param of PARAMS) {
    if (normHeader(param.name) === norm) {
      const hit = (Object.keys(CHANNEL_PID) as ChannelKey[]).find((key) => CHANNEL_PID[key] === param.pid);
      if (hit) return hit;
    }
  }
  return null;
}

/** Parse one logged cell. Returns null for empty, text, or held (stale) cells. */
export function freshNumber(cell: string | undefined): number | null {
  if (cell === undefined) return null;
  const text = cell.trim();
  if (!text || /\(held\)\s*$/i.test(text)) return null;
  const match = /^[-+]?\d*\.?\d+/.exec(text);
  if (!match) return null;
  const value = Number(match[0]);
  return Number.isFinite(value) ? value : null;
}

function buildDrive(label: string, header: string[], body: string[][], ecuPartNumber?: string): DriveData {
  const timeIdx = header.findIndex((h) => h.trim().toLowerCase() === "time");
  const elapsedIdx = header.findIndex((h) => h.trim().toLowerCase() === "elapsed_s");
  const ecuIdx = header.findIndex((h) => normHeader(h) === "ecu part" || normHeader(h) === "ecu part number");
  let foundEcu = ecuPartNumber || undefined;
  if (!foundEcu && ecuIdx >= 0) {
    for (const row of body) {
      const val = (row[ecuIdx] ?? "").trim();
      if (val) {
        foundEcu = val;
        break;
      }
    }
  }
  const columns = header.map((h) => channelForHeader(h));
  const present = new Set<ChannelKey>();
  columns.forEach((key, index) => {
    if (key && index !== timeIdx && index !== elapsedIdx) present.add(key);
  });
  let heldCells = 0;
  const samples: Sample[] = body.map((cells, rowIndex) => {
    const elapsed = elapsedIdx >= 0 ? Number(cells[elapsedIdx]) : rowIndex;
    const fresh: Partial<Record<ChannelKey, number>> = {};
    columns.forEach((key, index) => {
      if (!key || index === timeIdx || index === elapsedIdx) return;
      const raw = cells[index];
      if (raw && /\(held\)\s*$/i.test(raw.trim())) heldCells++;
      const value = freshNumber(raw);
      if (value !== null) fresh[key] = value;
    });
    return {
      t: Number.isFinite(elapsed) ? elapsed : rowIndex,
      time: timeIdx >= 0 ? (cells[timeIdx] ?? "") : "",
      fresh,
    };
  });
  return { label, samples, present: [...present], rowCount: samples.length, heldCells, ecuPartNumber: foundEcu };
}

export function parseDriveCsv(text: string, label = "Uploaded CSV"): DriveData {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error("That file has no log rows.");
  const header = rows[0].map((h) => h.trim());
  if (!header.some((h) => h.toLowerCase() === "elapsed_s") && !header.some((h) => h.toLowerCase() === "time")) {
    throw new Error("That file does not look like an XJ Scan CSV (no time / elapsed_s column).");
  }
  return buildDrive(label, header, rows.slice(1));
}

export function driveFromRows(rows: DriveRow[], columns: string[], label: string, ecuPartNumber?: string): DriveData {
  return buildDrive(
    label,
    ["time", "elapsed_s", ...columns],
    rows.map((row) => [row.t, String(row.elapsed), ...row.cells]),
    ecuPartNumber,
  );
}

/** Same column naming the app uses when it writes a CSV. */
export function columnNamesFor(pids: number[]): string[] {
  return pids.map((pid) => {
    const param = PARAMS.find((item) => item.pid === pid);
    if (!param) return pid.toString(16).toUpperCase().padStart(2, "0");
    return param.unit ? param.name + " (" + param.unit + ")" : param.name;
  });
}

// ---------------------------------------------------------------- helpers

function seriesOf(samples: Sample[], key: ChannelKey): Series {
  const out: Series = [];
  for (const s of samples) {
    const v = s.fresh[key];
    if (v !== undefined) out.push({ t: s.t, v });
  }
  return out;
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function mean(values: number[]): number | null {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

function trimStats(values: number[]): TrimStats {
  return {
    median: median(values),
    min: values.length ? Math.min(...values) : null,
    max: values.length ? Math.max(...values) : null,
    n: values.length,
  };
}

function voltStats(values: number[]): VoltStats {
  return {
    avg: mean(values),
    min: values.length ? Math.min(...values) : null,
    max: values.length ? Math.max(...values) : null,
    n: values.length,
  };
}

const round = (value: number, places: number) => {
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
};

export function fmt(value: number | null | undefined, places = 1, unit = ""): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return round(value, places).toFixed(places) + unit;
}

export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "—";
  const s = Math.max(0, Math.round(seconds));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

export function fmtTrim(counts: number | null | undefined): string {
  if (counts === null || counts === undefined) return "—";
  const sign = counts > 0 ? "+" : "";
  const pct = ltftPercent(counts);
  return sign + round(counts, 1) + " (" + (pct > 0 ? "+" : "") + pct.toFixed(1) + "%)";
}

/** Compare idle fuel adaptation (0x0D) with long-term trim (0x0E), both in counts from 128. */
export function idleAdaptVsLtft(idleAdapt: number, ltft: number): { delta: number; note: string } {
  const delta = round(idleAdapt - ltft, 1);
  let note: string;
  if (delta >= 8) {
    note =
      "Idle adapt (0x0D) is " +
      fmtTrim(delta) +
      " higher than LTFT (0x0E) — adding more fuel at idle than under load (check for a vacuum leak).";
  } else if (delta <= -8) {
    note =
      "Idle adapt (0x0D) is " +
      fmtTrim(delta) +
      " lower than LTFT (0x0E) — pulling more fuel at idle than under load (check fuel pressure, leaky injector, or EVAP purge).";
  } else if (Math.abs(ltft) > 10 || Math.abs(idleAdapt) > 10) {
    note =
      "Idle adapt (0x0D) and LTFT (0x0E) track together (delta " +
      fmtTrim(delta) +
      ") — trim shift affects both idle and load.";
  } else {
    note = "Idle adapt (0x0D) and LTFT (0x0E) both sit near neutral (delta " + fmtTrim(delta) + ").";
  }
  return { delta, note };
}

/** Carry the latest fresh value of context channels (rpm, coolant...) forward for at most maxAge seconds. */
function contextAt(samples: Sample[], keys: ChannelKey[], maxAge = 6): Partial<Record<ChannelKey, number>>[] {
  const last: Partial<Record<ChannelKey, { v: number; t: number }>> = {};
  return samples.map((s) => {
    for (const key of keys) {
      const v = s.fresh[key];
      if (v !== undefined) last[key] = { v, t: s.t };
    }
    const out: Partial<Record<ChannelKey, number>> = {};
    for (const key of keys) {
      const entry = last[key];
      if (entry && s.t - entry.t <= maxAge) out[key] = entry.v;
    }
    return out;
  });
}

// ---------------------------------------------------------------- verdicts

function thermostatReport(samples: Sample[]): ThermostatReport {
  const ect = seriesOf(samples, "coolant");
  if (!ect.length) {
    return {
      startTemp: null,
      timeTo140: null,
      timeTo180: null,
      steadyMedian: null,
      steadyMin: null,
      steadyMax: null,
      glitches: 0,
      verdict: { level: "info", headline: "No coolant data", detail: "This log has no fresh coolant readings." },
    };
  }
  const startTemp = ect[0].v;
  const t0 = samples[0]?.t ?? ect[0].t;
  const reach = (temp: number) => {
    if (startTemp >= temp) return 0;
    const hit = ect.find((p) => p.v >= temp);
    return hit ? hit.t - t0 : null;
  };
  let glitches = 0;
  for (let i = 1; i < ect.length; i++) {
    if (Math.abs(ect[i].v - ect[i - 1].v) <= 15) continue;
    // The return leg of a one-sample spike was already counted on the way out.
    if (i >= 2 && Math.abs(ect[i - 1].v - ect[i - 2].v) > 15 && Math.abs(ect[i].v - ect[i - 2].v) <= 15) continue;
    glitches++;
  }
  // Steady hot band: once the engine has been at or above 175 °F.
  const hotIdx = ect.findIndex((p) => p.v >= 175);
  const hot = hotIdx >= 0 ? ect.slice(hotIdx).map((p) => p.v) : [];
  const steadyMedian = median(hot);
  const steadyMin = hot.length ? Math.min(...hot) : null;
  const steadyMax = hot.length ? Math.max(...hot) : null;
  const timeTo140 = reach(140);
  const timeTo180 = reach(180);

  let verdict: Verdict;
  if (hotIdx < 0) {
    verdict = {
      level: "watch",
      headline: "Never reached 175 °F",
      detail:
        "Coolant peaked at " +
        fmt(Math.max(...ect.map((p) => p.v)), 0, " °F") +
        ". If the drive was long enough to warm up, the thermostat may be stuck open.",
    };
  } else if (steadyMedian !== null && steadyMedian < 180) {
    verdict = {
      level: "watch",
      headline: "Runs cool",
      detail: "Steady hot median " + fmt(steadyMedian, 0, " °F") + " is below 180 °F. A thermostat stuck partly open can do this.",
    };
  } else if (steadyMedian !== null && steadyMedian > 210) {
    verdict = {
      level: "issue",
      headline: "Runs hot",
      detail: "Steady hot median " + fmt(steadyMedian, 0, " °F") + ". Check the fan, radiator and coolant level.",
    };
  } else {
    verdict = {
      level: glitches ? "watch" : "good",
      headline: glitches ? "Normal band, with sensor glitches" : "Normal warmup and steady temp",
      detail:
        "Reached 180 °F in " +
        fmtDuration(timeTo180) +
        " and held a steady median of " +
        fmt(steadyMedian, 0, " °F") +
        " (" +
        fmt(steadyMin, 0) +
        "–" +
        fmt(steadyMax, 0) +
        " °F)." +
        (glitches ? " " + glitches + " single-step jump" + (glitches === 1 ? "" : "s") + " over 15 °F." : " No sensor glitches."),
    };
  }
  return { startTemp, timeTo140, timeTo180, steadyMedian, steadyMin, steadyMax, glitches, verdict };
}

const IDLE_MIN_RPM = 500;
const IDLE_MAX_RPM = 1000;
const HOT = 175;

function fuelReport(samples: Sample[], anomalies: Anomaly[]): FuelReport {
  const ctx = contextAt(samples, ["rpm", "coolant"]);
  const ltftAll: number[] = [];
  const ltftIdle: number[] = [];
  const ltftCruise: number[] = [];
  const idleAdaptAll: number[] = [];
  const idleAdaptAtIdle: number[] = [];
  const o2All: number[] = [];
  const o2Hot: { t: number; v: number }[] = [];
  samples.forEach((s, i) => {
    const rpm = ctx[i].rpm;
    const coolant = ctx[i].coolant;
    const ltft = s.fresh.ltft;
    if (ltft !== undefined) {
      ltftAll.push(ltft);
      if (rpm !== undefined && rpm >= IDLE_MIN_RPM && rpm <= IDLE_MAX_RPM) ltftIdle.push(ltft);
      else if (rpm !== undefined && rpm > 1400) ltftCruise.push(ltft);
    }
    const idleAdapt = s.fresh.idleAdapt;
    if (idleAdapt !== undefined) {
      idleAdaptAll.push(idleAdapt);
      if (rpm !== undefined && rpm >= IDLE_MIN_RPM && rpm <= IDLE_MAX_RPM) idleAdaptAtIdle.push(idleAdapt);
    }
    const o2 = s.fresh.o2;
    if (o2 !== undefined) {
      o2All.push(o2);
      if (coolant !== undefined && coolant >= HOT && rpm !== undefined && rpm > IDLE_MIN_RPM) o2Hot.push({ t: s.t, v: o2 });
    }
  });
  const ltft = trimStats(ltftAll);
  const idleAdapt = trimStats(idleAdaptAll);
  const idleAdaptIdleStats = trimStats(idleAdaptAtIdle);
  const idleRef = idleAdaptIdleStats.median ?? idleAdapt.median;
  const compared =
    idleRef !== null && ltft.median !== null ? idleAdaptVsLtft(idleRef, ltft.median) : null;
  const idleVsLtftDelta = compared?.delta ?? null;
  const idleVsLtftNote = compared?.note ?? null;
  const pctRich = o2Hot.length ? (100 * o2Hot.filter((p) => p.v > 0.55).length) / o2Hot.length : null;
  const pctLean = o2Hot.length ? (100 * o2Hot.filter((p) => p.v < 0.35).length) / o2Hot.length : null;

  let crossings = 0;
  let hotSeconds = 0;
  let closedSeconds = 0;
  let lastCross = -Infinity;
  for (let i = 1; i < o2Hot.length; i++) {
    const dt = o2Hot[i].t - o2Hot[i - 1].t;
    if (dt <= 0 || dt > 5) continue;
    hotSeconds += dt;
    if ((o2Hot[i - 1].v - 0.45) * (o2Hot[i].v - 0.45) < 0) {
      crossings++;
      lastCross = o2Hot[i].t;
    }
    if (o2Hot[i].t - lastCross <= 15) closedSeconds += dt;
  }
  const closedLoopPct = hotSeconds > 0 ? (100 * closedSeconds) / hotSeconds : null;
  const crossingsPerMin = hotSeconds > 0 ? (60 * crossings) / hotSeconds : null;

  const flatlines = anomalies.filter((a) => a.kind === "o2-flatline").length;
  let verdict: Verdict;
  if (!ltftAll.length && !o2All.length) {
    verdict = { level: "info", headline: "No fuel trim or O2 data", detail: "This log has no fresh LTFT or O2 readings." };
  } else {
    const med = ltft.median;
    const mag = med === null ? 0 : Math.abs(med);
    let level: VerdictLevel = mag <= 10 ? "good" : mag <= 20 ? "watch" : "issue";
    const direction = med === null ? "" : med < 0 ? "pulling fuel" : med > 0 ? "adding fuel" : "neutral";
    const parts: string[] = [];
    if (med !== null) parts.push("LTFT median " + fmtTrim(med) + ", range " + fmt(ltft.min, 0) + " to " + fmt(ltft.max, 0) + " counts (" + direction + ").");
    if (idleVsLtftNote) parts.push(idleVsLtftNote);
    if (closedLoopPct !== null)
      parts.push(
        "O2 switched across 0.45 V about " +
          fmt(crossingsPerMin, 0) +
          " times a minute when hot; closed loop inferred for " +
          fmt(closedLoopPct, 0, "%") +
          " of hot running.",
      );
    if (flatlines) {
      parts.push(flatlines + " O2 flatline" + (flatlines === 1 ? "" : "s") + " over 10 s.");
      if (level === "good") level = "watch";
    }
    if (closedLoopPct !== null && closedLoopPct < 50 && level !== "issue") level = "watch";
    verdict = {
      level,
      headline:
        med === null
          ? "O2 behaviour"
          : mag <= 10
            ? "Fuel trim near neutral"
            : "Fuel trim " + direction + ": " + fmtTrim(med),
      detail: parts.join(" "),
    };
  }
  return {
    ltft,
    ltftIdle: trimStats(ltftIdle),
    ltftCruise: trimStats(ltftCruise),
    idleAdapt,
    idleAdaptAtIdle: idleAdaptIdleStats,
    idleVsLtftDelta,
    idleVsLtftNote,
    o2Min: o2All.length ? Math.min(...o2All) : null,
    o2Max: o2All.length ? Math.max(...o2All) : null,
    o2AvgHot: mean(o2Hot.map((p) => p.v)),
    pctRich,
    pctLean,
    crossingsPerMin,
    closedLoopPct,
    verdict,
  };
}

function chargingReport(drive: DriveData): ChargingReport {
  const samples = drive.samples;
  const ctx = contextAt(samples, ["rpm", "coolant"]);
  const all: number[] = [];
  const idle: number[] = [];
  const cruise: number[] = [];
  const hotIdleActual: number[] = [];
  const hotIdleTarget: number[] = [];
  // Pair target with actual: a fresh target within 3 s of a hot-idle actual.
  let lastTarget: { v: number; t: number } | null = null;
  samples.forEach((s, i) => {
    if (s.fresh.target !== undefined) lastTarget = { v: s.fresh.target, t: s.t };
    const v = s.fresh.battery;
    if (v === undefined) return;
    const rpm = ctx[i].rpm;
    const coolant = ctx[i].coolant;
    if (rpm !== undefined && rpm > 400) all.push(v);
    if (rpm !== undefined && rpm >= IDLE_MIN_RPM && rpm <= IDLE_MAX_RPM) idle.push(v);
    if (rpm !== undefined && rpm > 1400) cruise.push(v);
    const hotIdle = coolant !== undefined && coolant >= HOT && rpm !== undefined && rpm >= IDLE_MIN_RPM && rpm <= IDLE_MAX_RPM;
    if (hotIdle) {
      hotIdleActual.push(v);
      const tgt = s.fresh.target ?? (lastTarget && s.t - lastTarget.t <= 3 ? lastTarget.v : undefined);
      if (tgt !== undefined) hotIdleTarget.push(tgt);
    }
  });
  const batt = seriesOf(samples, "battTemp").map((p) => p.v);
  const hasTarget = drive.present.includes("target") && seriesOf(samples, "target").length > 0;
  const actualMed = median(hotIdleActual);
  const targetMed = median(hotIdleTarget);
  const stats = voltStats(all);

  let verdict: Verdict;
  if (!all.length) {
    verdict = { level: "info", headline: "No battery voltage data", detail: "This log has no fresh battery voltage readings with the engine running." };
  } else if (hasTarget && actualMed !== null && targetMed !== null) {
    const delta = actualMed - targetMed;
    if (targetMed < 13.8 && Math.abs(delta) <= 0.35) {
      verdict = {
        level: "watch",
        headline: "SBEC lowered target for heat",
        detail:
          "At hot idle the target was " + fmt(targetMed, 2, " V") + " and actual " + fmt(actualMed, 2, " V") +
          ". The computer is deliberately asking for less voltage, so the alternator is keeping up.",
      };
    } else if (delta < -0.5) {
      verdict = {
        level: "issue",
        headline: "Alternator short at idle",
        detail:
          "At hot idle actual voltage " + fmt(actualMed, 2, " V") + " is " + fmt(-delta, 2, " V") + " below the " +
          fmt(targetMed, 2, " V") + " target. Check alternator output, belt and cable voltage drop under load.",
      };
    } else if (Math.abs(delta) <= 0.35 && actualMed >= 13.6) {
      verdict = {
        level: "good",
        headline: "Healthy",
        detail: "At hot idle actual " + fmt(actualMed, 2, " V") + " matches the " + fmt(targetMed, 2, " V") + " target.",
      };
    } else {
      verdict = {
        level: "watch",
        headline: "Actual and target differ",
        detail: "At hot idle actual " + fmt(actualMed, 2, " V") + " vs target " + fmt(targetMed, 2, " V") + " (Δ " + fmt(delta, 2, " V") + ").",
      };
    }
  } else {
    const ref = actualMed ?? stats.avg;
    const level: VerdictLevel = ref === null ? "info" : ref >= 13.8 ? "good" : ref >= 13.2 ? "watch" : "issue";
    verdict = {
      level,
      headline:
        ref === null ? "Charging" : ref >= 13.8 ? "Charging voltage healthy" : ref >= 13.2 ? "Charging voltage a bit low" : "Charging voltage low",
      detail:
        (actualMed !== null ? "Hot idle median " + fmt(actualMed, 2, " V") + ". " : "") +
        "Engine-running average " + fmt(stats.avg, 2, " V") + " (" + fmt(stats.min, 2) + "–" + fmt(stats.max, 2) + " V). " +
        "Target charging voltage (0x24) was not logged, so this can't tell an SBEC heat pull-down from an alternator that ran out of output.",
    };
  }
  return {
    all: stats,
    idle: voltStats(idle),
    cruise: voltStats(cruise),
    hotIdleActual: actualMed,
    hotIdleTarget: targetMed,
    hasTarget,
    battTempMin: batt.length ? Math.min(...batt) : null,
    battTempMax: batt.length ? Math.max(...batt) : null,
    verdict,
  };
}

function hotIdleReport(samples: Sample[]): HotIdleReport {
  const ctx = contextAt(samples, ["rpm", "coolant"]);
  const map: number[] = [];
  const iac: number[] = [];
  const rpm: number[] = [];
  let count = 0;
  samples.forEach((s, i) => {
    const r = ctx[i].rpm;
    const c = ctx[i].coolant;
    if (r === undefined || c === undefined || c < HOT || r < IDLE_MIN_RPM || r > IDLE_MAX_RPM) return;
    let any = false;
    if (s.fresh.map !== undefined) {
      map.push(s.fresh.map);
      any = true;
    }
    if (s.fresh.iac !== undefined) {
      iac.push(s.fresh.iac);
      any = true;
    }
    if (any) {
      count++;
      rpm.push(r);
    }
  });
  const mapMedian = median(map);
  const iacMedian = median(iac);
  let verdict: Verdict;
  if (!count) {
    verdict = { level: "info", headline: "No hot idle in this log", detail: "No fresh MAP/IAC readings while hot (coolant ≥ 175 °F) at 500–1000 rpm." };
  } else {
    const mapOk = mapMedian !== null && mapMedian >= 3.5 && mapMedian <= 7.5;
    const iacOk = iacMedian === null || (iacMedian >= 5 && iacMedian <= 60);
    verdict = {
      level: mapOk && iacOk ? "good" : "watch",
      headline: mapOk && iacOk ? "Hot idle looks normal" : "Hot idle worth a look",
      detail:
        "Hot idle MAP median " + fmt(mapMedian, 2, " psi") + " (healthy 4.0 is usually about 4–6 psi), IAC median " +
        fmt(iacMedian, 0, " steps") + ", idle " + fmt(median(rpm), 0, " rpm") + ".",
    };
  }
  return {
    mapMedian,
    mapMin: map.length ? Math.min(...map) : null,
    mapMax: map.length ? Math.max(...map) : null,
    iacMedian,
    iacMin: iac.length ? Math.min(...iac) : null,
    iacMax: iac.length ? Math.max(...iac) : null,
    rpmMedian: median(rpm),
    samples: count,
    verdict,
  };
}

// ---------------------------------------------------------------- anomalies

export const ANOMALY_LABELS: Record<AnomalyKind, string> = {
  "voltage-dip": "Voltage dip",
  "high-coolant": "High coolant",
  "sensor-spike": "Sensor spike",
  "o2-flatline": "O2 flatline",
  "ltft-shift": "LTFT shift",
};

type Ctx = { rpm?: number; coolant?: number; tps?: number };

/**
 * Streaming anomaly detector. Feed it one row at a time (fresh values only) and it
 * returns anomalies as soon as they are confirmed. Used for both live drives and reports.
 */
export class AnomalyDetector {
  private ctx: Partial<Record<"rpm" | "coolant" | "tps", { v: number; t: number }>> = {};
  private open: Partial<Record<"voltage-dip" | "high-coolant", Anomaly>> = {};
  private lastCoolant: { v: number; t: number } | null = null;
  private prevCoolant: { v: number; t: number } | null = null;
  private lastLtft: number | null = null;
  private o2Side: 1 | -1 | 0 = 0;
  private o2SideStart = 0;
  private o2SideStartTime = "";
  private o2LastT = 0;
  private o2Flagged = false;
  private o2LastV = 0;

  private context(s: Sample): Ctx {
    for (const key of ["rpm", "coolant", "tps"] as const) {
      const v = s.fresh[key];
      if (v !== undefined) this.ctx[key] = { v, t: s.t };
    }
    const out: Ctx = {};
    for (const key of ["rpm", "coolant", "tps"] as const) {
      const entry = this.ctx[key];
      if (entry && s.t - entry.t <= 6) out[key] = entry.v;
    }
    return out;
  }

  private stretch(
    kind: "voltage-dip" | "high-coolant",
    active: boolean,
    s: Sample,
    detail: string,
    level: "watch" | "issue",
    found: Anomaly[],
  ) {
    const current = this.open[kind];
    if (active) {
      if (current) {
        current.endT = s.t;
        if (detail) current.detail = detail;
      } else {
        this.open[kind] = { kind, label: ANOMALY_LABELS[kind], t: s.t, time: s.time, endT: s.t, detail, level };
      }
    } else if (current) {
      found.push(current);
      delete this.open[kind];
    }
  }

  push(s: Sample): Anomaly[] {
    const found: Anomaly[] = [];
    const ctx = this.context(s);

    const batt = s.fresh.battery;
    if (batt !== undefined) {
      const dip = batt < 13.6 && ctx.rpm !== undefined && ctx.rpm > 400;
      this.stretch("voltage-dip", dip, s, dip ? "Battery " + batt.toFixed(2) + " V at " + Math.round(ctx.rpm ?? 0) + " rpm" : "", batt < 12.8 ? "issue" : "watch", found);
    }

    const ect = s.fresh.coolant;
    if (ect !== undefined) {
      this.stretch("high-coolant", ect > 215, s, ect > 215 ? "Coolant " + Math.round(ect) + " °F" : "", "issue", found);
      // Spike: a jump > 15 °F that comes back on the next fresh reading (one bad sample).
      if (this.lastCoolant && this.prevCoolant) {
        const jumped = Math.abs(this.lastCoolant.v - this.prevCoolant.v) > 15;
        const returned = Math.abs(ect - this.prevCoolant.v) <= 15;
        if (jumped && returned) {
          found.push({
            kind: "sensor-spike",
            label: ANOMALY_LABELS["sensor-spike"],
            t: this.lastCoolant.t,
            time: "",
            endT: this.lastCoolant.t,
            detail: "Coolant " + Math.round(this.prevCoolant.v) + " → " + Math.round(this.lastCoolant.v) + " → " + Math.round(ect) + " °F",
            level: "watch",
          });
        }
      }
      this.prevCoolant = this.lastCoolant;
      this.lastCoolant = { v: ect, t: s.t };
    }

    const ltft = s.fresh.ltft;
    if (ltft !== undefined) {
      if (this.lastLtft !== null && Math.abs(ltft - this.lastLtft) >= 3) {
        found.push({
          kind: "ltft-shift",
          label: ANOMALY_LABELS["ltft-shift"],
          t: s.t,
          time: s.time,
          endT: s.t,
          detail: "LTFT " + this.lastLtft + " → " + ltft + " counts (" + fmtTrim(ltft) + ")",
          level: "watch",
        });
      }
      this.lastLtft = ltft;
    }

    const o2 = s.fresh.o2;
    if (o2 !== undefined) {
      const side: 1 | -1 = o2 >= 0.45 ? 1 : -1;
      const hot = ctx.coolant !== undefined && ctx.coolant >= HOT && ctx.rpm !== undefined && ctx.rpm > 500;
      const decelCut = ctx.tps !== undefined && ctx.tps <= 0.9 && ctx.rpm !== undefined && ctx.rpm > 1200;
      if (s.t - this.o2LastT > 5) {
        // gap in O2 data: restart
        this.o2Side = 0;
      }
      this.o2LastT = s.t;
      this.o2LastV = o2;
      if (side !== this.o2Side || !hot) {
        this.o2Side = hot ? side : 0;
        this.o2SideStart = s.t;
        this.o2SideStartTime = s.time;
        this.o2Flagged = false;
      } else if (!this.o2Flagged && !decelCut && s.t - this.o2SideStart > 10) {
        this.o2Flagged = true;
        found.push({
          kind: "o2-flatline",
          label: ANOMALY_LABELS["o2-flatline"],
          t: this.o2SideStart,
          time: this.o2SideStartTime,
          endT: s.t,
          detail: "O2 stayed " + (side > 0 ? "above" : "below") + " 0.45 V (" + o2.toFixed(2) + " V) for " + Math.round(s.t - this.o2SideStart) + " s while hot",
          level: "watch",
        });
      }
    }
    void this.o2LastV;
    return found;
  }

  /** Close any stretches still open at the end of a log. */
  finish(): Anomaly[] {
    const out: Anomaly[] = [];
    for (const kind of ["voltage-dip", "high-coolant"] as const) {
      const current = this.open[kind];
      if (current) out.push(current);
      delete this.open[kind];
    }
    return out;
  }
}

export function detectAnomalies(samples: Sample[]): Anomaly[] {
  const detector = new AnomalyDetector();
  const out: Anomaly[] = [];
  for (const s of samples) out.push(...detector.push(s));
  out.push(...detector.finish());
  // fill timestamps for spikes
  const byT = new Map<number, string>();
  for (const s of samples) if (!byT.has(s.t)) byT.set(s.t, s.time);
  for (const a of out) if (!a.time) a.time = byT.get(a.t) ?? "";
  return out.sort((a, b) => a.t - b.t);
}

// ---------------------------------------------------------------- report

export function analyzeDrive(drive: DriveData): DriveReport {
  const samples = drive.samples;
  const anomalies = detectAnomalies(samples);
  const series = {} as Record<ChannelKey, Series>;
  for (const key of Object.keys(CHANNEL_PID) as ChannelKey[]) series[key] = seriesOf(samples, key);
  const first = samples[0];
  const last = samples[samples.length - 1];
  return {
    label: drive.label,
    ecuPartNumber: drive.ecuPartNumber,
    startedAt: first?.time ?? "",
    durationS: first && last ? last.t - first.t : 0,
    rows: drive.rowCount,
    heldCells: drive.heldCells,
    present: drive.present,
    thermostat: thermostatReport(samples),
    fuel: fuelReport(samples, anomalies),
    charging: chargingReport(drive),
    hotIdle: hotIdleReport(samples),
    anomalies,
    series,
  };
}

// ---------------------------------------------------------------- comparison

export type CompareRow = {
  metric: string;
  primary: string;
  compare: string;
  change: string;
};

function signed(value: number, places: number, unit = ""): string {
  const r = round(value, places);
  return (r > 0 ? "+" : "") + r.toFixed(places) + unit;
}

export function compareReports(primary: DriveReport, compare: DriveReport): CompareRow[] {
  const rows: CompareRow[] = [];
  const add = (
    metric: string,
    a: number | null,
    b: number | null,
    show: (v: number | null) => string,
    places: number,
    unit = "",
  ) => {
    rows.push({
      metric,
      primary: show(a),
      compare: show(b),
      change: a !== null && b !== null ? signed(a - b, places, unit) : "—",
    });
  };
  const num = (places: number, unit = "") => (v: number | null) => fmt(v, places, unit);
  add("Duration", primary.durationS, compare.durationS, (v) => fmtDuration(v), 0, " s");
  add("Start coolant", primary.thermostat.startTemp, compare.thermostat.startTemp, num(0, " °F"), 0, " °F");
  add("Time to 140 °F", primary.thermostat.timeTo140, compare.thermostat.timeTo140, (v) => fmtDuration(v), 0, " s");
  add("Time to 180 °F", primary.thermostat.timeTo180, compare.thermostat.timeTo180, (v) => fmtDuration(v), 0, " s");
  add("Steady coolant (median)", primary.thermostat.steadyMedian, compare.thermostat.steadyMedian, num(0, " °F"), 0, " °F");
  add("Coolant glitches (>15 °F jumps)", primary.thermostat.glitches, compare.thermostat.glitches, num(0), 0);
  add("LTFT median (counts)", primary.fuel.ltft.median, compare.fuel.ltft.median, (v) => fmtTrim(v), 0);
  add("LTFT idle median", primary.fuel.ltftIdle.median, compare.fuel.ltftIdle.median, (v) => fmtTrim(v), 0);
  add("LTFT cruise median", primary.fuel.ltftCruise.median, compare.fuel.ltftCruise.median, (v) => fmtTrim(v), 0);
  if (primary.fuel.idleAdapt.n > 0 || compare.fuel.idleAdapt.n > 0)
    add("Idle adapt median (0x0D)", primary.fuel.idleAdapt.median, compare.fuel.idleAdapt.median, (v) => fmtTrim(v), 0);
  add("LTFT min", primary.fuel.ltft.min, compare.fuel.ltft.min, num(0), 0);
  add("LTFT max", primary.fuel.ltft.max, compare.fuel.ltft.max, num(0), 0);
  add("Closed loop inferred (hot)", primary.fuel.closedLoopPct, compare.fuel.closedLoopPct, num(0, "%"), 0, "%");
  add("O2 rich time (>0.55 V, hot)", primary.fuel.pctRich, compare.fuel.pctRich, num(0, "%"), 0, "%");
  add("O2 lean time (<0.35 V, hot)", primary.fuel.pctLean, compare.fuel.pctLean, num(0, "%"), 0, "%");
  add("Battery V avg (running)", primary.charging.all.avg, compare.charging.all.avg, num(2, " V"), 2, " V");
  add("Battery V min (running)", primary.charging.all.min, compare.charging.all.min, num(2, " V"), 2, " V");
  add("Battery V max (running)", primary.charging.all.max, compare.charging.all.max, num(2, " V"), 2, " V");
  add("Hot idle battery V", primary.charging.hotIdleActual, compare.charging.hotIdleActual, num(2, " V"), 2, " V");
  if (primary.charging.hasTarget || compare.charging.hasTarget)
    add("Hot idle target V", primary.charging.hotIdleTarget, compare.charging.hotIdleTarget, num(2, " V"), 2, " V");
  add("Hot idle MAP", primary.hotIdle.mapMedian, compare.hotIdle.mapMedian, num(2, " psi"), 2, " psi");
  add("Hot idle IAC", primary.hotIdle.iacMedian, compare.hotIdle.iacMedian, num(0, " steps"), 0);
  add("Anomaly markers", primary.anomalies.length, compare.anomalies.length, num(0), 0);
  return rows;
}

import { create } from "zustand";
import {
  ACTUATORS,
  CHARGING_PIDS,
  DEFAULT_GAUGES,
  describeCode,
  FUEL_TRIM_PIDS,
  GAUGE_SLOTS,
  PARAMS,
  present,
  STANDARD_PIDS,
  WARMUP_PIDS,
} from "./catalog";
import { AnomalyDetector, type Anomaly, type Sample } from "./drive-analysis";
import { DemoPort } from "./demo-port";
import { formatMpg, tickDriver, useDriver } from "./driver";
import { hexByte, hexs, Link, LinkError } from "./link";
import type { BytePort } from "./port";
import { sleep } from "./time";
import { WebSerialPort } from "./web-serial";
import {
  appendDriveChunk,
  driveToCsv,
  listDrives,
  loadDrive,
  pruneDrives,
  type SavedDriveSummary,
} from "./log-store";

export type ByteOrder = "auto" | "normal" | "swap";
export type Tone = "info" | "bad";
export type PcmState = "off" | "waiting" | "online";

export type LogLine = { id: number; text: string; tone: Tone };

export type CodeReport = {
  raw: string;
  ok: boolean;
  items: { code: number; text: string }[];
};

export type LogRow = { t: string; elapsed: number; cells: string[] };

export type Peak = { min: number; max: number };

export type GaugePreset = "charging" | "fuel" | "default";

export type LiveLoop = "closed" | "open" | "unknown";

const SPEED_HALF_KEY = "xj-scan-speed-half";
const FAST_PIDS_KEY = "xj-scan-fast-pids";

/** Fast-changing parameters polled every cycle by default; slower thermal/trim PIDs rotate 1 per cycle. */
export const DEFAULT_FAST_PIDS = [0x11, 0x02, 0x0b, 0x07, 0x41, 0x0a];

function readSpeedHalf(): boolean {
  try {
    if (typeof localStorage === "undefined") return true;
    return localStorage.getItem(SPEED_HALF_KEY) !== "off";
  } catch {
    return true;
  }
}

function readFastPids(): number[] {
  try {
    if (typeof localStorage === "undefined") return [...DEFAULT_FAST_PIDS];
    const raw = localStorage.getItem(FAST_PIDS_KEY);
    if (!raw) return [...DEFAULT_FAST_PIDS];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...DEFAULT_FAST_PIDS];
    const valid = new Set(PARAMS.map((p) => p.pid));
    return parsed.filter((n): n is number => typeof n === "number" && valid.has(n));
  } catch {
    return [...DEFAULT_FAST_PIDS];
  }
}

type ScanState = {
  status: "idle" | "connecting" | "ready";
  transport: "none" | "demo" | "serial";
  portLabel: string;
  live: boolean;
  logging: boolean;
  busy: boolean;
  lines: LogLine[];
  values: Record<number, number | string>;
  rate: number | null;
  errors: string[];
  selected: number[];
  /** Subset of PIDs updated every poll cycle; other selected PIDs rotate slowly (1 per cycle). */
  fastPids: number[];
  gauges: (number | null)[];
  fresh: number[];
  inverted: boolean;
  byteOrder: ByteOrder;
  rows: LogRow[];
  o2: number[];
  codes: CodeReport | null;
  showRaw: boolean;
  pcmTalking: boolean;
  /** Distinguishes disconnected ("off"), Nano connected & waiting for PCM ("waiting"), and PCM responding ("online"). */
  pcmState: PcmState;
  /** Engine computer part number read from $8002-$8005 (e.g. "56030117"), or "" if unavailable. */
  pcmPartNumber: string;
  /** Why live data or the connection stopped, shown as a banner. */
  liveProblem: string | null;
  /** Drive logs saved in this browser, newest first. */
  savedDrives: SavedDriveSummary[];
  /** Min/max of fresh numeric readings per PID since connect or Reset peaks. Held values never count. */
  peaks: Record<number, Peak>;
  /** Column names of the current/last log, matching rows[].cells. */
  logColumns: string[];
  /** When the current/last log started (ISO). */
  logStartedAt: string;
  /** Anomalies noticed live during this connection. */
  anomalies: Anomaly[];
  /** Closed/open loop inferred from fresh O2 crossings of 0.45 V. */
  loop: LiveLoop;
  /** Halve the 0x41 speed display (XJ fix). Persisted in localStorage. */
  speedHalf: boolean;
  /** Screen Wake Lock is currently held (keeps the laptop screen on while live). */
  wakeLockActive: boolean;
  /** Bridge greeting, e.g. "XJBRIDGE 1.2", or "Demo". */
  bridgeVersion: string;
  /** Parameter reads that got no/bad reply since connect (retried/dropped reads). */
  readMisses: number;
  /** Auto-reconnect in progress after an unexpected USB drop. */
  reconnecting: boolean;
  /** Current auto-reconnect attempt (1-5), 0 when not reconnecting. */
  reconnectAttempt: number;
  /** Drive View tab is open, so its six PIDs + driver PIDs are polled. */
  driveView: boolean;
  /** Gauges tab is open, so gauge slot PIDs are polled. */
  gaugesView: boolean;
  /** Target RPM while the Tests tab is holding idle with SCI 19, or null when idle hold is off. */
  idleHoldRpm: number | null;
  /** Last read-only memory byte from SCI 15, or null if none this connection. */
  memoryRead: { address: number; value: number } | null;
};

export const useScan = create<ScanState>(() => ({
  status: "idle",
  transport: "none",
  portLabel: "",
  live: false,
  logging: false,
  busy: false,
  lines: [],
  values: {},
  rate: null,
  errors: [],
  selected: [...STANDARD_PIDS],
  fastPids: [...DEFAULT_FAST_PIDS],
  gauges: [...WARMUP_PIDS, null, null],
  fresh: [],
  inverted: true,
  byteOrder: "auto",
  rows: [],
  o2: [],
  codes: null,
  showRaw: false,
  pcmTalking: false,
  pcmState: "off",
  pcmPartNumber: "",
  liveProblem: null,
  savedDrives: [],
  peaks: {},
  logColumns: [],
  logStartedAt: "",
  anomalies: [],
  loop: "unknown",
  speedHalf: true,
  wakeLockActive: false,
  bridgeVersion: "",
  readMisses: 0,
  reconnecting: false,
  reconnectAttempt: 0,
  driveView: false,
  gaugesView: false,
  idleHoldRpm: null,
  memoryRead: null,
}));

export const RECONNECT_ATTEMPTS = 5;
const RECONNECT_DELAYS_MS = [2000, 3000, 4000, 5000, 6000];
const DRIVE_VIEW_PIDS = [0x11, 0x05, 0x0a, 0x0e, 0x02, 0x24, 0x0b];
/** Gear / shift light / MPG inputs: RPM, speed, MAP, TPS, intake air temp. */
const DRIVER_PIDS = [0x11, 0x41, 0x0b, 0x07, 0x1b];
const MAX_LOG_ROWS = 8000;
const CHUNK_FLUSH_ROWS = 15;
const STANDBY_POLL_MS = 1000;

let link: Link | null = null;
let wantLive = false;
let polling = false;
let missStreak = 0;
let lineId = 1;
let logT0 = 0;
let logPids: number[] = [];
let stopActuator = false;
let closing = false;
let gate: Promise<void> = Promise.resolve();
let activePort: BytePort | null = null;
let logDriveId = "";
let logStartedAt = "";
let logTransport = "";
let liveRows: LogRow[] = [];
let savedRowCount = 0;
let savedChunkSeq = 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saveChain: Promise<void> = Promise.resolve();
let anomalyDetector = new AnomalyDetector();
let anomalyT0 = 0;
let o2Crossings: number[] = [];
let lastFreshCoolant: number | null = null;
let sawO2 = false;
/** Whether live polling was running when the USB link dropped (restored after auto-reconnect). */
let wantLiveBeforeDrop = false;
let reconnectCancelled = false;
let reconnectRunning = false;
let lastSerialPort: WebSerialPort | null = null;
let savedNibbleSwap = false;
let byteOrderConfirmed = false;
/** SCI 19 payload (rpm/8) while idle hold is active, or null. */
let idleHoldByte: number | null = null;

function columnNames(pids: number[]): string[] {
  return [
    ...pids.map((pid) => {
      const param = PARAMS.find((item) => item.pid === pid);
      if (!param) return hexByte(pid);
      return param.unit ? param.name + " (" + param.unit + ")" : param.name;
    }),
    "Gear",
    "Est MPG (mpg)",
  ];
}

async function refreshSavedDrives() {
  useScan.setState({ savedDrives: await listDrives() });
}

/** Flush only newly appended rows as a chunk to IndexedDB. Serialized so writes never overlap. */
function persistLog(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const state = useScan.getState();
  if (!logDriveId || !liveRows.length) return saveChain;
  if (liveRows.length <= savedRowCount) return saveChain;

  const newRows = liveRows.slice(savedRowCount);
  const totalCount = liveRows.length;
  const seq = savedChunkSeq++;
  const meta = {
    id: logDriveId,
    startedAt: logStartedAt,
    updatedAt: new Date().toISOString(),
    pids: [...logPids],
    columns: state.logColumns.length ? [...state.logColumns] : columnNames(logPids.length ? logPids : state.selected),
    transport: logTransport,
    rowCount: totalCount,
    ecuPartNumber: state.pcmPartNumber || undefined,
  };
  savedRowCount = totalCount;
  saveChain = saveChain.then(async () => {
    await appendDriveChunk(meta, seq, newRows);
    await refreshSavedDrives();
  });
  return saveChain;
}

function schedulePersist(rowCount: number) {
  if (rowCount - savedRowCount >= CHUNK_FLUSH_ROWS) {
    void persistLog();
    return;
  }
  if (!saveTimer) {
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void persistLog();
    }, 3000);
  }
}

if (typeof window !== "undefined") {
  const flush = () => {
    void persistLog();
  };
  window.addEventListener("pagehide", flush);
  window.addEventListener("beforeunload", flush);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flush();
  });
  void refreshSavedDrives();
}

function log(text: string, tone: Tone = "info") {
  const entry = { id: lineId++, text, tone };
  const lines = [...useScan.getState().lines, entry].slice(-120);
  useScan.setState({ lines });
}

type WakeLockSentinelLike = { released: boolean; release(): Promise<void>; addEventListener?: (t: string, l: () => void) => void };
let wakeLock: WakeLockSentinelLike | null = null;
let wakeLockPending = false;

async function acquireWakeLock() {
  if (typeof navigator === "undefined" || typeof document === "undefined") return;
  const api = (navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<WakeLockSentinelLike> } }).wakeLock;
  if (!api || wakeLockPending || (wakeLock && !wakeLock.released)) return;
  if (document.visibilityState !== "visible") return;
  wakeLockPending = true;
  try {
    const sentinel = await api.request("screen");
    if (!wantLive) {
      await sentinel.release().catch(() => {});
      return;
    }
    wakeLock = sentinel;
    useScan.setState({ wakeLockActive: true });
    sentinel.addEventListener?.("release", () => {
      if (wakeLock === sentinel) wakeLock = null;
      useScan.setState({ wakeLockActive: false });
    });
  } catch {
    useScan.setState({ wakeLockActive: false });
  } finally {
    wakeLockPending = false;
  }
}

function releaseWakeLock() {
  const sentinel = wakeLock;
  wakeLock = null;
  if (sentinel && !sentinel.released) void sentinel.release().catch(() => {});
  if (useScan.getState().wakeLockActive) useScan.setState({ wakeLockActive: false });
}

if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && wantLive) void acquireWakeLock();
  });
}

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const previous = gate;
  let release: () => void = () => {};
  gate = new Promise((resolve) => {
    release = resolve;
  });
  return previous.then(fn).finally(release);
}

async function closeCurrent() {
  wantLive = false;
  idleHoldByte = null;
  useScan.setState({ idleHoldRpm: null });
  releaseWakeLock();
  for (let i = 0; i < 80 && polling; i++) await sleep(40);
  await persistLog();
  activePort = null;
  byteOrderConfirmed = false;
  if (link) {
    const current = link;
    link = null;
    try {
      await current.close();
    } catch {
      // already gone
    }
  }
}

async function pauseLive() {
  const was = wantLive;
  wantLive = false;
  useScan.setState({ busy: true });
  for (let i = 0; i < 80 && polling; i++) await sleep(40);
  return was;
}

async function resumeLive(was: boolean) {
  if (closing || !was || !link) {
    if (!wantLive) releaseWakeLock();
    useScan.setState({ busy: false, live: Boolean(wantLive && link) });
    return;
  }
  wantLive = true;
  missStreak = 0;
  useScan.setState({ busy: false, live: true });
  void acquireWakeLock();
  void runPoll();
}

function numVal(value: number | string | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

let driverRatioFresh = true;

function updateDriverFromValues(values: Record<number, number | string>, online: boolean) {
  const speedHalf = useScan.getState().speedHalf;
  const rawSpeed = numVal(values[0x41]);
  tickDriver({
    rpm: online ? numVal(values[0x11]) : null,
    mph: online && rawSpeed !== null ? (speedHalf ? rawSpeed / 2 : rawSpeed) : null,
    map: online ? numVal(values[0x0b]) : null,
    tps: online ? numVal(values[0x07]) : null,
    iat: online ? numVal(values[0x1b]) : null,
    live: online,
    ratioFresh: online ? driverRatioFresh : false,
  });
}

/** Probe whether the PCM is responding (battery voltage 9-16.5 V). Never corrupts byte-order detection. */
async function probePcm(current: Link): Promise<{ swap: boolean; volts: number } | null> {
  const { byteOrder } = useScan.getState();
  if (byteOrder === "auto" && !byteOrderConfirmed) {
    const found = await current.detectByteOrder();
    if (!found) return null;
    byteOrderConfirmed = true;
    return found;
  }
  if (byteOrder !== "auto") {
    current.nibbleSwap = byteOrder === "swap";
  }
  try {
    const voltage = await current.readParam(0x0a);
    if (typeof voltage === "number" && voltage >= 9 && voltage <= 16.5) {
      byteOrderConfirmed = true;
      return { swap: current.nibbleSwap, volts: voltage };
    }
  } catch (error) {
    if (!(error instanceof LinkError)) throw error;
  }
  return null;
}

/** Called once when the PCM transitions from silent/waiting to online. */
async function onPcmWakeup(current: Link, found: { swap: boolean; volts: number }, initial: boolean) {
  log(
    initial
      ? `PCM is talking. Battery ${found.volts.toFixed(2)} V, byte order: ${found.swap ? "nibble-swapped" : "normal"}`
      : `PCM is answering again. Battery ${found.volts.toFixed(2)} V, byte order: ${found.swap ? "nibble-swapped" : "normal"}`,
  );

  // Read engine computer part number ($8002-$8005) once per connection if not already known.
  let partNumber = useScan.getState().pcmPartNumber;
  if (!partNumber) {
    const readPn = await current.readPartNumber();
    if (readPn) {
      partNumber = readPn;
      log(`ECU part number: ${partNumber}`);
    }
  }

  useScan.setState({
    pcmTalking: true,
    pcmState: "online",
    pcmPartNumber: partNumber,
    liveProblem: null,
  });

  // Auto-start logging on serial when PCM first wakes up (if not already recording).
  const state = useScan.getState();
  if (!state.logging && state.transport === "serial") {
    startLog(true);
  }

  // Read fault codes on first wakeup of this session.
  if (!useScan.getState().codes && link === current && !closing) {
    try {
      await readCodesInner();
    } catch (error) {
      log(error instanceof Error ? error.message : String(error), "bad");
    }
  }
}

async function sleepInterruptible(ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end && wantLive && link && !closing) {
    await sleep(Math.min(100, Math.max(10, end - Date.now())));
  }
}

async function runPoll() {
  if (polling) return;
  polling = true;
  try {
    while (wantLive && link) {
      if (!useScan.getState().pcmTalking) {
        await standbyOnce();
      } else {
        await pollOnce();
      }
    }
  } catch (error) {
    wantLiveBeforeDrop = wantLive;
    wantLive = false;
    releaseWakeLock();
    const reason = activePort?.failure?.();
    if (!closing && useScan.getState().transport === "serial") {
      polling = false;
      void beginReconnect(reason ?? (error instanceof Error ? error.message : String(error)), wantLiveBeforeDrop);
      return;
    }
    const text = reason
      ? "Live data stopped: " + reason + " Your log is kept and saved in this browser."
      : "Live data stopped: " + (error instanceof Error ? error.message : String(error)) + ". Your log is kept.";
    useScan.setState({ live: false, logging: false, liveProblem: text });
    log(text, "bad");
    await persistLog();
  } finally {
    polling = false;
  }
}

/** Quietly check for PCM wakeup while Nano is connected with key OFF or on the bench. */
async function standbyOnce() {
  const current = link;
  if (!current) return;

  const portProblem = activePort?.failure?.();
  if (portProblem) {
    throw new Error(portProblem);
  }

  const found = await probePcm(current);
  if (!wantLive || link !== current) return;

  const afterProblem = activePort?.failure?.();
  if (afterProblem) {
    throw new Error(afterProblem);
  }

  if (found) {
    missStreak = 0;
    await onPcmWakeup(current, found, false);
    return;
  }

  await sleepInterruptible(STANDBY_POLL_MS);
}

let slowCursor = 0;
let lastO2Side: boolean | null = null;

/** Determine which PIDs need polling for the currently active view. */
export function activePidsForState(state: Pick<ScanState, "selected" | "gauges" | "driveView" | "gaugesView">): number[] {
  if (state.driveView) {
    return [...new Set([...DRIVE_VIEW_PIDS, ...DRIVER_PIDS])];
  }
  if (state.gaugesView) {
    return [...new Set([...state.selected, ...state.gauges.filter((pid): pid is number => pid !== null)])];
  }
  return [...state.selected];
}

/** Split active PIDs into fast (every cycle) and slow (1 per cycle round-robin). */
export function planPollCycle(pids: number[], fastPids: number[], cursor: number): { asked: number[]; nextCursor: number } {
  if (!pids.length) return { asked: [], nextCursor: cursor };
  const fastSet = new Set(fastPids);
  const fast = pids.filter((pid) => fastSet.has(pid));
  const slow = pids.filter((pid) => !fastSet.has(pid));
  if (!fast.length) {
    // All selected PIDs are marked slow: poll them all so the user still gets updates.
    return { asked: [...pids], nextCursor: cursor };
  }
  const asked = [...fast];
  let nextCursor = cursor;
  if (slow.length) {
    asked.push(slow[cursor % slow.length]);
    nextCursor = cursor + 1;
  }
  return { asked, nextCursor };
}

async function pollOnce() {
  const current = link;
  if (!current) return;
  if (idleHoldByte !== null) {
    try {
      await current.holdIdle(idleHoldByte);
    } catch (error) {
      idleHoldByte = null;
      useScan.setState({ idleHoldRpm: null });
      log(error instanceof Error ? error.message : String(error), "bad");
    }
  }
  const stateNow = useScan.getState();
  const pids = activePidsForState(stateNow);
  if (!pids.length) {
    await sleep(300);
    return;
  }
  const fastForCycle = stateNow.driveView
    ? [...new Set([...stateNow.fastPids, 0x11, 0x41])]
    : stateNow.fastPids;
  const plan = planPollCycle(pids, fastForCycle, slowCursor);
  let asked = plan.asked;
  slowCursor = plan.nextCursor;
  if (asked.includes(0x11) && asked.includes(0x41)) {
    const rest = asked.filter((pid) => pid !== 0x11 && pid !== 0x41);
    asked = [0x11, 0x41, ...rest];
    // Drive View only: read the aligned pair again at the end of the cycle.
    if (stateNow.driveView) asked = [...asked, 0x11, 0x41];
  }

  const start = performance.now();
  const decoded: Record<number, number | string> = {};
  const errors: string[] = [];
  const peaks: Record<number, Peak> = { ...stateNow.peaks };
  let peaksChanged = false;
  let missesDelta = 0;
  const o2Added: number[] = [];
  const now = performance.now();
  const sample: Sample = { t: (now - anomalyT0) / 1000, time: new Date().toISOString(), fresh: {} };
  const sampleKey: Record<number, keyof Sample["fresh"]> = {
    0x11: "rpm",
    0x05: "coolant",
    0x07: "tps",
    0x02: "o2",
    0x0a: "battery",
    0x0e: "ltft",
    0x0d: "idleAdapt",
  };

  // Poll all PIDs in this cycle without triggering intermediate React redraws.
  for (const pid of asked) {
    if (!wantLive || link !== current) return;
    try {
      const val = await current.readParam(pid);
      decoded[pid] = val;
      if (typeof val === "number") {
        if (pid === 0x02) o2Added.push(val);
        const peak = peaks[pid];
        peaks[pid] = peak ? { min: Math.min(peak.min, val), max: Math.max(peak.max, val) } : { min: val, max: val };
        peaksChanged = true;
        const key = sampleKey[pid];
        if (key) sample.fresh[key] = val;
        if (pid === 0x05) lastFreshCoolant = val;
        if (pid === 0x02) {
          sawO2 = true;
          const side = val >= 0.45;
          if (lastO2Side !== null && side !== lastO2Side) o2Crossings.push(now);
          lastO2Side = side;
        }
      }
    } catch (error) {
      const name = PARAMS.find((param) => param.pid === pid)?.name ?? hexByte(pid);
      errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
      missesDelta += 1;
      if (activePort?.failure?.()) break;
    }
  }
  if (!wantLive || link !== current) return;

  const portProblem = activePort?.failure?.();
  if (portProblem && !closing && useScan.getState().transport === "serial") {
    wantLiveBeforeDrop = wantLive;
    wantLive = false;
    releaseWakeLock();
    void beginReconnect(portProblem, wantLiveBeforeDrop);
    return;
  }
  if (portProblem) {
    wantLive = false;
    const text =
      "Live data stopped: " +
      portProblem +
      " Your log is kept and saved in this browser. Plug the Nano back in, press Disconnect, then Connect Nano.";
    useScan.setState({ live: false, logging: false, liveProblem: text });
    log(text, "bad");
    await persistLog();
    return;
  }

  // Handle complete PCM silence (e.g. key turned OFF during a session) without disconnecting or spamming.
  if (errors.length === asked.length) {
    missStreak += 1;
    if (missStreak >= 3) {
      log("PCM stopped answering (key OFF?). Nano is still connected — waiting for PCM...");
      updateDriverFromValues({}, false);
      useScan.setState({
        pcmTalking: false,
        pcmState: "waiting",
        values: {},
        fresh: [],
        rate: null,
        o2: [],
        loop: "unknown",
        errors: [],
        liveProblem: null,
      });
      missStreak = 0;
      await persistLog();
    } else if (missesDelta > 0) {
      useScan.setState({ readMisses: useScan.getState().readMisses + missesDelta, errors });
    }
    return;
  }

  missStreak = 0;
  const elapsed = performance.now() - start;
  const latest = useScan.getState();
  const previous = latest.values;
  const values: Record<number, number | string> = { ...previous };
  for (const pid of pids) {
    if (pid in decoded) values[pid] = decoded[pid];
  }

  // Update gear / shift / MPG readout synchronously so log rows get fresh Gear & Est MPG.
  driverRatioFresh = 0x11 in decoded && 0x41 in decoded;
  updateDriverFromValues(values, true);
  const driverReadout = useDriver.getState().readout;

  const patch: Partial<ScanState> = {
    values,
    fresh: Object.keys(decoded).map(Number),
    rate: elapsed > 0 ? (Object.keys(decoded).length * 1000) / elapsed : 0,
    errors,
  };
  if (missesDelta > 0) patch.readMisses = latest.readMisses + missesDelta;
  if (o2Added.length) patch.o2 = [...latest.o2, ...o2Added].slice(-48);

  let appendedRow = false;
  if (latest.logging && Object.keys(decoded).length) {
    const columns = logPids.length ? logPids : pids;
    const pidCells = columns.map((pid) => {
      const value = pid in decoded ? decoded[pid] : previous[pid];
      if (value === undefined) return "";
      const text = present(pid, value).primary;
      return pid in decoded ? text : `${text} (held)`;
    });
    const gearCell = driverReadout.hasData ? driverReadout.gear : "";
    const mpgCell =
      driverReadout.hasData && driverReadout.instantMpg !== null
        ? formatMpg(driverReadout.instantMpg, driverReadout.decel)
        : "";
    const row: LogRow = {
      t: new Date().toISOString(),
      elapsed: (performance.now() - logT0) / 1000,
      cells: [...pidCells, gearCell, mpgCell],
    };
    liveRows.push(row);
    appendedRow = true;
    patch.rows = liveRows.slice();
    if (liveRows.length >= MAX_LOG_ROWS) {
      patch.logging = false;
      log(`Log stopped at ${MAX_LOG_ROWS} rows. Download the CSV.`);
    }
  }
  if (peaksChanged) patch.peaks = peaks;
  const found = anomalyDetector.push(sample);
  if (found.length) patch.anomalies = [...latest.anomalies, ...found].slice(-200);
  o2Crossings = o2Crossings.filter((at) => now - at <= 15000);
  if (sawO2) {
    const warm = lastFreshCoolant === null || lastFreshCoolant >= 120;
    patch.loop = o2Crossings.length > 0 && warm ? "closed" : "open";
  }

  // Single state update (redraw) per cycle.
  useScan.setState(patch);
  if (appendedRow) schedulePersist(liveRows.length);
}

async function readCodesInner() {
  if (!link) return;
  const report = await link.readCodes();
  const items = report.codes.map((code) => ({ code, text: describeCode(code) }));
  useScan.setState({ codes: { raw: hexs(report.raw), ok: report.ok, items } });
  log(`Fault code response: ${hexs(report.raw)} (checksum ${report.ok ? "OK" : "BAD"})`);
  if (!items.length) log("No stored fault codes.");
  for (const item of items) log(`CODE ${hexByte(item.code)}: ${item.text}`);
}

async function fail(error: unknown) {
  await closeCurrent();
  wantLive = false;
  updateDriverFromValues({}, false);
  useScan.setState({
    status: "idle",
    transport: "none",
    portLabel: "",
    live: false,
    busy: false,
    pcmTalking: false,
    pcmState: "off",
    pcmPartNumber: "",
    rate: null,
  });
  log(error instanceof Error ? error.message : String(error), "bad");
}

async function bringUp(
  port: BytePort,
  transport: "demo" | "serial",
  label: string,
  pulse?: () => Promise<boolean | void>,
) {
  const hadRows = useScan.getState().rows.length > 0;
  await closeCurrent();
  activePort = port;
  liveRows = [];
  savedRowCount = 0;
  savedChunkSeq = 0;
  byteOrderConfirmed = false;
  updateDriverFromValues({}, false);
  useScan.setState({
    status: "connecting",
    transport,
    portLabel: label,
    values: {},
    rate: null,
    codes: null,
    o2: [],
    errors: [],
    pcmTalking: false,
    pcmState: "off",
    pcmPartNumber: "",
    live: false,
    logging: false,
    rows: [],
    busy: false,
    liveProblem: null,
    peaks: {},
    anomalies: [],
    idleHoldRpm: null,
    memoryRead: null,
    loop: "unknown",
    readMisses: 0,
    bridgeVersion: "",
    reconnecting: false,
    reconnectAttempt: 0,
  });
  if (port instanceof WebSerialPort) lastSerialPort = port;
  anomalyDetector = new AnomalyDetector();
  anomalyT0 = performance.now();
  o2Crossings = [];
  lastO2Side = null;
  lastFreshCoolant = null;
  sawO2 = false;
  if (hadRows)
    log(
      "Previous log cleared from the screen. If it was recorded, it is still saved in this browser: use Download saved log.",
    );
  const { inverted } = useScan.getState();
  link = await Link.open(port, {
    inverted,
    onInfo: (text) => log(text),
    onRaw: (text) => {
      if (useScan.getState().showRaw) log(text);
    },
    pulseDtr: pulse,
  });

  const version = transport === "demo" ? "Demo" : link.bridgeVersion || "XJBRIDGE";
  useScan.setState({
    status: "ready",
    bridgeVersion: version,
    pcmTalking: false,
    pcmState: "waiting",
  });

  const found = await probePcm(link);
  if (!link || closing) return;

  const portProblem = activePort?.failure?.();
  if (portProblem) {
    if (transport === "serial") {
      void beginReconnect(portProblem, true);
      return;
    }
    throw new Error(portProblem);
  }

  if (found) {
    await onPcmWakeup(link, found, true);
  } else {
    log(`Nano connected (${version}). Waiting for PCM (key ON or connect to Jeep)...`);
  }

  if (!link || closing) return;
  wantLive = true;
  missStreak = 0;
  useScan.setState({ live: true });
  void acquireWakeLock();
  void runPoll();
}

/**
 * Unexpected USB drop while connected to the Nano: keep the session and log, and try to
 * reopen the already-permitted port up to 5 times with backoff. Never runs on manual Disconnect.
 */
async function beginReconnect(reason: string, resumeLive: boolean) {
  if (reconnectRunning || closing) return;
  reconnectRunning = true;
  reconnectCancelled = false;
  const wasLogging = useScan.getState().logging;
  await persistLog();
  // Drop the dead link without touching rows, logging choice, peaks or anomalies.
  if (link) {
    savedNibbleSwap = link.nibbleSwap;
    const current = link;
    link = null;
    try {
      await current.close();
    } catch {
      // already gone
    }
  }
  activePort = null;
  updateDriverFromValues({}, false);
  log("USB link lost: " + reason + " Trying to reconnect to the Nano automatically.", "bad");
  useScan.setState({
    reconnecting: true,
    reconnectAttempt: 0,
    live: false,
    busy: true,
    rate: null,
    pcmTalking: false,
    pcmState: "waiting",
    values: {},
    fresh: [],
  });

  let ok = false;
  for (let attempt = 1; attempt <= RECONNECT_ATTEMPTS && !reconnectCancelled && !closing; attempt++) {
    useScan.setState({ reconnectAttempt: attempt });
    const until = Date.now() + RECONNECT_DELAYS_MS[attempt - 1];
    while (Date.now() < until && !reconnectCancelled && !closing) await sleep(100);
    if (reconnectCancelled || closing) break;
    let port: WebSerialPort | null = null;
    try {
      port = await WebSerialPort.reopenKnown(lastSerialPort);
      const { inverted } = useScan.getState();
      const fresh = await Link.open(port, {
        inverted,
        onInfo: (text) => log(text),
        onRaw: (text) => {
          if (useScan.getState().showRaw) log(text);
        },
        pulseDtr: () => port!.pulseDtr(),
      });
      fresh.nibbleSwap = savedNibbleSwap;
      if (reconnectCancelled || closing) {
        try {
          await fresh.close();
        } catch {
          // ignore
        }
        break;
      }
      link = fresh;
      activePort = port;
      lastSerialPort = port;
      useScan.setState({ bridgeVersion: fresh.bridgeVersion || "XJBRIDGE" });
      ok = true;
      break;
    } catch (error) {
      log(
        `Reconnect attempt ${attempt}/${RECONNECT_ATTEMPTS} failed: ${error instanceof Error ? error.message : String(error)}`,
        "bad",
      );
      if (port) {
        try {
          await port.close();
        } catch {
          // ignore
        }
      }
    }
  }

  reconnectRunning = false;
  if (closing) {
    useScan.setState({ reconnecting: false, reconnectAttempt: 0 });
    return;
  }
  if (ok && link) {
    log("Reconnected to the Nano." + (wasLogging ? " Continuing the same log." : ""));
    useScan.setState({ reconnecting: false, reconnectAttempt: 0, busy: false, liveProblem: null, status: "ready" });
    if (resumeLive) {
      wantLive = true;
      missStreak = 0;
      useScan.setState({ live: true });
      void acquireWakeLock();
      void runPoll();
    }
    return;
  }
  const text = reconnectCancelled
    ? "Reconnect cancelled. Your log is kept and saved in this browser. Plug the Nano back in and press Connect Nano."
    : "Could not reconnect to the Nano after 5 attempts. Your log is kept and saved in this browser. Plug the Nano back in, then press Connect Nano.";
  await persistLog();
  useScan.setState({
    reconnecting: false,
    reconnectAttempt: 0,
    status: "idle",
    transport: "none",
    portLabel: "",
    live: false,
    busy: false,
    logging: false,
    pcmTalking: false,
    pcmState: "off",
    pcmPartNumber: "",
    rate: null,
    bridgeVersion: "",
    liveProblem: text,
  });
  log(text, "bad");
}

export function cancelReconnect() {
  reconnectCancelled = true;
}

export function setDriveView(active: boolean) {
  useScan.setState({ driveView: active });
}

export function setGaugesView(active: boolean) {
  useScan.setState({ gaugesView: active });
}

export function setInverted(inverted: boolean) {
  if (useScan.getState().status !== "idle") return;
  useScan.setState({ inverted });
}

export function setByteOrder(byteOrder: ByteOrder) {
  if (useScan.getState().status !== "idle") return;
  useScan.setState({ byteOrder });
}

export function togglePid(pid: number) {
  const selected = new Set(useScan.getState().selected);
  if (selected.has(pid)) selected.delete(pid);
  else selected.add(pid);
  useScan.setState({ selected: PARAMS.filter((param) => selected.has(param.pid)).map((param) => param.pid) });
}

export function toggleFastPid(pid: number) {
  const fast = new Set(useScan.getState().fastPids);
  if (fast.has(pid)) fast.delete(pid);
  else fast.add(pid);
  const next = PARAMS.filter((param) => fast.has(param.pid)).map((param) => param.pid);
  useScan.setState({ fastPids: next });
  try {
    localStorage.setItem(FAST_PIDS_KEY, JSON.stringify(next));
  } catch {
    // storage unavailable
  }
}

export function setFastPids(pids: number[]) {
  const wanted = new Set(pids);
  const next = PARAMS.filter((param) => wanted.has(param.pid)).map((param) => param.pid);
  useScan.setState({ fastPids: next });
  try {
    localStorage.setItem(FAST_PIDS_KEY, JSON.stringify(next));
  } catch {
    // storage unavailable
  }
}

export function setGauge(index: number, pid: number | null) {
  const gauges = [...useScan.getState().gauges];
  if (index < 0 || index >= gauges.length) return;
  if (pid !== null && gauges.some((slot, slotIndex) => slot === pid && slotIndex !== index)) return;
  gauges[index] = pid;
  useScan.setState({ gauges });
}

export function setWarmupGauges() {
  useScan.setState({ gauges: [...DEFAULT_GAUGES] });
}

function fillSlots(pids: number[]): (number | null)[] {
  const slots: (number | null)[] = pids.slice(0, GAUGE_SLOTS);
  while (slots.length < GAUGE_SLOTS) slots.push(null);
  return slots;
}

/** One-click gauge presets: Charging, Fuel Trim, or the defaults. */
export function applyGaugePreset(preset: GaugePreset) {
  if (preset === "charging") {
    selectPids(CHARGING_PIDS);
    useScan.setState({ gauges: fillSlots(CHARGING_PIDS) });
  } else if (preset === "fuel") {
    selectPids(FUEL_TRIM_PIDS);
    useScan.setState({ gauges: fillSlots(FUEL_TRIM_PIDS) });
  } else {
    selectPids(STANDARD_PIDS);
    useScan.setState({ gauges: [...DEFAULT_GAUGES] });
  }
}

export function resetPeaks() {
  useScan.setState({ peaks: {} });
}

export function setSpeedHalf(speedHalf: boolean) {
  useScan.setState({ speedHalf });
  try {
    localStorage.setItem(SPEED_HALF_KEY, speedHalf ? "on" : "off");
  } catch {
    // storage unavailable
  }
}

export function clearAnomalies() {
  useScan.setState({ anomalies: [] });
}

if (typeof window !== "undefined") {
  useScan.setState({ speedHalf: readSpeedHalf(), fastPids: readFastPids() });
}

export function selectPids(pids: number[]) {
  const wanted = new Set(pids);
  const next = PARAMS.filter((param) => wanted.has(param.pid)).map((param) => param.pid);
  // If selecting a single PID (like O2 only), ensure it is in fastPids so it runs at full speed.
  if (next.length === 1 && !useScan.getState().fastPids.includes(next[0])) {
    setFastPids([...useScan.getState().fastPids, next[0]]);
  }
  useScan.setState({ selected: next });
}

export function setShowRaw(showRaw: boolean) {
  useScan.setState({ showRaw });
}

export function clearLines() {
  useScan.setState({ lines: [] });
}

/** Connect to any BytePort (used by Demo, WebSerial, and automated bridge tests). */
export function connectPort(
  port: BytePort,
  transport: "demo" | "serial",
  label: string,
  pulse?: () => Promise<boolean | void>,
) {
  return enqueue(async () => {
    try {
      await bringUp(port, transport, label, pulse);
    } catch (error) {
      await fail(error);
    }
  });
}

export function connectDemo() {
  return enqueue(async () => {
    try {
      log("Opening a simulated 1994 4.0 at idle. This is not your Jeep.");
      await bringUp(new DemoPort(), "demo", "Demo Jeep");
    } catch (error) {
      await fail(error);
    }
  });
}

export async function connectSerial(pick = false) {
  let opened: WebSerialPort | null = null;
  try {
    opened = await WebSerialPort.request(pick);
  } catch (error) {
    const name = error instanceof DOMException ? error.name : "";
    if (name === "NotFoundError") {
      log("No port chosen.");
      return;
    }
    if (name === "SecurityError" || name === "NotAllowedError") {
      log(
        "The browser blocked the serial port. Open this app in its own Chrome window, not inside another page. Safari cannot do this.",
        "bad",
      );
      return;
    }
    log(error instanceof Error ? error.message : String(error), "bad");
    return;
  }
  const port = opened;
  return enqueue(async () => {
    try {
      log(`Opening ${port.label}. Close Arduino's Serial Monitor if the port is busy.`);
      await bringUp(port, "serial", port.label, () => port.pulseDtr());
    } catch (error) {
      await fail(error);
    }
  });
}

export function disconnect() {
  closing = true;
  reconnectCancelled = true;
  stopActuator = true;
  wantLive = false;
  releaseWakeLock();
  return enqueue(async () => {
    try {
      await closeCurrent();
      updateDriverFromValues({}, false);
      useScan.setState({
        status: "idle",
        transport: "none",
        portLabel: "",
        live: false,
        busy: false,
        logging: false,
        pcmTalking: false,
        pcmState: "off",
        pcmPartNumber: "",
        rate: null,
        liveProblem: null,
        bridgeVersion: "",
        reconnecting: false,
        reconnectAttempt: 0,
        idleHoldRpm: null,
        memoryRead: null,
      });
      idleHoldByte = null;
      await persistLog();
      log("Disconnected. A log you already captured is still here, and saved logs stay in this browser.");
    } finally {
      closing = false;
    }
  });
}

export function toggleLive() {
  if (useScan.getState().busy || useScan.getState().status !== "ready" || !link) return;
  if (wantLive) {
    wantLive = false;
    idleHoldByte = null;
    releaseWakeLock();
    useScan.setState({ live: false, idleHoldRpm: null });
    return;
  }
  wantLive = true;
  missStreak = 0;
  useScan.setState({ live: true, liveProblem: null });
  void acquireWakeLock();
  void runPoll();
}

function startLog(auto: boolean) {
  const state = useScan.getState();
  void persistLog();
  logPids = [...state.selected];
  const cols = columnNames(logPids);
  logT0 = performance.now();
  logStartedAt = new Date().toISOString();
  logDriveId = logStartedAt + "-" + Math.random().toString(36).slice(2, 8);
  logTransport = state.transport;
  liveRows = [];
  savedRowCount = 0;
  savedChunkSeq = 0;
  useScan.setState({ logging: true, rows: [], logColumns: cols, logStartedAt });
  log(
    auto
      ? "Recording this drive automatically. It is saved in this browser as it goes."
      : "Logging. Saved in this browser as it goes, and nothing is sent anywhere.",
  );
  void pruneDrives();
}

export function toggleLogging() {
  const state = useScan.getState();
  if (state.status !== "ready") return;
  if (state.logging) {
    useScan.setState({ logging: false });
    log(`Logging paused, ${state.rows.length} rows. Download the CSV before you close the page.`);
    void persistLog();
    return;
  }
  startLog(false);
}

export function downloadCsv() {
  const state = useScan.getState();
  const cols = state.logColumns.length ? state.logColumns : columnNames(logPids.length ? logPids : state.selected);
  const csv = driveToCsv({
    columns: cols,
    rows: state.rows,
    ecuPartNumber: state.pcmPartNumber || undefined,
  });
  void persistLog();
  saveText(csv, "xj_" + new Date().toISOString().replaceAll(/[:.]/g, "-") + ".csv");
}

function saveText(csv: string, filename: string) {
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export function readCodes() {
  return enqueue(async () => {
    if (!link) {
      log("Connect first.", "bad");
      return;
    }
    const was = await pauseLive();
    try {
      await readCodesInner();
    } catch (error) {
      log(error instanceof Error ? error.message : String(error), "bad");
    } finally {
      await resumeLive(was);
    }
  });
}

export function eraseCodes() {
  return enqueue(async () => {
    if (!link) {
      log("Connect first.", "bad");
      return;
    }
    const was = await pauseLive();
    try {
      const reply = await link.eraseCodes();
      log(`Erase response: ${reply.length ? hexs(reply) : "nothing"}`);
      log("Stored codes are cleared. On a real Jeep this also puts learned fuel trim back to neutral.");
      await readCodesInner();
    } catch (error) {
      log(error instanceof Error ? error.message : String(error), "bad");
    } finally {
      await resumeLive(was);
    }
  });
}

/** Reset learned fuel trim without erasing stored fault codes. SCI 23 02. */
export function resetFuelTrim() {
  return enqueue(async () => {
    if (!link) {
      log("Connect first.", "bad");
      return;
    }
    const was = await pauseLive();
    try {
      const reply = await link.resetFuelTrim();
      log(`Fuel trim reset response: ${reply.length ? hexs(reply) : "nothing"}`);
      if (reply.includes(0xf0)) {
        log("Learned fuel trim is back to neutral (128). Stored fault codes were left alone. The engine relearns on the next drive.");
      } else {
        log("The computer did not answer F0. Trim may not have reset.", "bad");
      }
    } catch (error) {
      log(error instanceof Error ? error.message : String(error), "bad");
    } finally {
      await resumeLive(was);
    }
  });
}

/** Read one read-only PCM memory byte. SCI 15 <hi> <lo>. */
export function readMemoryAddress(address: number) {
  return enqueue(async () => {
    if (!link) {
      log("Connect first.", "bad");
      return;
    }
    if (!Number.isInteger(address) || address < 0 || address > 0xffff) {
      log("Memory address must be a 16-bit hex value, like 8002.", "bad");
      return;
    }
    const was = await pauseLive();
    try {
      const value = await link.readMemoryByte(address);
      useScan.setState({ memoryRead: { address, value } });
      log(`Memory $${hexByte((address >> 8) & 0xff)}${hexByte(address & 0xff)} = ${hexByte(value)}`);
    } catch (error) {
      log(error instanceof Error ? error.message : String(error), "bad");
    } finally {
      await resumeLive(was);
    }
  });
}

/**
 * Hold idle at the requested RPM. Park only. The poll loop resends SCI 19 about twice a second.
 * Stopping live, disconnecting, or Stop idle hold lets the computer return to its own idle.
 */
export function startIdleHold(rpm: number) {
  return enqueue(async () => {
    if (!link) {
      log("Connect first.", "bad");
      return;
    }
    const target = Math.round(rpm);
    if (!Number.isFinite(target) || target < 400 || target > 2000) {
      log("Idle hold RPM must be between 400 and 2000.", "bad");
      return;
    }
    idleHoldByte = Math.min(255, Math.round(target / 8));
    const held = idleHoldByte * 8;
    useScan.setState({ idleHoldRpm: held });
    log(`Holding idle near ${held} rpm. Park only. The page resends the request while live data is running.`);
    if (!wantLive) {
      wantLive = true;
      missStreak = 0;
      useScan.setState({ live: true, liveProblem: null });
      void acquireWakeLock();
      void runPoll();
    }
  });
}

export function stopIdleHold() {
  if (idleHoldByte === null && useScan.getState().idleHoldRpm === null) return;
  idleHoldByte = null;
  useScan.setState({ idleHoldRpm: null });
  log("Idle hold stopped. The computer returns to its own idle.");
}

export function requestActuatorStop() {
  stopActuator = true;
}

export function runActuator(id: number, seconds: number, force: boolean) {
  return enqueue(async () => {
    if (!link) {
      log("Connect first.", "bad");
      return;
    }
    const spec = ACTUATORS.find((item) => item.id === id);
    const name = spec?.name ?? "unknown test";
    stopActuator = false;
    const was = await pauseLive();
    try {
      const rpm = await link.readParam(0x11);
      if (typeof rpm === "number" && rpm > 0 && !force) {
        log(
          `Engine is running (${rpm} rpm). Actuator tests are for key on, engine off. Check the box only if you know this one is safe with the engine running.`,
          "bad",
        );
        return;
      }
      log(`Starting ${name} for ${Math.round(seconds)} s. ${spec?.caution ?? ""}`);
      const reply = await link.rawSend([0x13, id]);
      log(`PCM replied: ${reply.length ? hexs(reply) : "nothing"}`);
      const end = Date.now() + seconds * 1000;
      while (Date.now() < end && !stopActuator && link) {
        const extra = await link.collect(200, 50);
        if (extra.length) log(`PCM: ${hexs(extra)}`);
      }
    } catch (error) {
      log(error instanceof LinkError || error instanceof Error ? error.message : String(error), "bad");
    } finally {
      try {
        if (link) {
          const stop = await link.rawSend([0x13, 0x00]);
          log(`Stopping: PCM replied ${stop.length ? hexs(stop) : "nothing"}`);
        }
      } catch (error) {
        log(error instanceof Error ? error.message : String(error), "bad");
      }
      await resumeLive(was);
    }
  });
}

export function sendRaw(text: string) {
  return enqueue(async () => {
    const parts = text.trim().split(/\s+/).filter(Boolean);
    if (!parts.length) {
      log("Enter hex bytes, like 14 0A.", "bad");
      return;
    }
    const bytes: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-fA-F]{1,2}$/.test(part)) {
        log(`Not a hex byte: ${part}`, "bad");
        return;
      }
      bytes.push(Number.parseInt(part, 16));
    }
    if (!link) {
      log("Connect first.", "bad");
      return;
    }
    const was = await pauseLive();
    try {
      const got = await link.rawSend(bytes);
      log(`Sent ${hexs(bytes)} -> ${got.length ? hexs(got) : "nothing"}`);
    } catch (error) {
      log(error instanceof Error ? error.message : String(error), "bad");
    } finally {
      await resumeLive(was);
    }
  });
}

/** Download a drive saved in this browser (defaults to the newest). */
export async function downloadSavedDrive(id?: string) {
  await persistLog();
  const list = await listDrives();
  const target = id ?? list[0]?.id;
  const drive = target ? await loadDrive(target) : null;
  if (!drive || !drive.rows.length) {
    log("No saved log in this browser yet.", "bad");
    return;
  }
  const stamp = drive.startedAt.replaceAll(/[:.]/g, "-");
  saveText(driveToCsv(drive), "xj_saved_" + stamp + ".csv");
  log("Downloaded saved log from " + new Date(drive.startedAt).toLocaleString() + " (" + drive.rows.length + " rows).");
}

/** Put a saved drive back on screen so its rows show in the CSV count. */
export async function recoverSavedDrive(id?: string) {
  const list = await listDrives();
  const target = id ?? list[0]?.id;
  const drive = target ? await loadDrive(target) : null;
  if (!drive || !drive.rows.length) {
    log("No saved log in this browser yet.", "bad");
    return;
  }
  if (useScan.getState().logging) {
    log("Stop the current log before recovering an older one, or just download the saved log.", "bad");
    return;
  }
  await persistLog();
  logPids = [...drive.pids];
  logDriveId = drive.id;
  logStartedAt = drive.startedAt;
  logTransport = drive.transport;
  liveRows = [...drive.rows];
  savedRowCount = drive.rows.length;
  savedChunkSeq = 1;
  useScan.setState({
    logColumns: [...drive.columns],
    logStartedAt: drive.startedAt,
    rows: drive.rows,
    ...(drive.ecuPartNumber && useScan.getState().status === "idle" ? { pcmPartNumber: drive.ecuPartNumber } : {}),
  });
  log(
    "Recovered saved log from " +
      new Date(drive.startedAt).toLocaleString() +
      " (" +
      drive.rows.length +
      " rows). Press CSV to download it.",
  );
}

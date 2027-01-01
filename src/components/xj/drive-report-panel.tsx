import { useEffect, useMemo, useRef, useState } from "react";
import { Upload } from "lucide-react";
import {
  analyzeDrive,
  compareReports,
  driveFromRows,
  fmt,
  fmtDuration,
  fmtTrim,
  parseDriveCsv,
  type Anomaly,
  type ChannelKey,
  type DriveData,
  type DriveReport,
  type Series,
  type VerdictLevel,
} from "@/lib/xj/drive-analysis";
import { loadDrive } from "@/lib/xj/log-store";
import { useScan } from "@/lib/xj/session";

type Source =
  | { kind: "session" }
  | { kind: "saved"; id: string }
  | { kind: "upload"; key: string };

type Loaded = { data: DriveData | null; error: string | null };

const LEVEL_STYLE: Record<VerdictLevel, string> = {
  good: "border-emerald-500/70 bg-emerald-500/15 text-emerald-300",
  watch: "border-amber-400/70 bg-amber-400/15 text-amber-300",
  issue: "border-red-500/70 bg-red-500/15 text-red-300",
  info: "border-line bg-raised text-muted",
};
const LEVEL_TEXT: Record<VerdictLevel, string> = { good: "Good", watch: "Watch", issue: "Issue", info: "No data" };

function Badge({ level }: { level: VerdictLevel }) {
  return (
    <span className={"inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold " + LEVEL_STYLE[level]}>
      {LEVEL_TEXT[level]}
    </span>
  );
}

function clockLabel(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString();
}

function driveLabel(startedAt: string, rows: number, transport?: string): string {
  const when = startedAt ? new Date(startedAt).toLocaleString() : "unknown time";
  return "Saved " + when + " · " + rows + " rows" + (transport === "demo" ? " · demo" : "");
}

async function loadSaved(id: string): Promise<DriveData | null> {
  const drive = await loadDrive(id);
  if (!drive) return null;
  return driveFromRows(
    drive.rows,
    drive.columns,
    driveLabel(drive.startedAt, drive.rows.length, drive.transport),
    drive.ecuPartNumber,
  );
}

// ------------------------------------------------------------------ charts

type Channel = { key: ChannelKey; label: string; color: string; axis: "left" | "right"; places: number; unit: string };

const W = 800;
const H = 250;
const PAD = { l: 50, r: 54, t: 14, b: 30 };

function niceTicks(min: number, max: number, count = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [0, 1];
  if (min === max) {
    min -= 1;
    max += 1;
  }
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= end + step / 2; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return ticks;
}

function nearest(series: Series, t: number): { t: number; v: number } | null {
  if (!series.length) return null;
  let lo = 0;
  let hi = series.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  const a = series[lo];
  const b = series[Math.max(0, lo - 1)];
  return Math.abs(a.t - t) < Math.abs(b.t - t) ? a : b;
}

function pathFor(series: Series, x: (t: number) => number, y: (v: number) => number): string {
  let d = "";
  let prevT = -Infinity;
  series.forEach((p) => {
    const cmd = p.t - prevT > 20 ? "M" : "L";
    d += cmd + x(p.t).toFixed(1) + " " + y(p.v).toFixed(1) + " ";
    prevT = p.t;
  });
  return d.trim();
}

function TimeChart({
  title,
  report,
  channels,
  cursor,
  onCursor,
  highlight,
  anomalies,
  onPickAnomaly,
}: {
  title: string;
  report: DriveReport;
  channels: Channel[];
  cursor: number | null;
  onCursor: (t: number | null) => void;
  highlight: number | null;
  anomalies: Anomaly[];
  onPickAnomaly: (t: number) => void;
}) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const active = channels.filter((c) => report.series[c.key].length > 0);
  const allT = active.flatMap((c) => report.series[c.key].map((p) => p.t));
  const tMin = allT.length ? Math.min(...allT) : 0;
  const tMax = allT.length ? Math.max(...allT) : 1;
  const span = Math.max(1, tMax - tMin);
  const x = (t: number) => PAD.l + ((t - tMin) / span) * (W - PAD.l - PAD.r);

  const axisRange = (axis: "left" | "right") => {
    const vals = active.filter((c) => c.axis === axis).flatMap((c) => report.series[c.key].map((p) => p.v));
    if (!vals.length) return null;
    const ticks = niceTicks(Math.min(...vals), Math.max(...vals));
    return { min: ticks[0], max: ticks[ticks.length - 1], ticks };
  };
  const left = axisRange("left");
  const right = axisRange("right");
  const yFor = (axis: "left" | "right") => {
    const range = axis === "left" ? left : right;
    return (v: number) => {
      if (!range) return H - PAD.b;
      return H - PAD.b - ((v - range.min) / (range.max - range.min || 1)) * (H - PAD.t - PAD.b);
    };
  };
  const timeTicks = niceTicks(tMin, tMax, 6).filter((t) => t >= tMin - 0.001 && t <= tMax + 0.001);

  const handleMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / rect.width) * W;
    const t = tMin + ((px - PAD.l) / (W - PAD.l - PAD.r)) * span;
    onCursor(Math.min(tMax, Math.max(tMin, t)));
  };

  const cursorT = cursor ?? highlight;
  const cursorSample = cursorT === null ? null : nearestTime(report, cursorT);

  return (
    <section className="rounded-lg border border-line bg-surface p-3" data-testid="chart">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="mr-auto font-semibold">{title}</h3>
        {active.map((c) => (
          <span key={c.key} className="inline-flex items-center gap-1.5 text-xs text-muted">
            <span className="inline-block h-0.5 w-4" style={{ background: c.color }} />
            {c.label}
            {c.axis === "right" ? " (right)" : ""}
          </span>
        ))}
      </div>
      {!active.length ? (
        <p className="mt-3 text-sm text-muted">None of these channels were logged fresh in this drive.</p>
      ) : (
        <div className="relative mt-2">
          <svg
            ref={svgRef}
            viewBox={"0 0 " + W + " " + H}
            className="block w-full touch-none select-none"
            role="img"
            aria-label={title}
            onPointerMove={handleMove}
            onPointerDown={handleMove}
            onPointerLeave={() => onCursor(null)}
          >
            {(left?.ticks ?? []).map((v) => (
              <g key={"l" + v}>
                <line x1={PAD.l} x2={W - PAD.r} y1={yFor("left")(v)} y2={yFor("left")(v)} stroke="#2e2e2e" strokeWidth="1" />
                <text x={PAD.l - 6} y={yFor("left")(v) + 4} textAnchor="end" fontSize="11" fill="#9a9a9a">
                  {v}
                </text>
              </g>
            ))}
            {right
              ? right.ticks.map((v) => (
                  <text key={"r" + v} x={W - PAD.r + 6} y={yFor("right")(v) + 4} fontSize="11" fill="#9a9a9a">
                    {v}
                  </text>
                ))
              : null}
            {timeTicks.map((t) => (
              <text key={"t" + t} x={x(t)} y={H - 8} textAnchor="middle" fontSize="11" fill="#9a9a9a">
                {fmtDuration(t - tMin)}
              </text>
            ))}
            {anomalies.map((a, i) => (
              <g key={i} className="cursor-pointer" onClick={() => onPickAnomaly(a.t)}>
                <line
                  x1={x(a.t)}
                  x2={x(a.t)}
                  y1={PAD.t}
                  y2={H - PAD.b}
                  stroke={a.level === "issue" ? "#ff5a5a" : "#fbbf24"}
                  strokeWidth="1"
                  strokeDasharray="3 3"
                  opacity="0.55"
                />
                <circle cx={x(a.t)} cy={PAD.t + 3} r="4" fill={a.level === "issue" ? "#ff5a5a" : "#fbbf24"}>
                  <title>{a.label + " at " + fmtDuration(a.t)}</title>
                </circle>
              </g>
            ))}
            {highlight !== null ? (
              <rect
                x={x(highlight) - 6}
                y={PAD.t - 4}
                width="12"
                height={H - PAD.t - PAD.b + 8}
                fill="#c8102e"
                opacity="0.28"
                data-testid="chart-highlight"
              />
            ) : null}
            {active.map((c) => (
              <path
                key={c.key}
                d={pathFor(report.series[c.key], x, yFor(c.axis))}
                fill="none"
                stroke={c.color}
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
            ))}
            {cursorT !== null ? (
              <line x1={x(cursorT)} x2={x(cursorT)} y1={PAD.t} y2={H - PAD.b} stroke="#f4f4f4" strokeWidth="1" opacity="0.8" />
            ) : null}
          </svg>
          {cursorT !== null ? (
            <div
              className="pointer-events-none absolute top-2 z-10 min-w-40 rounded-lg border border-line bg-bg/95 px-3 py-2 text-xs shadow-lg"
              style={{ left: ((x(cursorT) / W) * 100).toFixed(1) + "%", transform: x(cursorT) > W * 0.6 ? "translateX(-105%)" : "translateX(8px)" }}
              data-testid="chart-tooltip"
            >
              <p className="font-semibold">
                {fmtDuration(cursorT - tMin)}
                {cursorSample ? " · " + clockLabel(cursorSample) : ""}
              </p>
              {active.map((c) => {
                const p = nearest(report.series[c.key], cursorT);
                return (
                  <p key={c.key} className="tabular-nums" style={{ color: c.color }}>
                    {c.label}: {p ? p.v.toFixed(c.places) + " " + c.unit : "—"}
                    {p ? <span className="text-muted"> @{fmtDuration(p.t - tMin)}</span> : null}
                  </p>
                );
              })}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

const reportSamples = new WeakMap<DriveReport, { t: number; time: string }[]>();

/** Give the report a time lookup built from the drive's rows (wall-clock time per elapsed second). */
function attachTimes(report: DriveReport, data: DriveData) {
  reportSamples.set(
    report,
    data.samples.map((s) => ({ t: s.t, time: s.time })),
  );
}

/** Wall-clock time string of the row nearest t. */
function nearestTime(report: DriveReport, t: number): string {
  const list = reportSamples.get(report) ?? [];
  let best = "";
  let bestD = Infinity;
  for (const s of list) {
    const d = Math.abs(s.t - t);
    if (d < bestD) {
      bestD = d;
      best = s.time;
    }
  }
  return best;
}

// ------------------------------------------------------------------ verdict cards

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line/60 py-1 text-sm last:border-0">
      <span className="text-muted">{label}</span>
      <span className="text-right tabular-nums">{value}</span>
    </div>
  );
}

function VerdictCard({ title, level, headline, detail, children, id }: { title: string; level: VerdictLevel; headline: string; detail: string; children: React.ReactNode; id: string }) {
  return (
    <article className="flex flex-col rounded-lg border border-line bg-surface p-4" data-testid={"verdict-" + id}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-display text-2xl uppercase tracking-wide">{title}</h3>
        <Badge level={level} />
      </div>
      <p className="mt-2 font-semibold">{headline}</p>
      <p className="mt-1 text-sm text-muted">{detail}</p>
      <div className="mt-3">{children}</div>
    </article>
  );
}

function VerdictCards({ report }: { report: DriveReport }) {
  const th = report.thermostat;
  const fu = report.fuel;
  const ch = report.charging;
  const hi = report.hotIdle;
  const range = (s: { min: number | null; max: number | null }) => (s.min === null ? "—" : fmt(s.min, 0) + " to " + fmt(s.max, 0));
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <VerdictCard id="thermostat" title="Thermostat & cooling" level={th.verdict.level} headline={th.verdict.headline} detail={th.verdict.detail}>
        <Stat label="Start temp" value={fmt(th.startTemp, 0, " °F")} />
        <Stat label="Time to 140 °F" value={fmtDuration(th.timeTo140)} />
        <Stat label="Time to 180 °F" value={fmtDuration(th.timeTo180)} />
        <Stat label="Steady hot median (≥175 °F)" value={fmt(th.steadyMedian, 0, " °F")} />
        <Stat label="Steady hot min / max" value={th.steadyMin === null ? "—" : fmt(th.steadyMin, 0) + " / " + fmt(th.steadyMax, 0) + " °F"} />
        <Stat label="Glitches (>15 °F jumps)" value={String(th.glitches)} />
      </VerdictCard>
      <VerdictCard id="fuel" title="Fuel trim & O2" level={fu.verdict.level} headline={fu.verdict.headline} detail={fu.verdict.detail}>
        <Stat label="LTFT median" value={fmtTrim(fu.ltft.median)} />
        <Stat label="LTFT range (counts)" value={range(fu.ltft)} />
        <Stat label="LTFT idle median" value={fmtTrim(fu.ltftIdle.median)} />
        <Stat label="LTFT cruise median" value={fmtTrim(fu.ltftCruise.median)} />
        <Stat label="Idle adapt (0x0D) median" value={fu.idleAdapt.n > 0 ? fmtTrim(fu.idleAdapt.median) : "not logged"} />
        <Stat
          label="Idle adapt vs LTFT (0x0D − 0x0E)"
          value={fu.idleVsLtftDelta !== null ? fmtTrim(fu.idleVsLtftDelta) : "—"}
        />
        {fu.idleAdapt.n === 0 ? (
          <p className="mt-2 text-sm text-muted">Idle adapt was not in this log. Standard gauges now include 0x0D, so a new drive can compare idle adapt with LTFT.</p>
        ) : fu.idleVsLtftNote ? (
          <p className="mt-2 text-sm text-muted" data-testid="report-trim-compare">
            {fu.idleVsLtftNote}
          </p>
        ) : null}
        <Stat label="O2 min / max" value={fu.o2Min === null ? "—" : fmt(fu.o2Min, 2) + " / " + fmt(fu.o2Max, 2) + " V"} />
        <Stat label="O2 rich >0.55 V / lean <0.35 V (hot)" value={fu.pctRich === null ? "—" : fmt(fu.pctRich, 0, "%") + " / " + fmt(fu.pctLean, 0, "%")} />
        <Stat label="Closed loop inferred (hot)" value={fmt(fu.closedLoopPct, 0, "%")} />
      </VerdictCard>
      <VerdictCard id="charging" title="Charging system" level={ch.verdict.level} headline={ch.verdict.headline} detail={ch.verdict.detail}>
        <Stat label="Battery V avg (running)" value={fmt(ch.all.avg, 2, " V")} />
        <Stat label="Battery V min / max" value={ch.all.min === null ? "—" : fmt(ch.all.min, 2) + " / " + fmt(ch.all.max, 2) + " V"} />
        <Stat label="Idle avg (500–1000 rpm)" value={fmt(ch.idle.avg, 2, " V")} />
        <Stat label="Cruise avg (>1400 rpm)" value={fmt(ch.cruise.avg, 2, " V")} />
        <Stat label="Hot idle actual V" value={fmt(ch.hotIdleActual, 2, " V")} />
        <Stat label="Hot idle target V (0x24)" value={ch.hasTarget ? fmt(ch.hotIdleTarget, 2, " V") : "not logged"} />
        <Stat label="Battery/ambient temp (0x2D)" value={ch.battTempMin === null ? "not logged" : fmt(ch.battTempMin, 0) + "–" + fmt(ch.battTempMax, 0) + " °F"} />
      </VerdictCard>
      <VerdictCard id="hotidle" title="Hot idle health" level={hi.verdict.level} headline={hi.verdict.headline} detail={hi.verdict.detail}>
        <Stat label="Hot idle MAP median" value={fmt(hi.mapMedian, 2, " psi")} />
        <Stat label="MAP min / max" value={hi.mapMin === null ? "—" : fmt(hi.mapMin, 2) + " / " + fmt(hi.mapMax, 2) + " psi"} />
        <Stat label="Hot idle IAC median" value={fmt(hi.iacMedian, 0, " steps")} />
        <Stat label="IAC min / max" value={hi.iacMin === null ? "—" : fmt(hi.iacMin, 0) + " / " + fmt(hi.iacMax, 0)} />
        <Stat label="Hot idle rpm median" value={fmt(hi.rpmMedian, 0, " rpm")} />
        <Stat label="Hot idle samples" value={String(hi.samples)} />
      </VerdictCard>
    </div>
  );
}

// ------------------------------------------------------------------ source picker

function SourcePicker({
  label,
  value,
  onChange,
  uploads,
  onUpload,
  allowNone,
  idPrefix,
}: {
  label: string;
  value: Source | null;
  onChange: (s: Source | null) => void;
  uploads: { key: string; name: string }[];
  onUpload: (file: File) => void;
  allowNone?: boolean;
  idPrefix: string;
}) {
  const saved = useScan((s) => s.savedDrives);
  const rows = useScan((s) => s.rows.length);
  const encoded = value === null ? "none" : value.kind === "saved" ? "saved:" + value.id : value.kind === "upload" ? "upload:" + value.key : "session";
  return (
    <div className="flex flex-1 flex-wrap items-end gap-2">
      <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm text-muted">
        {label}
        <select
          className="min-h-11 rounded-lg border border-line bg-bg px-3 text-fg"
          value={encoded}
          data-testid={idPrefix + "-source"}
          onChange={(event) => {
            const v = event.target.value;
            if (v === "none") onChange(null);
            else if (v === "session") onChange({ kind: "session" });
            else if (v.startsWith("saved:")) onChange({ kind: "saved", id: v.slice(6) });
            else if (v.startsWith("upload:")) onChange({ kind: "upload", key: v.slice(7) });
          }}
        >
          {allowNone ? <option value="none">No comparison</option> : null}
          <option value="session">Current session ({rows} rows)</option>
          {saved.map((d) => (
            <option key={d.id} value={"saved:" + d.id}>
              {driveLabel(d.startedAt, d.rowCount, d.transport)}
            </option>
          ))}
          {uploads.map((u) => (
            <option key={u.key} value={"upload:" + u.key}>
              Upload: {u.name}
            </option>
          ))}
        </select>
      </label>
      <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-line bg-raised px-4 text-sm font-semibold">
        <Upload className="size-4" aria-hidden="true" />
        Upload CSV
        <input
          type="file"
          accept=".csv,text/csv"
          className="sr-only"
          data-testid={idPrefix + "-upload"}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) onUpload(file);
            event.target.value = "";
          }}
        />
      </label>
    </div>
  );
}

// ------------------------------------------------------------------ panel

export function DriveReportPanel() {
  const rows = useScan((s) => s.rows);
  const logColumns = useScan((s) => s.logColumns);
  const selected = useScan((s) => s.selected);
  const savedDrives = useScan((s) => s.savedDrives);
  const logStartedAt = useScan((s) => s.logStartedAt);
  const pcmPartNumber = useScan((s) => s.pcmPartNumber);

  const [uploads, setUploads] = useState<{ key: string; name: string; data: DriveData }[]>([]);
  const [primary, setPrimary] = useState<Source>({ kind: "session" });
  const [compare, setCompare] = useState<Source | null>(null);
  const [primaryLoaded, setPrimaryLoaded] = useState<Loaded>({ data: null, error: null });
  const [compareLoaded, setCompareLoaded] = useState<Loaded>({ data: null, error: null });
  const [cursor, setCursor] = useState<number | null>(null);
  const [highlight, setHighlight] = useState<number | null>(null);
  const chartsRef = useRef<HTMLDivElement | null>(null);
  const uploadSeq = useRef(0);

  const sessionColumns = useMemo(() => {
    if (logColumns.length) return logColumns;
    return selected.map((pid) => String(pid));
  }, [logColumns, selected]);

  // Resolve a source into DriveData.
  useEffect(() => {
    let cancelled = false;
    const resolve = async (source: Source | null, set: (l: Loaded) => void) => {
      if (!source) {
        set({ data: null, error: null });
        return;
      }
      try {
        if (source.kind === "session") {
          set({ data: rows.length ? driveFromRows(rows, sessionColumns, "Current session", pcmPartNumber || undefined) : null, error: rows.length ? null : "The current session has no logged rows yet. Connect (logging starts automatically), pick a saved drive, or upload a CSV." });
        } else if (source.kind === "saved") {
          const data = await loadSaved(source.id);
          if (!cancelled) set({ data, error: data ? null : "That saved drive could not be loaded." });
        } else {
          const up = uploads.find((u) => u.key === source.key);
          set({ data: up?.data ?? null, error: up ? null : "That upload is gone." });
        }
      } catch (error) {
        if (!cancelled) set({ data: null, error: error instanceof Error ? error.message : String(error) });
      }
    };
    void resolve(primary, (l) => !cancelled && setPrimaryLoaded(l));
    void resolve(compare, (l) => !cancelled && setCompareLoaded(l));
    return () => {
      cancelled = true;
    };
  }, [primary, compare, rows, sessionColumns, uploads, savedDrives, logStartedAt, pcmPartNumber]);

  const report = useMemo(() => {
    if (!primaryLoaded.data) return null;
    const built = analyzeDrive(primaryLoaded.data);
    attachTimes(built, primaryLoaded.data);
    return built;
  }, [primaryLoaded.data]);
  const compareReport = useMemo(() => (compareLoaded.data ? analyzeDrive(compareLoaded.data) : null), [compareLoaded.data]);

  useEffect(() => {
    setHighlight(null);
    setCursor(null);
  }, [primary]);

  const addUpload = (file: File, target: "primary" | "compare") => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const data = parseDriveCsv(String(reader.result ?? ""), file.name);
        const key = "u" + ++uploadSeq.current;
        setUploads((list) => [...list, { key, name: file.name, data }]);
        if (target === "primary") setPrimary({ kind: "upload", key });
        else setCompare({ kind: "upload", key });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (target === "primary") setPrimaryLoaded({ data: null, error: message });
        else setCompareLoaded({ data: null, error: message });
      }
    };
    reader.readAsText(file);
  };

  const jumpTo = (t: number) => {
    setHighlight(t);
    chartsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const uploadList = uploads.map((u) => ({ key: u.key, name: u.name }));
  const diff = report && compareReport ? compareReports(report, compareReport) : null;

  return (
    <div className="flex flex-col gap-4" data-testid="drive-report">
      <section className="rounded-lg border border-line bg-surface p-4">
        <h2 className="font-display text-3xl uppercase">Drive Report</h2>
        <p className="mt-1 text-sm text-muted">
          Analyzes a drive from this session, a log saved in this browser, or an XJ Scan CSV. Readings marked “held” in the log are stale repeats and are left out of every number here.
        </p>
        <div className="mt-3 flex flex-col gap-3 lg:flex-row">
          <SourcePicker label="Primary drive" value={primary} onChange={(s) => s && setPrimary(s)} uploads={uploadList} onUpload={(f) => addUpload(f, "primary")} idPrefix="primary" />
          <SourcePicker label="Compare with" value={compare} onChange={setCompare} uploads={uploadList} onUpload={(f) => addUpload(f, "compare")} allowNone idPrefix="compare" />
        </div>
      </section>

      {primaryLoaded.error ? <p className="rounded-lg border border-line bg-raised px-4 py-3 text-sm">{primaryLoaded.error}</p> : null}

      {report ? (
        <>
          <p className="text-sm text-muted" data-testid="primary-summary">
            <span className="font-semibold text-fg">{report.label}</span>
            {report.ecuPartNumber ? (
              <>
                {" · "}
                <span className="font-mono text-fg" data-testid="report-ecu-part">
                  ECU #{report.ecuPartNumber}
                </span>
              </>
            ) : null}
            {" · "}{report.rows} rows · {fmtDuration(report.durationS)} ·{" "}
            {report.startedAt ? new Date(report.startedAt).toLocaleString() : ""} · {report.heldCells} held cells ignored
          </p>
          <VerdictCards report={report} />

          <section className="rounded-lg border border-line bg-surface p-4" data-testid="anomaly-list">
            <h3 className="font-display text-2xl uppercase tracking-wide">Anomaly markers ({report.anomalies.length})</h3>
            {report.anomalies.length === 0 ? (
              <p className="mt-2 text-sm text-muted">No voltage dips, coolant spikes, O2 flatlines or LTFT shifts of 3+ counts in this drive.</p>
            ) : (
              <ul className="mt-2 flex flex-col gap-1">
                {report.anomalies.map((a, i) => (
                  <li key={i}>
                    <button
                      type="button"
                      className={"flex min-h-11 w-full flex-wrap items-center gap-3 rounded-lg px-2 text-left text-sm hover:bg-raised " + (highlight === a.t ? "bg-raised" : "")}
                      onClick={() => jumpTo(a.t)}
                      data-testid="anomaly-item"
                    >
                      <span className={"inline-block size-2.5 rounded-full " + (a.level === "issue" ? "bg-red-400" : "bg-amber-300")} />
                      <span className="w-16 tabular-nums text-muted">{fmtDuration(a.t)}</span>
                      <span className="w-28 font-semibold">{a.label}</span>
                      <span className="text-muted">{a.detail}</span>
                      {a.time ? <span className="ml-auto text-xs text-muted">{clockLabel(a.time)}</span> : null}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {highlight !== null ? (
              <button type="button" className="mt-2 min-h-9 text-sm text-muted underline" onClick={() => setHighlight(null)}>
                Clear highlight ({fmtDuration(highlight)})
              </button>
            ) : null}
          </section>

          <div ref={chartsRef} className="flex scroll-mt-4 flex-col gap-3">
            <TimeChart
              title="Coolant (°F) + RPM"
              report={report}
              channels={[
                { key: "coolant", label: "Coolant °F", color: "#ff7a59", axis: "left", places: 0, unit: "°F" },
                { key: "rpm", label: "RPM", color: "#6cb6ff", axis: "right", places: 0, unit: "rpm" },
              ]}
              cursor={cursor}
              onCursor={setCursor}
              highlight={highlight}
              anomalies={report.anomalies.filter((a) => a.kind === "high-coolant" || a.kind === "sensor-spike")}
              onPickAnomaly={jumpTo}
            />
            <TimeChart
              title="Upstream O2 (V) + LTFT & Idle Adapt (counts)"
              report={report}
              channels={[
                { key: "o2", label: "O2 V", color: "#c084fc", axis: "left", places: 3, unit: "V" },
                { key: "ltft", label: "LTFT (0x0E)", color: "#34d399", axis: "right", places: 0, unit: "counts" },
                { key: "idleAdapt", label: "Idle adapt (0x0D)", color: "#fbbf24", axis: "right", places: 0, unit: "counts" },
              ]}
              cursor={cursor}
              onCursor={setCursor}
              highlight={highlight}
              anomalies={report.anomalies.filter((a) => a.kind === "o2-flatline" || a.kind === "ltft-shift")}
              onPickAnomaly={jumpTo}
            />
            <TimeChart
              title="Battery V + Target V + Batt temp"
              report={report}
              channels={[
                { key: "battery", label: "Battery V", color: "#facc15", axis: "left", places: 2, unit: "V" },
                { key: "target", label: "Target V", color: "#f472b6", axis: "left", places: 2, unit: "V" },
                { key: "battTemp", label: "Batt/ambient °F", color: "#94a3b8", axis: "right", places: 0, unit: "°F" },
              ]}
              cursor={cursor}
              onCursor={setCursor}
              highlight={highlight}
              anomalies={report.anomalies.filter((a) => a.kind === "voltage-dip")}
              onPickAnomaly={jumpTo}
            />
          </div>
        </>
      ) : null}

      {compare && compareLoaded.error ? <p className="rounded-lg border border-line bg-raised px-4 py-3 text-sm">{compareLoaded.error}</p> : null}

      {diff && report && compareReport ? (
        <section className="rounded-lg border border-line bg-surface p-4" data-testid="compare-table">
          <h3 className="font-display text-2xl uppercase tracking-wide">Side-by-side comparison</h3>
          <p className="mt-1 text-sm text-muted">Change is primary minus compare.</p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line text-left text-muted">
                  <th className="py-2 pr-3 font-semibold">Metric</th>
                  <th className="py-2 pr-3 font-semibold">Primary: {report.label}</th>
                  <th className="py-2 pr-3 font-semibold">Compare: {compareReport.label}</th>
                  <th className="py-2 font-semibold">Change</th>
                </tr>
              </thead>
              <tbody>
                {diff.map((row) => (
                  <tr key={row.metric} className="border-b border-line/60">
                    <td className="py-1.5 pr-3 text-muted">{row.metric}</td>
                    <td className="py-1.5 pr-3 tabular-nums">{row.primary}</td>
                    <td className="py-1.5 pr-3 tabular-nums">{row.compare}</td>
                    <td className="py-1.5 tabular-nums">{row.change}</td>
                  </tr>
                ))}
                <tr className="border-b border-line/60">
                  <td className="py-1.5 pr-3 text-muted">Cooling verdict</td>
                  <td className="py-1.5 pr-3">{report.thermostat.verdict.headline}</td>
                  <td className="py-1.5 pr-3">{compareReport.thermostat.verdict.headline}</td>
                  <td />
                </tr>
                <tr className="border-b border-line/60">
                  <td className="py-1.5 pr-3 text-muted">Fuel trim verdict</td>
                  <td className="py-1.5 pr-3">{report.fuel.verdict.headline}</td>
                  <td className="py-1.5 pr-3">{compareReport.fuel.verdict.headline}</td>
                  <td />
                </tr>
                <tr>
                  <td className="py-1.5 pr-3 text-muted">Charging verdict</td>
                  <td className="py-1.5 pr-3">{report.charging.verdict.headline}</td>
                  <td className="py-1.5 pr-3">{compareReport.charging.verdict.headline}</td>
                  <td />
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}

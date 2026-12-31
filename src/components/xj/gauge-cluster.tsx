import { useEffect } from "react";
import { PARAMS, gaugeSpan, presentScaled, WARMUP_PIDS } from "@/lib/xj/catalog";
import {
  applyGaugePreset,
  resetPeaks,
  selectPids,
  setGauge,
  setSpeedHalf,
  setWarmupGauges,
  setGaugesView,
  useScan,
  type Peak,
} from "@/lib/xj/session";
import { DriverStrip } from "./driver-features";

const SWEEP = 240;

function needleAngle(min: number, max: number, value: number) {
  const span = max - min || 1;
  const t = Math.min(1, Math.max(0, (value - min) / span));
  return -SWEEP / 2 + t * SWEEP;
}

function tickPoint(angle: number, radius: number) {
  const rad = (angle * Math.PI) / 180;
  return { x: 50 + radius * Math.sin(rad), y: 50 - radius * Math.cos(rad) };
}

function arcPath() {
  const parts: string[] = [];
  for (let i = 0; i <= 28; i++) {
    const point = tickPoint(-SWEEP / 2 + (i / 28) * SWEEP, 36);
    parts.push(`${i === 0 ? "M" : "L"}${point.x.toFixed(2)} ${point.y.toFixed(2)}`);
  }
  return parts.join(" ");
}

const ARC = arcPath();

function peakText(pid: number, value: number, speedHalf: boolean) {
  if (pid === 0x41 && speedHalf) {
    const mph = value / 2;
    return Number.isInteger(mph) ? String(mph) : mph.toFixed(1);
  }
  if (pid === 0x0e || pid === 0x0d) return (value > 0 ? "+" : "") + value;
  return String(value);
}

function Dial({
  pid,
  value,
  held,
  peak,
  speedHalf,
}: {
  pid: number | null;
  value: number | string | undefined;
  held: boolean;
  peak: Peak | undefined;
  speedHalf: boolean;
}) {
  const param = pid === null ? undefined : PARAMS.find((item) => item.pid === pid);
  const span = pid === null ? null : gaugeSpan(pid);
  const numeric = typeof value === "number" ? value : null;
  const dialValue = numeric !== null && pid === 0x41 && speedHalf ? numeric / 2 : numeric;
  const angle = span && dialValue !== null ? needleAngle(span.min, span.max, dialValue) : -SWEEP / 2;
  const shown = param && value !== undefined ? presentScaled(param.pid, value, { speedHalf }) : null;
  const hot =
    numeric !== null &&
    ((pid === 0x11 && numeric >= 4800) || (pid === 0x05 && numeric >= 230) || (pid === 0x0a && (numeric < 12 || numeric > 15.3)));

  return (
    <div className="flex flex-col items-center">
      <svg viewBox="0 0 100 78" className="w-full" role="img" aria-label={param ? param.name : "Empty gauge"}>
        <path d={ARC} fill="none" className="stroke-cluster-line" strokeWidth="4.5" strokeLinecap="round" />
        {span
          ? [0, 0.25, 0.5, 0.75, 1].map((mark) => {
              const tick = tickPoint(-SWEEP / 2 + mark * SWEEP, 32);
              const tip = tickPoint(-SWEEP / 2 + mark * SWEEP, 37.5);
              return (
                <line
                  key={mark}
                  x1={tick.x}
                  y1={tick.y}
                  x2={tip.x}
                  y2={tip.y}
                  className="stroke-cluster-muted"
                  strokeWidth="1.2"
                />
              );
            })
          : null}
        {span ? (
          <g transform={`rotate(${angle} 50 50)`}>
            <line x1="50" y1="50" x2="50" y2="16" className={hot ? "stroke-warn" : held ? "stroke-cluster-muted" : "stroke-accent"} strokeWidth="1.8" strokeLinecap="round" />
          </g>
        ) : null}
        <circle cx="50" cy="50" r="2.4" className="fill-accent" />
      </svg>
      <p className={`-mt-1 font-display text-5xl leading-none tabular-nums ${hot ? "text-warn" : held ? "text-cluster-muted" : "text-cluster-fg"}`}>
        {shown ? shown.primary : "—"}
      </p>
      <p className="mt-1 text-sm text-cluster-muted">{held ? "Held" : shown?.secondary || param?.unit || " "}</p>
      {pid !== null && span ? (
        <p className="mt-0.5 text-xs tabular-nums text-cluster-muted" data-testid={"peak-" + pid.toString(16)}>
          {peak ? `Min ${peakText(pid, peak.min, speedHalf)} / Max ${peakText(pid, peak.max, speedHalf)}` : "Min — / Max —"}
        </p>
      ) : (
        <p className="mt-0.5 text-xs text-cluster-muted">&nbsp;</p>
      )}
    </div>
  );
}

const pillBase = "inline-flex min-h-8 items-center rounded-full border px-3 text-xs font-semibold tabular-nums";

function LoopPill() {
  const loop = useScan((s) => s.loop);
  if (loop === "unknown") {
    return (
      <span className={`${pillBase} border-cluster-line text-cluster-muted`} data-testid="loop-pill">
        Loop: waiting for O2
      </span>
    );
  }
  const closed = loop === "closed";
  return (
    <span
      className={`${pillBase} ${closed ? "border-emerald-500/70 bg-emerald-500/15 text-emerald-300" : "border-cluster-line text-cluster-fg"}`}
      data-testid="loop-pill"
      title="Inferred: closed loop when fresh O2 readings crossed 0.45 V in the last 15 s and coolant is at least 120 °F."
    >
      {closed ? "Closed Loop" : "Open Loop"}
      <span className="ml-1 font-normal opacity-70">(from O2)</span>
    </span>
  );
}

function ChargePill() {
  const values = useScan((s) => s.values);
  const fresh = useScan((s) => s.fresh);
  const actual = values[0x0a];
  const target = values[0x24];
  if (typeof actual !== "number" || typeof target !== "number") return null;
  const stale = !fresh.includes(0x0a) || !fresh.includes(0x24);
  const delta = actual - target;
  const onTarget = Math.abs(delta) <= 0.3;
  const text = `Charge Δ: ${delta > 0 ? "+" : delta < 0 ? "−" : ""}${Math.abs(delta).toFixed(2)} V (${
    onTarget ? "on target" : delta < 0 ? "below target" : "above target"
  })${stale ? " · held" : ""}`;
  return (
    <span
      className={`${pillBase} ${stale ? "border-cluster-line text-cluster-muted" : onTarget ? "border-emerald-500/70 bg-emerald-500/15 text-emerald-300" : "border-amber-400/70 bg-amber-400/15 text-amber-300"}`}
      data-testid="charge-pill"
      title={`Battery ${actual.toFixed(2)} V vs target ${target.toFixed(2)} V`}
    >
      {text}
    </span>
  );
}

const clusterButton =
  "inline-flex min-h-11 items-center rounded-lg border border-cluster-line px-4 text-sm font-semibold text-cluster-fg";


export function GaugeCluster() {
  useEffect(() => {
    setGaugesView(true);
    return () => setGaugesView(false);
  }, []);
  const gauges = useScan((s) => s.gauges);
  const values = useScan((s) => s.values);
  const fresh = useScan((s) => s.fresh);
  const live = useScan((s) => s.live);
  const peaks = useScan((s) => s.peaks);
  const speedHalf = useScan((s) => s.speedHalf);

  return (
    <section className="rounded-lg bg-cluster px-3 py-4 text-cluster-fg sm:px-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-display text-3xl uppercase">Gauges</h2>
        <button
          type="button"
          className={clusterButton}
          onClick={() => {
            setWarmupGauges();
            selectPids(WARMUP_PIDS);
          }}
        >
          Warmup six
        </button>
        <button type="button" className={clusterButton} onClick={() => applyGaugePreset("charging")}>
          Charging
        </button>
        <button type="button" className={clusterButton} onClick={() => applyGaugePreset("fuel")}>
          Fuel Trim
        </button>
        <button type="button" className={clusterButton} onClick={() => applyGaugePreset("default")}>
          Default
        </button>
        <button type="button" className={clusterButton} onClick={resetPeaks}>
          Reset peaks
        </button>
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <LoopPill />
        <ChargePill />
        <button
          type="button"
          role="switch"
          aria-checked={speedHalf}
          data-testid="speed-half-toggle"
          className={`${pillBase} ml-auto min-h-9 ${speedHalf ? "border-accent bg-accent/20 text-cluster-fg" : "border-cluster-line text-cluster-muted"}`}
          onClick={() => setSpeedHalf(!speedHalf)}
          title="Speed (0x41) reads about double on this XJ. On halves the displayed mph. Logged CSVs keep the raw value."
        >
          Speed ÷ 2 (XJ fix): {speedHalf ? "On" : "Off"}
        </button>
      </div>
      <div className="mb-4">
        <DriverStrip />
      </div>
      <div className="grid grid-cols-2 gap-x-3 gap-y-5 lg:grid-cols-4">
        {gauges.map((pid, index) => {
          const held = live && pid !== null && values[pid] !== undefined && !fresh.includes(pid);
          return (
            <div key={index} className="flex flex-col gap-2">
              <Dial
                pid={pid}
                value={pid === null ? undefined : values[pid]}
                held={held}
                peak={pid === null ? undefined : peaks[pid]}
                speedHalf={speedHalf}
              />
              <label className="flex flex-col gap-1 text-sm text-cluster-muted">
                Metric
                <select
                  className="min-h-11 rounded-lg border border-cluster-line bg-cluster px-2 text-cluster-fg"
                  value={pid ?? ""}
                  onChange={(event) => setGauge(index, event.target.value === "" ? null : Number(event.target.value))}
                >
                  <option value="">Empty</option>
                  {PARAMS.map((param) => (
                    <option key={param.pid} value={param.pid} disabled={gauges.some((slot, slotIndex) => slot === param.pid && slotIndex !== index)}>
                      {param.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          );
        })}
      </div>
    </section>
  );
}

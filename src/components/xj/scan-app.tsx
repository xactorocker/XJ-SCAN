import { useEffect, useRef, useState } from "react";
import { Download, Gauge, Square, TriangleAlert, Usb } from "lucide-react";
import { ACTUATORS, FUEL_TRIM_PIDS, PARAMS, presentScaled, WARMUP_PIDS } from "@/lib/xj/catalog";
import { fmtDuration, idleAdaptVsLtft } from "@/lib/xj/drive-analysis";
import {
  cancelReconnect,
  clearLines,
  connectDemo,
  connectSerial,
  disconnect,
  downloadCsv,
  downloadSavedDrive,
  recoverSavedDrive,
  eraseCodes,
  readCodes,
  readMemoryAddress,
  requestActuatorStop,
  resetFuelTrim,
  runActuator,
  selectPids,
  sendRaw,
  setByteOrder,
  setInverted,
  setShowRaw,
  startIdleHold,
  stopIdleHold,
  toggleFastPid,
  toggleLive,
  toggleLogging,
  togglePid,
  useScan,
  type ByteOrder,
} from "@/lib/xj/session";
import { browserHasSerial } from "@/lib/xj/web-serial";
import { GaugeCluster } from "./gauge-cluster";
import { HookupPanel } from "./hookup-panel";
import { ConsoleMonitorPanel } from "./console-monitor-panel";
import { DriveReportPanel } from "./drive-report-panel";
import { DriveViewPanel } from "./drive-view-panel";
import { DriverStrip } from "./driver-features";

type Tab = "live" | "drive" | "gauges" | "report" | "codes" | "tests" | "hookup" | "monitor";

const TABS: { id: Tab; label: string }[] = [
  { id: "live", label: "Live" },
  { id: "drive", label: "Drive View" },
  { id: "gauges", label: "Gauges" },
  { id: "report", label: "Drive Report" },
  { id: "codes", label: "Codes" },
  { id: "tests", label: "Tests" },
  { id: "hookup", label: "Hookup" },
  { id: "monitor", label: "Console Monitor" },
];

function buttonClass(kind: "accent" | "quiet" | "danger") {
  const common =
    "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold transition-opacity duration-200 disabled:opacity-40";
  if (kind === "accent") return `${common} bg-accent text-accent-fg hover:opacity-90`;
  if (kind === "danger") return `${common} bg-danger text-danger-fg hover:opacity-90`;
  return `${common} border border-line bg-raised text-fg hover:opacity-90`;
}

function o2Sentence(history: number[], coolant: number | string | undefined): string | null {
  if (history.length < 4) return null;
  const recent = history.slice(-20);
  let crossings = 0;
  for (let i = 1; i < recent.length; i++) {
    if ((recent[i - 1] - 0.45) * (recent[i] - 0.45) < 0) crossings += 1;
  }
  const low = Math.min(...recent);
  const high = Math.max(...recent);
  const cold = typeof coolant === "number" && coolant < 150;
  if (crossings >= 2) return `O2 crossed 0.45 V ${crossings} times in this window. That is what closed loop looks like.`;
  if (high < 0.3) return cold ? "O2 is staying low. Coolant is still cold, so a steady reading can be normal." : "O2 is staying low (lean) in this window.";
  if (low > 0.6) return "O2 is staying high (rich) in this window.";
  return cold ? "O2 is not switching yet. Coolant is still cold." : "O2 is not crossing 0.45 V in this window.";
}

export function ScanApp() {
  const scan = useScan();
  const [tab, setTab] = useState<Tab>("live");
  const [serialOk, setSerialOk] = useState<boolean | null>(null);
  const [ask, setAsk] = useState<null | "erase" | "trim" | { idle: number } | { id: number; seconds: number; force: boolean }>(null);
  const messagesRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSerialOk(browserHasSerial());
  }, []);

  useEffect(() => {
    const el = messagesRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [scan.lines]);

  const connected = scan.status === "ready";
  const busy = scan.status === "connecting" || scan.busy;

  return (
    <div className="min-h-screen bg-bg text-fg">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-3 px-4 py-3">
          <div className="mr-auto flex items-center gap-3">
            <Gauge className="size-8 text-accent" aria-hidden="true" />
            <div>
              <p className="font-display text-3xl uppercase leading-none tracking-wide">XJ Scan</p>
              <p className="text-sm text-muted">1991–95 Jeep engine computer</p>
            </div>
          </div>
          {scan.status === "idle" ? (
            <>
              <button type="button" className={buttonClass("quiet")} disabled={busy} onClick={() => connectDemo()}>
                Try the demo
              </button>
              <button
                type="button"
                className={buttonClass("accent")}
                disabled={busy || serialOk === false}
                onClick={() => void connectSerial()}
              >
                <Usb className="size-4" aria-hidden="true" />
                Connect Nano
              </button>
              <button
                type="button"
                className={buttonClass("quiet")}
                disabled={busy || serialOk === false}
                onClick={() => void connectSerial(true)}
                title="Show the browser's port list instead of reusing the last Nano"
              >
                Pick port…
              </button>
            </>
          ) : (
            <button type="button" className={buttonClass("quiet")} onClick={() => void disconnect()}>
              Disconnect
            </button>
          )}
        </div>
        <div className="h-px bg-accent" aria-hidden="true" />
        <p className="bg-danger px-4 py-3 text-center text-sm text-danger-fg">
          <TriangleAlert className="mr-2 inline size-4 align-text-bottom" aria-hidden="true" />
          Cavity 6 on the diagnostic plug is 12 volts with the key on. Never connect a wire to it. Meter every cavity first.
        </p>
      </header>

      <main className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-4">
        <div className="flex flex-wrap items-end gap-3">
          <div role="tablist" aria-label="Sections" className="flex gap-2 overflow-x-auto">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className={tab === item.id ? buttonClass("accent") : buttonClass("quiet")}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-muted" role="status">
              {scan.status === "connecting"
                ? "Connecting…"
                : scan.reconnecting
                  ? "Reconnecting…"
                  : scan.portLabel
                    ? `${scan.portLabel}${scan.live && scan.rate ? ` · ${scan.rate.toFixed(1)} readings/s` : ""}`
                    : serialOk === false
                      ? "Demo works here. The Nano needs Chrome or Edge."
                      : "Not connected"}
            </p>
            <LinkHealth />
          </div>
        </div>

        {scan.status === "idle" ? <ConnectionOptions serialOk={serialOk} /> : null}

        {scan.reconnecting ? (
          <div
            role="alert"
            data-testid="reconnect-banner"
            className="flex flex-wrap items-center gap-3 rounded-lg border border-accent bg-raised px-4 py-3 text-sm"
          >
            <p className="mr-auto font-semibold">
              Reconnecting to Nano… attempt {Math.max(1, scan.reconnectAttempt)}/5. Your log is kept.
            </p>
            <button type="button" className={buttonClass("quiet")} onClick={cancelReconnect}>
              Cancel
            </button>
          </div>
        ) : null}

        {scan.liveProblem && !scan.reconnecting ? (
          <p role="alert" className="rounded-lg border border-line bg-danger px-4 py-3 text-sm text-danger-fg">
            <TriangleAlert className="mr-2 inline size-4 align-text-bottom" aria-hidden="true" />
            {scan.liveProblem}
          </p>
        ) : null}

        <SavedLogs />

        {tab === "live" ? <LivePanel onHookup={() => setTab("hookup")} /> : null}
        {tab === "drive" ? <DriveViewPanel /> : null}
        {tab === "gauges" ? <GaugeCluster /> : null}
        {tab === "report" ? <DriveReportPanel /> : null}
        {tab === "codes" ? <CodesPanel onErase={() => setAsk("erase")} onResetTrim={() => setAsk("trim")} /> : null}
        {tab === "tests" ? (
          <TestsPanel
            disabled={!connected || busy}
            onRun={(id, seconds, force) => setAsk({ id, seconds, force })}
            onHoldIdle={(rpm) => setAsk({ idle: rpm })}
          />
        ) : null}
        {tab === "hookup" ? <HookupPanel /> : null}
        {tab === "monitor" ? <ConsoleMonitorPanel /> : null}

        <section aria-label="Messages" className="rounded-lg border border-line bg-surface">
          <div className="flex items-center justify-between gap-3 px-4 py-2">
            <h2 className="text-sm font-semibold text-muted">Messages</h2>
            <button type="button" className="min-h-11 px-2 text-sm text-muted" onClick={clearLines}>
              Clear
            </button>
          </div>
          <div ref={messagesRef} className="max-h-40 overflow-auto px-4 pb-3">
            {scan.lines.length === 0 ? (
              <p className="text-sm text-muted">Connection notes show up here.</p>
            ) : (
              scan.lines.map((line) => (
                <p key={line.id} className={line.tone === "bad" ? "text-sm text-warn" : "text-sm text-fg"}>
                  {line.text}
                </p>
              ))
            )}
          </div>
        </section>
      </main>

      {ask ? (
        <Confirm
          ask={ask}
          demo={scan.transport === "demo"}
          onCancel={() => setAsk(null)}
          onConfirm={() => {
            if (ask === "erase") void eraseCodes();
            else if (ask === "trim") void resetFuelTrim();
            else if ("idle" in ask) void startIdleHold(ask.idle);
            else void runActuator(ask.id, ask.seconds, ask.force);
            setAsk(null);
          }}
        />
      ) : null}
    </div>
  );
}

/** Compact link health: Nano bridge connection, PCM status, ECU part #, poll rate, missed reads, wake lock. */
function LinkHealth() {
  const status = useScan((s) => s.status);
  const version = useScan((s) => s.bridgeVersion);
  const pcmTalking = useScan((s) => s.pcmTalking);
  const partNumber = useScan((s) => s.pcmPartNumber);
  const rate = useScan((s) => s.rate);
  const live = useScan((s) => s.live);
  const misses = useScan((s) => s.readMisses);
  const awake = useScan((s) => s.wakeLockActive);
  const reconnecting = useScan((s) => s.reconnecting);
  if (status !== "ready" && !reconnecting) return null;
  const pill = "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold";
  return (
    <div
      data-testid="link-health"
      className="flex flex-wrap items-center gap-1.5 rounded-full border border-line bg-surface px-2 py-1"
      title="Link health: Nano bridge status, PCM status, ECU part number, live poll rate, missed reads, screen wake lock"
    >
      <span
        data-testid="nano-status-badge"
        className={
          pill +
          " " +
          (reconnecting
            ? "border-amber-400/70 bg-amber-400/15 text-amber-300"
            : "border-emerald-500/70 bg-emerald-500/15 text-emerald-300")
        }
      >
        {reconnecting ? "Nano: Reconnecting" : `Nano: ${version || "Connected"}`}
      </span>
      <span
        data-testid="pcm-status-badge"
        className={
          pill +
          " " +
          (pcmTalking
            ? "border-emerald-500/70 bg-emerald-500/15 text-emerald-300"
            : "border-amber-400/70 bg-amber-400/15 text-amber-300")
        }
      >
        {pcmTalking ? "PCM: Online" : "PCM: Waiting (key OFF / bench)"}
      </span>
      {partNumber ? (
        <span data-testid="ecu-part-badge" className={pill + " border-line bg-raised font-mono text-fg tabular-nums"}>
          ECU #{partNumber}
        </span>
      ) : null}
      <span className={pill + " border-line text-muted tabular-nums"}>
        {pcmTalking && live && rate ? rate.toFixed(1) + " Hz" : pcmTalking && live ? "… Hz" : "standby"}
      </span>
      <span
        className={
          pill +
          " tabular-nums " +
          (misses ? "border-amber-400/70 bg-amber-400/15 text-amber-300" : "border-emerald-500/70 bg-emerald-500/15 text-emerald-300")
        }
      >
        {misses} missed
      </span>
      {awake ? (
        <span className={pill + " border-emerald-500/70 bg-emerald-500/15 text-emerald-300"} data-testid="awake-badge">
          Awake
        </span>
      ) : null}
    </div>
  );
}

function SavedLogs() {
  const saved = useScan((s) => s.savedDrives);
  const rows = useScan((s) => s.rows.length);
  const logging = useScan((s) => s.logging);
  if (!saved.length) return null;
  const newest = saved[0];
  const when = new Date(newest.startedAt).toLocaleString();
  return (
    <section aria-label="Saved logs" className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-4 py-3">
      <p className="mr-auto text-sm">
        <span className="font-semibold">Saved in this browser:</span> {saved.length} drive log{saved.length === 1 ? "" : "s"}. Newest
        started {when}, {newest.rowCount} rows. Saved logs survive reconnecting and reloading the page.
      </p>
      <button type="button" className={buttonClass("accent")} onClick={() => void downloadSavedDrive()}>
        <Download className="size-4" aria-hidden="true" />
        Download saved log ({newest.rowCount} rows)
      </button>
      <button
        type="button"
        className={buttonClass("quiet")}
        disabled={logging || rows === newest.rowCount}
        onClick={() => void recoverSavedDrive()}
      >
        Recover saved log
      </button>
      {saved.length > 1 ? (
        <details className="w-full text-sm">
          <summary className="min-h-11 cursor-pointer text-muted">Older saved logs</summary>
          <ul className="flex flex-col gap-1">
            {saved.slice(1).map((drive) => (
              <li key={drive.id} className="flex flex-wrap items-center gap-2">
                <span>
                  {new Date(drive.startedAt).toLocaleString()} · {drive.rowCount} rows
                  {drive.transport === "demo" ? " · demo" : ""}
                </span>
                <button type="button" className="min-h-11 px-2 underline" onClick={() => void downloadSavedDrive(drive.id)}>
                  Download CSV
                </button>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

function ConnectionOptions({ serialOk }: { serialOk: boolean | null }) {
  const inverted = useScan((s) => s.inverted);
  const byteOrder = useScan((s) => s.byteOrder);
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4 sm:flex-row sm:items-end">
      <label className="flex flex-1 flex-col gap-1 text-sm text-muted">
        Logic
        <select
          className="min-h-11 rounded-lg border border-line bg-bg px-3 text-fg"
          value={inverted ? "obd1" : "normal"}
          onChange={(event) => setInverted(event.target.value === "obd1")}
        >
          <option value="obd1">OBD1 inverted (1991–95)</option>
          <option value="normal">Normal</option>
        </select>
      </label>
      <label className="flex flex-1 flex-col gap-1 text-sm text-muted">
        Byte order
        <select
          className="min-h-11 rounded-lg border border-line bg-bg px-3 text-fg"
          value={byteOrder}
          onChange={(event) => setByteOrder(event.target.value as ByteOrder)}
        >
          <option value="auto">Auto</option>
          <option value="normal">Normal</option>
          <option value="swap">Swapped</option>
        </select>
      </label>
      <p className="flex-1 text-sm text-muted">
        {serialOk === false
          ? "This browser can’t open the Nano. Chrome or Edge can. The demo still runs."
          : "Leave both on auto unless the numbers come out scrambled."}
      </p>
    </div>
  );
}

function LivePanel({ onHookup }: { onHookup: () => void }) {
  const scan = useScan();
  const [raw, setRaw] = useState("14 0A");
  const coolant = scan.values[0x05];
  const note = o2Sentence(scan.o2, coolant);
  const ltft = scan.values[0x0e];
  const idleAdapt = scan.values[0x0d];
  const trimNote =
    typeof ltft === "number" && typeof idleAdapt === "number" ? idleAdaptVsLtft(idleAdapt, ltft).note : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={buttonClass("accent")} disabled={scan.status !== "ready" || scan.busy} onClick={toggleLive}>
          {scan.live ? <Square className="size-4" aria-hidden="true" /> : null}
          {scan.live ? "Stop live" : "Start live"}
        </button>
        <button type="button" className={buttonClass("quiet")} disabled={scan.status !== "ready" || scan.busy} onClick={toggleLogging}>
          {scan.logging ? "Stop log" : "Start log"}
        </button>
        <button type="button" className={buttonClass("quiet")} disabled={scan.rows.length === 0} onClick={downloadCsv}>
          <Download className="size-4" aria-hidden="true" />
          CSV ({scan.rows.length})
        </button>
        <button type="button" className={buttonClass("quiet")} onClick={() => selectPids(PARAMS.filter((p) => p.defaultOn).map((p) => p.pid))}>
          Standard gauges
        </button>
        <button type="button" className={buttonClass("quiet")} onClick={() => selectPids(WARMUP_PIDS)}>
          Warmup six
        </button>
        <button type="button" className={buttonClass("quiet")} onClick={() => selectPids([0x02])}>
          O2 only
        </button>
        <button type="button" className={buttonClass("quiet")} onClick={() => selectPids(FUEL_TRIM_PIDS)}>
          Fuel trims
        </button>
      </div>

      {scan.transport === "demo" ? (
        <p className="rounded-lg border border-line bg-raised px-4 py-3 text-sm">
          Simulated 1994 4.0 manual driving through the gears. The two fault codes are fake. Your Jeep is not connected.
        </p>
      ) : null}

      {scan.status === "ready" && !scan.pcmTalking ? (
        <div data-testid="pcm-waiting-card" className="rounded-lg border border-line bg-surface p-4">
          <h2 className="font-display text-3xl uppercase">Nano connected — waiting for PCM</h2>
          <p className="mt-2 text-muted">
            The USB bridge ({scan.bridgeVersion || "XJBRIDGE"}) is responding and staying connected. Turn the key ON (or connect the SCI wires to the Jeep) and live gauges will start automatically.
          </p>
          <p className="mt-1 text-sm text-muted">
            Wiring reminder: ground first, then the 5 V cavity to D11, then the quiet 0 V cavity to D10. Never touch the 12 V cavity.
          </p>
          <button type="button" className={`${buttonClass("accent")} mt-3`} onClick={onHookup}>
            Open the hookup steps
          </button>
        </div>
      ) : null}

      {scan.status !== "ready" ? (
        <div className="rounded-lg border border-line bg-surface p-4">
          <h2 className="font-display text-3xl uppercase">Read the engine computer from the browser</h2>
          <p className="mt-2 max-w-2xl text-muted">
            Try the demo with nothing plugged in. When the Nano has the bridge sketch on it, Connect Nano talks to a 1991–95 Jeep at 7812 baud through the USB port. Chrome or Edge only.
          </p>
        </div>
      ) : null}

      <LiveAnomalies />

      {scan.pcmTalking ? <DriverStrip /> : null}

      {scan.pcmTalking ? (
        <div className="grid gap-4 lg:grid-cols-[16rem_1fr]">
          <aside className="max-h-64 overflow-auto rounded-lg border border-line bg-surface p-2 lg:max-h-none">
            <div className="px-2 py-2">
              <p className="text-sm font-semibold text-fg">Parameters</p>
              <p className="text-xs text-muted">Fast = every cycle · Slow = rotates 1/cycle</p>
            </div>
            {PARAMS.map((param) => {
              const on = scan.selected.includes(param.pid);
              const isFast = scan.fastPids.includes(param.pid);
              return (
                <div key={param.pid} className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-pressed={on}
                    className={`flex min-h-10 flex-1 items-center gap-2.5 rounded-lg px-2 text-left text-sm ${on ? "bg-raised text-fg" : "text-muted"}`}
                    onClick={() => togglePid(param.pid)}
                  >
                    <span className={`size-2.5 shrink-0 rounded-full ${on ? "bg-accent" : "bg-line"}`} />
                    <span className="truncate">{param.name}</span>
                  </button>
                  {on ? (
                    <button
                      type="button"
                      data-testid={`speed-toggle-${param.pid.toString(16)}`}
                      aria-label={`${param.name} polling speed: ${isFast ? "Fast" : "Slow"}`}
                      title={isFast ? "Polled every cycle — click for slow rotation" : "Rotates slowly (1 per cycle) — click for every cycle"}
                      className={`min-h-8 shrink-0 rounded-md border px-2 font-mono text-xs font-semibold ${
                        isFast
                          ? "border-emerald-500/70 bg-emerald-500/15 text-emerald-300"
                          : "border-line bg-bg text-muted"
                      }`}
                      onClick={() => toggleFastPid(param.pid)}
                    >
                      {isFast ? "Fast" : "Slow"}
                    </button>
                  ) : null}
                </div>
              );
            })}
          </aside>
          <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
              {scan.selected.map((pid) => (
                <GaugeCard
                  key={pid}
                  pid={pid}
                  value={scan.values[pid]}
                  held={scan.live && scan.values[pid] !== undefined && !scan.fresh.includes(pid)}
                  history={pid === 0x02 ? scan.o2 : undefined}
                />
              ))}
            </div>
            {note ? <p className="text-sm text-muted">{note}</p> : null}
            {trimNote ? (
              <p className="text-sm text-muted" data-testid="live-trim-compare">
                {trimNote}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      <details className="rounded-lg border border-line bg-surface p-4">
        <summary className="min-h-11 cursor-pointer font-semibold">Raw bytes</summary>
        <p className="mt-2 text-sm text-muted">Sends hex straight to the computer, one byte at a time. 14 0A reads battery. Don’t send 17 (erase) or 23 02 (reset fuel trim) from here unless you mean to.</p>
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input
            value={raw}
            onChange={(event) => setRaw(event.target.value)}
            className="min-h-11 flex-1 rounded-lg border border-line bg-bg px-3 text-fg"
            aria-label="Hex bytes to send"
            spellCheck={false}
          />
          <button type="button" className={buttonClass("quiet")} disabled={!connectedReady(scan.status) || scan.busy} onClick={() => void sendRaw(raw)}>
            Send
          </button>
        </div>
        <label className="mt-3 flex min-h-11 items-center gap-3 text-sm">
          <input type="checkbox" checked={scan.showRaw} onChange={(event) => setShowRaw(event.target.checked)} />
          Show every byte in the messages
        </label>
      </details>
    </div>
  );
}

/** Compact live list of anomalies noticed during this connection. */
function LiveAnomalies() {
  const anomalies = useScan((s) => s.anomalies);
  const status = useScan((s) => s.status);
  if (!anomalies.length || status === "idle") return null;
  const latest = anomalies[anomalies.length - 1];
  const issues = anomalies.filter((a) => a.level === "issue").length;
  return (
    <details className="rounded-lg border border-line bg-surface px-4 py-2" data-testid="live-anomalies">
      <summary className="flex min-h-9 cursor-pointer flex-wrap items-center gap-2 text-sm">
        <span
          className={
            "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold " +
            (issues ? "border-red-500/70 bg-red-500/15 text-red-300" : "border-amber-400/70 bg-amber-400/15 text-amber-300")
          }
        >
          {anomalies.length} anomal{anomalies.length === 1 ? "y" : "ies"}
        </span>
        <span className="text-muted">
          Latest: {latest.label} at {fmtDuration(latest.t)} · {latest.detail}
        </span>
      </summary>
      <ul className="mt-2 flex max-h-48 flex-col gap-1 overflow-auto text-sm">
        {[...anomalies].reverse().map((a, i) => (
          <li key={i} className="flex flex-wrap gap-3">
            <span className="w-14 tabular-nums text-muted">{fmtDuration(a.t)}</span>
            <span className="font-semibold">{a.label}</span>
            <span className="text-muted">{a.detail}</span>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-xs text-muted">Open the Drive Report tab to see these on the charts.</p>
    </details>
  );
}

function connectedReady(status: string) {
  return status === "ready";
}

function GaugeCard({
  pid,
  value,
  held,
  history,
}: {
  pid: number;
  value: number | string | undefined;
  held: boolean;
  history?: number[];
}) {
  const speedHalf = useScan((s) => s.speedHalf);
  const param = PARAMS.find((item) => item.pid === pid);
  if (!param) return null;
  const shown = value === undefined ? { primary: "—", secondary: param.unit } : presentScaled(pid, value, { speedHalf });
  const compact = shown.primary.length > 8;
  const lowBattery = pid === 0x0a && typeof value === "number" && (value < 12 || value > 15.3);
  const hot = pid === 0x05 && typeof value === "number" && value >= 230;
  return (
    <article className={`rounded-lg border border-line bg-surface p-3 ${pid === 0x11 ? "col-span-2 md:col-span-1" : ""}`}>
      <h3 className="text-sm text-muted">{param.name}</h3>
      <p className={`mt-2 tabular-nums ${compact ? "text-xl font-semibold leading-tight" : "font-display text-5xl leading-none"} ${lowBattery || hot ? "text-warn" : "text-fg"}`}>
        {shown.primary}
      </p>
      <p className="mt-2 text-sm text-accent">{held ? "Held" : shown.secondary || " "}</p>
      {history && history.length > 1 ? <O2Trace history={history} /> : null}
      {param.hint ? <p className="mt-2 text-sm text-muted">{param.hint}</p> : null}
    </article>
  );
}

function O2Trace({ history }: { history: number[] }) {
  return (
    <div className="mt-3 flex h-10 items-end gap-px" aria-hidden="true">
      {history.map((volt, index) => (
        <span
          key={`${index}-${volt}`}
          className={volt >= 0.45 ? "w-1 bg-accent" : "w-1 bg-line"}
          style={{ height: `${Math.max(8, Math.min(100, volt * 100))}%` }}
        />
      ))}
    </div>
  );
}

function CodesPanel({ onErase, onResetTrim }: { onErase: () => void; onResetTrim: () => void }) {
  const codes = useScan((s) => s.codes);
  const transport = useScan((s) => s.transport);
  const status = useScan((s) => s.status);
  const busy = useScan((s) => s.busy);
  const ready = status === "ready" && !busy;
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-2">
        <button type="button" className={buttonClass("accent")} disabled={!ready} onClick={() => void readCodes()}>
          Read fault codes
        </button>
        <button type="button" className={buttonClass("danger")} disabled={!ready} onClick={onErase}>
          Erase fault codes
        </button>
        <button type="button" className={buttonClass("quiet")} disabled={!ready} onClick={onResetTrim}>
          Reset fuel trim
        </button>
      </div>
      <p className="text-sm text-muted">
        Reset fuel trim sends 23 02 and puts learned trim back to neutral without erasing stored codes. Erasing codes also resets trim. Don’t do either before a drive you want to compare with an earlier one.
      </p>
      {transport === "demo" ? <p className="text-sm text-muted">Demo codes are invented so you can see the layout.</p> : null}
      {codes === null ? (
        <p className="text-muted">Nothing read yet. Connect, key on, then read.</p>
      ) : codes.items.length === 0 ? (
        <p className="rounded-lg border border-line bg-surface p-4">No stored fault codes. Checksum {codes.ok ? "OK" : "BAD"}.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {codes.items.map((item) => (
            <li key={item.code} className="rounded-lg border border-line bg-surface p-4">
              <p className="font-mono text-3xl tabular-nums text-accent">{item.code.toString(16).toUpperCase().padStart(2, "0")}</p>
              <p className="mt-1">{item.text}</p>
            </li>
          ))}
        </ul>
      )}
      {codes ? <p className="text-sm text-muted">Raw {codes.raw} · checksum {codes.ok ? "OK" : "BAD"}</p> : null}
    </section>
  );
}

function TestsPanel({
  disabled,
  onRun,
  onHoldIdle,
}: {
  disabled: boolean;
  onRun: (id: number, seconds: number, force: boolean) => void;
  onHoldIdle: (rpm: number) => void;
}) {
  const [id, setId] = useState(ACTUATORS[0]?.id ?? 0x33);
  const [seconds, setSeconds] = useState(3);
  const [force, setForce] = useState(false);
  const [idleRpm, setIdleRpm] = useState(900);
  const [memoryAddr, setMemoryAddr] = useState("8002");
  const busy = useScan((s) => s.busy);
  const idleHoldRpm = useScan((s) => s.idleHoldRpm);
  const memoryRead = useScan((s) => s.memoryRead);
  const spec = ACTUATORS.find((item) => item.id === id) ?? ACTUATORS[0];
  const parsedAddr = Number.parseInt(memoryAddr, 16);
  return (
    <section className="flex max-w-xl flex-col gap-6">
      <div className="flex flex-col gap-4">
      <p>
        These switch real hardware: the fuel pump, an injector, a coil, a fan. Key on, engine off, a few seconds, and only the one you mean.
      </p>
      <label className="flex flex-col gap-1 text-sm text-muted">
        Test
        <select
          className="min-h-11 rounded-lg border border-line bg-bg px-3 text-fg"
          value={id}
          onChange={(event) => setId(Number(event.target.value))}
        >
          {ACTUATORS.map((item) => (
            <option key={item.id} value={item.id}>
              {item.id.toString(16).toUpperCase().padStart(2, "0")} — {item.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm text-muted">
        Seconds
        <input
          type="number"
          min={1}
          max={10}
          value={seconds}
          onChange={(event) => setSeconds(Math.min(10, Math.max(1, Number(event.target.value) || 1)))}
          className="min-h-11 rounded-lg border border-line bg-bg px-3 text-fg"
        />
      </label>
      <p className="rounded-lg border border-line bg-surface p-4 text-sm">{spec?.caution}</p>
      <label className="flex min-h-11 items-start gap-3 text-sm">
        <input type="checkbox" checked={force} onChange={(event) => setForce(event.target.checked)} className="mt-1" />
        The engine is running and I still want this test
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={buttonClass("danger")}
          disabled={disabled || !spec}
          onClick={() => spec && onRun(spec.id, seconds, force)}
        >
          Run test
        </button>
        <button type="button" className={buttonClass("quiet")} disabled={!busy} onClick={requestActuatorStop}>
          Stop now
        </button>
      </div>
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4">
        <h2 className="font-display text-2xl uppercase">Idle hold</h2>
        <p className="text-sm text-muted">
          Asks the computer to hold an idle speed (SCI 19). Park only, parking brake on. The page resends the request while live data is running. Stop, or leave this page’s live session, and the computer returns to its own idle.
        </p>
        <label className="flex flex-col gap-1 text-sm text-muted">
          Target RPM
          <input
            type="number"
            min={400}
            max={2000}
            step={8}
            value={idleRpm}
            onChange={(event) => setIdleRpm(Math.min(2000, Math.max(400, Number(event.target.value) || 400)))}
            className="min-h-11 rounded-lg border border-line bg-bg px-3 text-fg"
          />
        </label>
        {idleHoldRpm !== null ? (
          <p className="text-sm" data-testid="idle-hold-status">
            Holding near {idleHoldRpm} rpm.
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={buttonClass("danger")} disabled={disabled} onClick={() => onHoldIdle(idleRpm)}>
            Hold idle
          </button>
          <button type="button" className={buttonClass("quiet")} disabled={idleHoldRpm === null} onClick={stopIdleHold}>
            Stop idle hold
          </button>
        </div>
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4">
        <h2 className="font-display text-2xl uppercase">Memory byte</h2>
        <p className="text-sm text-muted">
          Reads one read-only byte (SCI 15). The part number lives at 8002–8005. This is a single-byte peek, not a program dump.
        </p>
        <label className="flex flex-col gap-1 text-sm text-muted">
          Address (hex)
          <input
            value={memoryAddr}
            onChange={(event) => setMemoryAddr(event.target.value.replace(/[^0-9a-fA-F]/g, "").slice(0, 4))}
            className="min-h-11 rounded-lg border border-line bg-bg px-3 font-mono text-fg"
            spellCheck={false}
            aria-label="Memory address in hex"
          />
        </label>
        <button
          type="button"
          className={buttonClass("quiet")}
          disabled={disabled || !Number.isFinite(parsedAddr)}
          onClick={() => void readMemoryAddress(parsedAddr)}
        >
          Read byte
        </button>
        {memoryRead ? (
          <p className="font-mono text-sm" data-testid="memory-read-result">
            ${memoryRead.address.toString(16).toUpperCase().padStart(4, "0")} = {memoryRead.value.toString(16).toUpperCase().padStart(2, "0")} ({memoryRead.value})
          </p>
        ) : null}
      </div>
    </section>
  );
}

function Confirm({
  ask,
  demo,
  onCancel,
  onConfirm,
}: {
  ask: "erase" | "trim" | { idle: number } | { id: number; seconds: number; force: boolean };
  demo: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const idleAsk = typeof ask === "object" && "idle" in ask ? ask : null;
  const actuatorAsk = typeof ask === "object" && "id" in ask ? ask : null;
  const actuator = actuatorAsk ? ACTUATORS.find((item) => item.id === actuatorAsk.id) : null;
  const title =
    ask === "erase"
      ? "Erase stored codes?"
      : ask === "trim"
        ? "Reset fuel trim?"
        : idleAsk
          ? `Hold idle near ${Math.round(idleAsk.idle / 8) * 8} rpm?`
          : `Run ${actuator?.name ?? "test"}?`;
  const detail =
    ask === "erase"
      ? "This clears the stored fault codes. On a real Jeep it also puts the learned fuel trim back to neutral, and the engine relearns on the next drive."
      : ask === "trim"
        ? "This sends 23 02 and puts learned fuel trim back to neutral. Stored fault codes stay. The engine relearns on the next drive. Don’t do this before a drive you want to compare with an earlier one."
        : idleAsk
          ? "Park only, parking brake on, wheels blocked. The computer holds this idle only while the page keeps resending the request. Stop idle hold, stop live, or disconnect and it returns to its own idle."
          : `${actuator?.caution ?? ""} Key on, engine off. The page sends the stop command when the time is up, or when you press Stop now.`;
  const confirmLabel = ask === "erase" ? "Erase" : ask === "trim" ? "Reset trim" : idleAsk ? "Hold idle" : "Run it";
  const danger = ask === "erase" || ask === "trim" || Boolean(idleAsk);
  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-bg/80 p-4 sm:items-center" role="presentation" onClick={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        className="w-full max-w-md rounded-lg border border-line bg-surface p-4"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="confirm-title" className="font-display text-3xl uppercase">
          {title}
        </h2>
        <p className="mt-2 text-sm">{detail}</p>
        {demo ? <p className="mt-2 text-sm text-muted">This is the demo Jeep. Nothing in a real engine computer changes.</p> : null}
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className={buttonClass("quiet")} autoFocus onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={buttonClass(danger ? "danger" : "accent")} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

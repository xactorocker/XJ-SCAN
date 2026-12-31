import { useEffect, useRef, useState } from "react";
import { Maximize, Minimize } from "lucide-react";
import { presentScaled } from "@/lib/xj/catalog";
import { setDriveView, toggleLive, useScan } from "@/lib/xj/session";
import { DriverSetupPanel, DriverTiles, ShiftLightBar, useDriverRunner } from "./driver-features";

const button =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-line bg-raised px-4 text-sm font-semibold text-fg transition-opacity duration-200 disabled:opacity-40";

function num(value: number | string | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function Tile({
  label,
  value,
  unit,
  note,
  warn,
  testId,
}: {
  label: string;
  value: string;
  unit?: string;
  note?: string;
  warn?: boolean;
  testId: string;
}) {
  return (
    <div
      data-testid={testId}
      className={
        "flex min-h-40 flex-col justify-between rounded-lg border p-4 sm:min-h-52 sm:p-5 " +
        (warn ? "border-accent bg-accent/20" : "border-line bg-surface")
      }
    >
      <p className="text-base font-semibold uppercase tracking-wide text-muted sm:text-lg">{label}</p>
      <p className="font-display text-6xl leading-none tabular-nums sm:text-7xl lg:text-8xl">
        {value}
        {unit ? <span className="ml-2 font-sans text-xl text-muted sm:text-2xl">{unit}</span> : null}
      </p>
      <p className={"min-h-6 text-sm sm:text-base " + (warn ? "font-semibold text-warn" : "text-muted")}>{note ?? "\u00a0"}</p>
    </div>
  );
}

/** Big-number, passenger-seat-readable view of the six most useful readings. */
export function DriveViewPanel() {
  const scan = useScan();
  const box = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  useDriverRunner();

  useEffect(() => {
    setDriveView(true);
    const onChange = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => {
      setDriveView(false);
      document.removeEventListener("fullscreenchange", onChange);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, []);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void box.current?.requestFullscreen?.().catch(() => {});
  };

  const rpm = num(scan.values[0x11]);
  const coolant = num(scan.values[0x05]);
  const battery = num(scan.values[0x0a]);
  const ltft = num(scan.values[0x0e]);
  const o2 = num(scan.values[0x02]);
  const target = num(scan.values[0x24]);
  const map = num(scan.values[0x0b]);

  const coolantHot = coolant !== null && coolant >= 210;
  const batteryLow = battery !== null && battery < 12.8 && rpm !== null && rpm > 400;
  const ltftShown = ltft !== null ? presentScaled(0x0e, ltft) : null;
  const delta = battery !== null && target !== null ? battery - target : null;

  const ready = scan.status === "ready";

  return (
    <div ref={box} className="flex flex-col gap-4 bg-bg text-fg" data-testid="drive-view">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto font-display text-3xl uppercase">Drive view</h2>
        <button type="button" className={button} disabled={!ready || scan.busy} onClick={toggleLive}>
          {scan.live ? "Stop live" : "Start live"}
        </button>
        <span
          className={
            "inline-flex min-h-9 items-center rounded-full border px-3 text-sm font-semibold " +
            (scan.logging ? "border-emerald-500/70 bg-emerald-500/15 text-emerald-300" : "border-line text-muted")
          }
          data-testid="drive-view-log"
        >
          {scan.logging ? "Logging · " + scan.rows.length + " rows" : "Not logging"}
        </span>
        <button type="button" className={button} onClick={toggleFullscreen}>
          {fullscreen ? <Minimize className="size-4" aria-hidden="true" /> : <Maximize className="size-4" aria-hidden="true" />}
          {fullscreen ? "Exit fullscreen" : "Fullscreen"}
        </button>
      </div>

      <ShiftLightBar />

      {!ready ? <p className="text-sm text-muted">Connect the Nano or try the demo to see live numbers.</p> : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 lg:gap-4">
        <Tile testId="dv-rpm" label="RPM" value={rpm !== null ? String(Math.round(rpm)) : "—"} unit="rpm" />
        <Tile
          testId="dv-coolant"
          label="Coolant"
          value={coolant !== null ? String(Math.round(coolant)) : "—"}
          unit="°F"
          warn={coolantHot}
          note={coolantHot ? "Hot: 210 °F or more" : undefined}
        />
        <Tile
          testId="dv-battery"
          label="Battery"
          value={battery !== null ? battery.toFixed(2) : "—"}
          unit="V"
          warn={batteryLow}
          note={batteryLow ? "Low: under 12.8 V while running" : undefined}
        />
        <Tile
          testId="dv-ltft"
          label="Long-term fuel trim"
          value={ltftShown ? ltftShown.primary : "—"}
          unit="counts"
          note={ltftShown ? ltftShown.secondary.replace(" · counts", "") : undefined}
        />
        <Tile testId="dv-o2" label="O2 sensor" value={o2 !== null ? o2.toFixed(3) : "—"} unit="V" />
        {target !== null ? (
          <Tile
            testId="dv-charge"
            label="Charge Δ"
            value={delta !== null ? (delta > 0 ? "+" : delta < 0 ? "−" : "") + Math.abs(delta).toFixed(2) : "—"}
            unit="V"
            note={"Target " + target.toFixed(2) + " V"}
          />
        ) : (
          <Tile
            testId="dv-charge"
            label="MAP"
            value={map !== null ? map.toFixed(1) : "—"}
            unit="psi"
            note="Target charging voltage not polled"
          />
        )}
        <DriverTiles />
      </div>

      <DriverSetupPanel />
    </div>
  );
}

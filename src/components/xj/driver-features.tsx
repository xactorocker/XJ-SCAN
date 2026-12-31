import { useEffect, useRef, useState } from "react";
import { useScan } from "@/lib/xj/session";
import {
  AXLE_PRESETS,
  DEFAULT_DRIVER_SETTINGS,
  INJECTOR_PRESETS,
  TIRE_PRESETS,
  formatMpg,
  resetTrip,
  calibrateGear,
  resetLearnedGearing,
  tickDriver,
  updateDriverSettings,
  useDriver,
  type DriverReadout,
  type ShiftMode,
  type ShiftState,
} from "@/lib/xj/driver";

function num(value: number | string | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

let runners = 0;

/** Keeps the gear / shift / MPG calculation running while any driver view is mounted. */
export function useDriverRunner() {
  useEffect(() => {
    runners += 1;
    const id = window.setInterval(() => {
      const scan = useScan.getState();
      const live = scan.status === "ready" && scan.live && scan.pcmTalking;
      const rawSpeed = num(scan.values[0x41]);
      tickDriver({
        rpm: num(scan.values[0x11]),
        mph: rawSpeed === null ? null : scan.speedHalf ? rawSpeed / 2 : rawSpeed,
        map: num(scan.values[0x0b]),
        tps: num(scan.values[0x07]),
        iat: num(scan.values[0x1b]),
        live,
        // The poll loop supplies time-aligned RPM and speed. This timer keeps
        // MPG and the trip moving, but must not mix held RPM with held speed.
        ratioFresh: false,
      });
    }, 250);
    return () => {
      window.clearInterval(id);
      runners -= 1;
    };
  }, []);
}

let audio: AudioContext | null = null;

function beep(freq: number, ms: number, delay = 0) {
  try {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    audio ??= new Ctor();
    if (audio.state === "suspended") void audio.resume().catch(() => {});
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    const start = audio.currentTime + delay;
    osc.type = "square";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.18, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + ms / 1000);
    osc.connect(gain).connect(audio.destination);
    osc.start(start);
    osc.stop(start + ms / 1000 + 0.02);
  } catch {
    // audio unavailable
  }
}

/** Plays a short chime when the shift light turns on (if enabled). */
function useShiftChime(shift: ShiftState) {
  const chime = useDriver((s) => s.settings.chime);
  const previous = useRef<ShiftState>("idle");
  useEffect(() => {
    const before = previous.current;
    previous.current = shift;
    if (!chime) return;
    if (shift === "eco" && before !== "eco") beep(880, 160);
    if (shift === "shift" && before !== "shift") {
      beep(1320, 120);
      beep(1320, 120, 0.18);
    }
  }, [shift, chime]);
}

const SHIFT_TEXT: Record<ShiftState, string> = {
  idle: "Shift light",
  eco: "UPSHIFT ▲",
  pre: "GET READY",
  shift: "SHIFT!",
};

/** Full-width shift light bar for Drive View. */
export function ShiftLightBar() {
  const readout = useDriver((s) => s.readout);
  const mode = useDriver((s) => s.settings.mode);
  useShiftChime(readout.shift);
  const state = mode === "off" ? "idle" : readout.shift;
  const styles: Record<ShiftState, string> = {
    idle: "border-line bg-surface text-muted",
    eco: "border-emerald-500/70 bg-emerald-500/15 text-emerald-300",
    pre: "border-amber-400/70 bg-amber-400/15 text-amber-300",
    shift: "shift-pulse border-red-500/70 bg-danger text-danger-fg",
  };
  return (
    <div
      data-testid="shift-light-bar"
      data-shift={state}
      role="status"
      aria-live="polite"
      className={
        "flex min-h-16 w-full items-center justify-center gap-4 rounded-lg border-2 px-4 py-3 transition-colors duration-150 sm:min-h-20 " +
        styles[state]
      }
    >
      <span className={"font-display uppercase tracking-wide " + (state === "idle" ? "text-xl sm:text-2xl" : "text-4xl sm:text-5xl")}>
        {mode === "off" ? "Shift light off" : SHIFT_TEXT[state]}
      </span>
      {readout.rpm !== null && state !== "idle" ? (
        <span className="text-lg font-semibold tabular-nums sm:text-xl">{Math.round(readout.rpm)} rpm</span>
      ) : null}
    </div>
  );
}

function DriverTile({
  label,
  value,
  unit,
  note,
  testId,
  big,
}: {
  label: string;
  value: string;
  unit?: string;
  note?: string;
  testId: string;
  big?: boolean;
}) {
  return (
    <div
      data-testid={testId}
      className="flex min-h-40 flex-col justify-between rounded-lg border border-line bg-surface p-4 sm:min-h-52 sm:p-5"
    >
      <p className="text-base font-semibold uppercase tracking-wide text-muted sm:text-lg">{label}</p>
      <p className={"font-display leading-none tabular-nums " + (big ? "text-8xl sm:text-9xl" : "text-6xl sm:text-7xl lg:text-8xl")}>
        {value}
        {unit ? <span className="ml-2 font-sans text-xl text-muted sm:text-2xl">{unit}</span> : null}
      </p>
      <p className="min-h-6 text-sm text-muted sm:text-base">{note ?? "\u00a0"}</p>
    </div>
  );
}

function gearNote(readout: DriverReadout): string {
  if (!readout.hasData) return "Waiting for live data";
  if (readout.mph !== null && readout.mph < 2) return "Stopped / neutral";
  if (readout.gearNumber === null) return "Clutch, neutral, or between gears";
  return readout.rpmPerMph !== null ? Math.round(readout.rpmPerMph) + " rpm per mph" : "";
}

/** Gear + Instant MPG + Trip MPG tiles for Drive View. */
export function DriverTiles() {
  const readout = useDriver((s) => s.readout);
  const speed = readout.mph;
  return (
    <>
      <DriverTile testId="dv-gear" label="Gear" value={readout.gear} note={gearNote(readout)} big />
      <DriverTile
        testId="dv-instant-mpg"
        label="Instant MPG (est.)"
        value={formatMpg(readout.instantMpg, readout.decel)}
        unit="mpg"
        note={
          readout.decel
            ? "Coasting, throttle closed"
            : speed !== null && readout.hasData
              ? Math.round(speed) + " mph · MAP-based estimate"
              : "MAP-based estimate"
        }
      />
      <DriverTile
        testId="dv-trip-mpg"
        label="Trip MPG (est.)"
        value={formatMpg(readout.tripMpg)}
        unit="mpg"
        note={readout.tripMiles.toFixed(1) + " mi · " + readout.tripGallons.toFixed(2) + " gal"}
      />
    </>
  );
}

const pill =
  "inline-flex min-h-10 items-center justify-center rounded-lg border px-3 text-sm font-semibold transition-colors";
const pillOn = "border-accent bg-accent/20 text-fg";
const pillOff = "border-line bg-raised text-muted";
const field = "min-h-10 w-24 rounded-lg border border-line bg-bg px-3 text-fg tabular-nums";

function NumberSetting({
  label,
  value,
  presets,
  suffix,
  min,
  max,
  step,
  onChange,
  testId,
}: {
  label: string;
  value: number;
  presets?: readonly number[];
  suffix?: string;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  testId: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const parsed = Number(text);
    if (Number.isFinite(parsed) && text.trim() !== "") onChange(parsed);
    else setText(String(value));
  };
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <span className="text-sm font-semibold text-muted">{label}</span>
      <div className="flex flex-wrap items-center gap-2">
        {presets?.map((preset) => (
          <button
            key={preset}
            type="button"
            aria-pressed={Math.abs(preset - value) < 0.001}
            className={pill + " " + (Math.abs(preset - value) < 0.001 ? pillOn : pillOff)}
            onClick={() => onChange(preset)}
          >
            {preset}
            {suffix ?? ""}
          </button>
        ))}
        <input
          type="number"
          inputMode="decimal"
          aria-label={label + " custom value"}
          className={field}
          min={min}
          max={max}
          step={step}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
          }}
        />
      </div>
    </div>
  );
}

const MODES: { id: ShiftMode; label: string }[] = [
  { id: "both", label: "Both" },
  { id: "economy", label: "Economy" },
  { id: "high", label: "High-RPM" },
  { id: "off", label: "Off" },
];


function GearCalibrationControls() {
  const readout = useDriver((s) => s.readout);
  const [note, setNote] = useState("");
  return (
    <div className="mt-3 rounded-lg border border-line bg-raised p-3" data-testid="gear-calibration">
      <p className="font-semibold" data-testid="gearing-status">
        {readout.gearingLabel}
        {readout.gearScale > 0 ? " · " + readout.gearScale.toFixed(1) + " rpm per mph in 4th" : ""}
      </p>
      <p className="mt-1 text-sm text-muted">
        While cruising steadily, tap the gear you are actually in. Axle ratio and tire size are only the starting estimate.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {[1, 2, 3, 4, 5].map((gear) => (
          <button
            key={gear}
            type="button"
            className={pill + " " + pillOff}
            data-testid={"calibrate-gear-" + gear}
            onClick={() => {
              const ok = calibrateGear(gear);
              setNote(ok ? "Locked to " + gear + "." : "Cruise steadily, then tap your gear.");
            }}
          >
            I&apos;m in {gear}
          </button>
        ))}
        <button
          type="button"
          className={pill + " " + pillOff}
          data-testid="reset-gearing"
          onClick={() => {
            resetLearnedGearing();
            setNote("Learned gearing reset.");
          }}
        >
          Reset learned gearing
        </button>
      </div>
      {note ? <p className="mt-2 text-sm text-muted" data-testid="gear-calibration-note">{note}</p> : null}
    </div>
  );
}

/** Collapsible Manual / MPG setup. */
export function DriverSetupPanel() {
  const settings = useDriver((s) => s.settings);
  const readout = useDriver((s) => s.readout);
  const speedHalf = useScan((s) => s.speedHalf);
  return (
    <details className="rounded-lg border border-line bg-surface p-4" data-testid="driver-setup">
      <summary className="min-h-11 cursor-pointer font-semibold">Manual / MPG Setup</summary>
      <GearCalibrationControls />
      <div className="mt-3 grid gap-4 md:grid-cols-2">
        <NumberSetting
          testId="setup-axle"
          label="Axle ratio"
          value={settings.axleRatio}
          presets={AXLE_PRESETS}
          min={2}
          max={6.5}
          step={0.01}
          onChange={(axleRatio) => updateDriverSettings({ axleRatio })}
        />
        <NumberSetting
          testId="setup-tire"
          label="Tire diameter"
          value={settings.tireInches}
          presets={TIRE_PRESETS}
          suffix={'"'}
          min={20}
          max={45}
          step={0.5}
          onChange={(tireInches) => updateDriverSettings({ tireInches })}
        />
        <NumberSetting
          testId="setup-eco-rpm"
          label="Economy upshift RPM"
          value={settings.ecoRpm}
          min={1200}
          max={4000}
          step={50}
          onChange={(ecoRpm) => updateDriverSettings({ ecoRpm })}
        />
        <NumberSetting
          testId="setup-shift-rpm"
          label="High-RPM shift point (2500–5200)"
          value={settings.shiftRpm}
          min={2500}
          max={5200}
          step={50}
          onChange={(shiftRpm) => updateDriverSettings({ shiftRpm })}
        />
        <div className="flex flex-col gap-2" data-testid="setup-mode">
          <span className="text-sm font-semibold text-muted">Shift light mode</span>
          <div className="flex flex-wrap gap-2">
            {MODES.map((mode) => (
              <button
                key={mode.id}
                type="button"
                aria-pressed={settings.mode === mode.id}
                className={pill + " " + (settings.mode === mode.id ? pillOn : pillOff)}
                onClick={() => updateDriverSettings({ mode: mode.id })}
              >
                {mode.label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-2">
          <span className="text-sm font-semibold text-muted">Shift chime</span>
          <button
            type="button"
            role="switch"
            aria-checked={settings.chime}
            data-testid="setup-chime"
            className={pill + " self-start " + (settings.chime ? pillOn : pillOff)}
            onClick={() => {
              const chime = !settings.chime;
              updateDriverSettings({ chime });
              if (chime) beep(880, 120);
            }}
          >
            Chime: {settings.chime ? "On" : "Off"}
          </button>
        </div>
        <NumberSetting
          testId="setup-injector"
          label="Injector size (lb/hr)"
          value={settings.injectorLbHr}
          presets={INJECTOR_PRESETS}
          min={5}
          max={80}
          step={0.5}
          onChange={(injectorLbHr) => updateDriverSettings({ injectorLbHr })}
        />
        <div className="flex flex-col gap-2">
          <span className="text-sm font-semibold text-muted">Trip</span>
          <button type="button" className={pill + " self-start " + pillOff} data-testid="reset-trip" onClick={resetTrip}>
            Reset Trip ({readout.tripMiles.toFixed(1)} mi)
          </button>
        </div>
      </div>
      <p className="mt-4 text-sm text-muted">
        Gear is worked out from RPM ÷ mph against the AX-15 ratios (3.83 / 2.33 / 1.44 / 1.00 / 0.79), your axle ratio and tire
        diameter. Speed comes from 0x41{speedHalf ? " with the ÷ 2 XJ fix applied" : " as reported (÷ 2 fix is off)"}.
      </p>
      <p className="mt-2 text-sm text-muted">
        MPG is a MAP-based speed-density estimate (est.): the SBEC parameter list in this app has no verified injector pulse width
        reading, so it uses MAP, RPM and intake air temp for the 4.0L (VE ≈ 0.78, 14.7:1, 6.15 lb/gal). Treat it as a trend, not a
        fuel-pump measurement. Injector size is saved for when a pulse-width reading is available; it does not change the estimate.
        Defaults: axle {DEFAULT_DRIVER_SETTINGS.axleRatio}, {DEFAULT_DRIVER_SETTINGS.tireInches}&quot; tires.
      </p>
    </details>
  );
}

/** Compact Gear / Shift / MPG strip for the Live and Gauges views. */
export function DriverStrip() {
  useDriverRunner();
  const readout = useDriver((s) => s.readout);
  const mode = useDriver((s) => s.settings.mode);
  useShiftChime(readout.shift);
  const state = mode === "off" ? "idle" : readout.shift;
  const shiftClass: Record<ShiftState, string> = {
    idle: "border-line bg-raised text-muted",
    eco: "border-emerald-500/70 bg-emerald-500/15 text-emerald-300",
    pre: "border-amber-400/70 bg-amber-400/15 text-amber-300",
    shift: "shift-pulse border-red-500/70 bg-danger text-danger-fg",
  };
  const cell = "flex min-w-24 flex-col rounded-lg border border-line bg-raised px-3 py-2";
  return (
    <div
      data-testid="driver-strip"
      className="flex flex-wrap items-stretch gap-2 rounded-lg border border-line bg-surface p-3"
    >
      <div className={cell} data-testid="strip-gear">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted">Gear</span>
        <span className="font-display text-3xl leading-none tabular-nums">{readout.gear}</span>
      </div>
      <div
        className={"flex min-w-32 flex-col justify-center rounded-lg border px-3 py-2 " + shiftClass[state]}
        data-testid="strip-shift"
        data-shift={state}
      >
        <span className="text-xs font-semibold uppercase tracking-wide opacity-80">Shift light</span>
        <span className="text-lg font-bold">{mode === "off" ? "Off" : state === "idle" ? "—" : SHIFT_TEXT[state]}</span>
      </div>
      <div className={cell} data-testid="strip-instant-mpg">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted">Instant MPG (est.)</span>
        <span className="font-display text-3xl leading-none tabular-nums">{formatMpg(readout.instantMpg, readout.decel)}</span>
      </div>
      <div className={cell} data-testid="strip-trip-mpg">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted">Trip MPG (est.)</span>
        <span className="font-display text-3xl leading-none tabular-nums">{formatMpg(readout.tripMpg)}</span>
      </div>
      <div className={cell} data-testid="strip-trip">
        <span className="text-xs font-semibold uppercase tracking-wide text-muted">Trip</span>
        <span className="text-lg font-semibold tabular-nums">
          {readout.tripMiles.toFixed(1)} mi · {readout.tripGallons.toFixed(2)} gal
        </span>
      </div>
      <p className="basis-full text-xs text-muted">MAP-based estimated MPG. Setup is on the Drive View tab.</p>
    </div>
  );
}

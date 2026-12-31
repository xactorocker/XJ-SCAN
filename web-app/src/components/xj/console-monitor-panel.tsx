import { Download } from "lucide-react";
import { previewPathPrefix } from "@/lib/preview-path-prefix";

function fileHref(path: string) {
  if (typeof window === "undefined") return path;
  const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) ?? "";
  return `${prefix}${path}`;
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-surface p-4">
      <h3 className="font-display text-2xl uppercase tracking-wide text-fg">{title}</h3>
      <div className="mt-3 flex flex-col gap-3 text-fg">{children}</div>
    </section>
  );
}

function DownloadLink({ file, label, primary }: { file: string; label: string; primary?: boolean }) {
  return (
    <a
      href={fileHref(`/diag/${file}`)}
      download={file}
      className={
        primary
          ? "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent px-4 font-semibold text-accent-fg"
          : "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-line bg-raised px-4 font-semibold text-fg"
      }
    >
      <Download className="size-4" aria-hidden="true" />
      {label}
    </a>
  );
}

const BOM: [string, string][] = [
  ["ESP32-C3 SuperMini", "Runs the monitor on its own, no laptop needed."],
  ["2.42\" 128×64 SSD1309 OLED", "SPI 7-pin by default. The firmware also has an I2C option."],
  ["EC11 rotary encoder with push switch", "Turn to change pages, press to read codes, hold to dim."],
  ["12 V → 5 V buck converter", "Automotive rated. Fed from a switched (ignition-on) 12 V circuit through a 1 A fuse, with a TVS diode across its input."],
  ["10 kΩ + 20 kΩ resistors", "Divider that drops the 5 V SCI-TX line to 3.3 V for the ESP32. No pull-up on that line."],
  ["Printed panel + 10° bezel", "ASA is best for cabin heat and sun; PETG is fine."],
];

const PAGES: [string, string][] = [
  ["1 · Main Drive", "RPM (0x11), Coolant °F (0x05), O2 V (0x02), LTFT % (0x0E)"],
  ["2 · Charging & Temp", "Battery V (0x0A), Target charging V (0x24), Batt/Amb temp °F (0x2D), MAP psi (0x0B)"],
  ["3 · Fuel, Spark & Air", "LTFT counts (0x0E), Idle fuel adapt (0x0D), Spark ° (0x15), TPS V (0x07), IAT °F (0x1B)"],
  ["4 · Speed, Gear & Shift", "Speed mph (0x41, XJ ÷2 fix), RPM (0x11), calculated AX-15 gear (N / 1–5), and ECO / SHIFT bar using MAP & TPS."],
  ["5 · Fault Codes", "Press the knob to ask for stored codes (0x10). Shows each code in hex with the same text as the Codes tab."],
  ["6 · Brightness", "Turn the knob for 10–100 % in 10 % steps. Press to save. The setting is kept after key-off."],
];

const PINS: [string, string, string][] = [
  ["5V", "Buck 5 V output", "Check the buck gives 5.0–5.2 V before connecting."],
  ["GND", "Buck GND + plug cavity 2", "All grounds joined."],
  ["GPIO20", "Plug cavity 4 (PCM transmit)", "Through the 10 kΩ / 20 kΩ divider. SCI RX."],
  ["GPIO21", "Plug cavity 3 (PCM receive)", "SCI TX, direct."],
  ["GPIO4", "OLED CLK / D0", "SPI clock"],
  ["GPIO6", "OLED MOSI / D1", "SPI data"],
  ["GPIO7", "OLED CS", ""],
  ["GPIO3", "OLED DC", ""],
  ["GPIO1", "OLED RES", ""],
  ["3V3", "OLED VCC", ""],
  ["GPIO0", "EC11 A", "Common pin to GND"],
  ["GPIO10", "EC11 B", ""],
  ["GPIO5", "EC11 SW", "Other side to GND"],
];

export function ConsoleMonitorPanel() {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted">
        A standalone gauge for the front tray of the lower center console. An ESP32-C3 reads the engine computer over the same
        SCI wires as the Nano and shows live data on a 2.42&quot; OLED. It does not connect to this page.
      </p>

      <img
        src={fileHref("/diag/xj_console_monitor_preview.png")}
        alt="Modified console blank panel: front, back and angled views, the 10 degree wedge bezel, and the bezel fitted on the panel."
        className="w-full rounded-lg border border-line bg-raised"
      />

      <div className="grid gap-2 sm:grid-cols-2">
        <DownloadLink file="xj_console_monitor_files.zip" label="Download all panel files (zip)" primary />
        <DownloadLink file="xj_console_monitor_firmware.zip" label="Download monitor firmware (zip)" />
        <DownloadLink file="xj_console_monitor_panel.stl" label="Panel STL" />
        <DownloadLink file="xj_console_monitor_wedge_bezel.stl" label="10° wedge bezel STL" />
      </div>

      <Card title="Parts and printing">
        <dl className="grid gap-3">
          {BOM.map(([name, note]) => (
            <div key={name} className="grid gap-1 sm:grid-cols-[16rem_1fr] sm:gap-3">
              <dt className="font-semibold">{name}</dt>
              <dd className="text-muted">{note}</dd>
            </div>
          ))}
        </dl>
        <p>
          <span className="font-semibold">Check the depth first:</span> you need at least 25 mm behind the panel for the encoder
          body and pins.
        </p>
        <p className="text-muted">
          The panel is the Thingiverse 7311588 blank (by tommysalami69, CC BY-SA) with a 57 × 30 mm window 13 mm left of centre, a
          1 mm deep pocket on the back for a 72 × 43 mm OLED board, four 2.4 mm mounting holes, and a 7.5 mm encoder hole 18 mm
          right of the board. The hole spacing of 66 × 37 mm is a guess, so measure your board and adjust{" "}
          <a className="underline" href={fileHref("/diag/make_console_monitor.py")} download="make_console_monitor.py">
            make_console_monitor.py
          </a>{" "}
          if needed.
        </p>
      </Card>

      <Card title="Screen pages and knob">
        <dl className="grid gap-3">
          {PAGES.map(([name, text]) => (
            <div key={name} className="grid gap-1 sm:grid-cols-[12rem_1fr] sm:gap-3">
              <dt className="font-semibold">{name}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
        <ul className="list-disc pl-5">
          <li>Turn the knob to change pages.</li>
          <li>Short press: on the codes page, reads codes (press again for the next code). On the brightness page, saves. Anywhere else, jumps to codes.</li>
          <li>Hold for about a second: opens brightness from any page.</li>
        </ul>
        <p className="text-muted">
          Page 2 is for the hot-idle charging question: compare actual battery voltage with the target the computer is asking for,
          next to battery temperature.
        </p>
      </Card>

      <Card title="Wiring">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-muted">
              <tr>
                <th className="py-1 pr-3 font-semibold">ESP32-C3</th>
                <th className="py-1 pr-3 font-semibold">Goes to</th>
                <th className="py-1 font-semibold">Note</th>
              </tr>
            </thead>
            <tbody>
              {PINS.map(([pin, to, note]) => (
                <tr key={pin + to} className="border-t border-line">
                  <td className="py-1 pr-3 font-semibold tabular-nums">{pin}</td>
                  <td className="py-1 pr-3">{to}</td>
                  <td className="py-1 text-muted">{note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          The computer&apos;s SCI lines are 5 V and the ESP32-C3 pins are 3.3 V only. Cavity 4 goes through a divider: 10 kΩ in
          series, then 20 kΩ from the ESP32 side down to ground. Do not add a pull-up to that line; on the test car a 1k pull-up
          stopped anything from being received.
        </p>
        <p className="text-warn">
          Cavity 6 on the diagnostic plug is 12 volts with the key on. Never connect a wire to it. Power the buck from a switched
          12 V circuit instead.
        </p>
      </Card>
    </div>
  );
}

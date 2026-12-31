import type { ReactNode } from "react";
import { Download } from "lucide-react";
import plugPhoto from "@/assets/plug.jpg";
import wiringDiagram from "@/assets/wiring.svg";
import bridgeSketch from "@/assets/xj_bridge.ino?raw";
import sniffSketch from "@/assets/xj_sniff.ino?raw";
import { previewPathPrefix } from "@/lib/preview-path-prefix";

function downloadText(filename: string, text: string) {
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function fileHref(path: string) {
  if (typeof window === "undefined") return path;
  const prefix = previewPathPrefix(window.location.hostname, window.location.pathname) ?? "";
  return `${prefix}${path}`;
}

function Step({ n, title, children }: { n: string; title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-surface p-4">
      <h3 className="font-display text-2xl uppercase tracking-wide text-fg">
        <span className="text-accent">{n}</span> {title}
      </h3>
      <div className="mt-3 flex flex-col gap-3 text-fg">{children}</div>
    </section>
  );
}

export function HookupPanel() {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted">
        One laptop, one Arduino Nano, three wires. Do these in order. Stop and tell me what you see if a step doesn’t match —
        don’t guess and don’t move a wire onto a different hole to “try it.”
      </p>

      <a
        href={fileHref("/diag/xj_diag_plug.zip")}
        download="xj_diag_plug.zip"
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent px-4 font-semibold text-accent-fg"
      >
        <Download className="size-4" aria-hidden="true" />
        Download the diagnostic plug
      </a>
      <a
        href={fileHref("/diag/xj_nano_minib.zip")}
        download="xj_nano_minib.zip"
        className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-line bg-raised px-4 font-semibold text-fg"
      >
        <Download className="size-4" aria-hidden="true" />
        Download the Mini-B Nano housing
      </a>

      <Step n="1" title="See the screen work, no car">
        <p>On the Live tab, press Try the demo. You should get a battery around 14 V, rpm around 700, and two made-up fault codes.</p>
        <p className="text-muted">Those codes are the fake Jeep, not yours. If the demo runs, the page is fine. Anything that fails after this is the Nano or the wires.</p>
      </Step>

      <Step n="2" title="Put the bridge program on the Nano">
        <p>The Nano is the little blue board. It needs a one-time program so the browser can speak Jeep. You do this in the Arduino app, once.</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <button
            type="button"
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-accent px-4 font-semibold text-accent-fg"
            onClick={() => downloadText("xj_bridge.ino", bridgeSketch)}
          >
            <Download className="size-4" aria-hidden="true" />
            Download XJ Bridge
          </button>
        <p className="text-muted">
          This download is XJ Bridge 1.2. Like 1.1, it can leave bridge mode and answer an identify request, so XJ Scan
          can reconnect after live data stops without needing the Nano to reset. Version 1.2 also uses the Nano’s onboard
          LED (D13): a slow blink (about once a second) means the bridge is waiting for XJ Scan, and a quick flicker means
          the engine computer is sending data. If the LED goes dark while connected, the computer stopped talking. If your
          Nano still has 1.0 or 1.1, upload this version once while parked.
        </p>
          <button
            type="button"
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-line bg-raised px-4 font-semibold text-fg"
            onClick={() => downloadText("xj_sniff.ino", sniffSketch)}
          >
            <Download className="size-4" aria-hidden="true" />
            Download sniff sketch
          </button>
        </div>
        <ol className="list-decimal pl-5 text-fg">
          <li>Install Arduino IDE from arduino.cc if you don’t have it.</li>
          <li>Open the downloaded file. If it offers to move it into a folder named xj_bridge, say yes.</li>
          <li>Tools → Board → Arduino AVR → Arduino Nano.</li>
          <li>Tools → Processor → ATmega328P (Old Bootloader). If upload says “not in sync,” switch to ATmega328P and try again.</li>
          <li>Plug the Nano in with a cable that carries data, not a charge-only phone cable.</li>
          <li>Tools → Port → the new port. Upload. Then close Serial Monitor. This page needs that port.</li>
        </ol>
        <p className="text-muted">No new port when you plug it in means the cable is charge-only. Try another.</p>
      </Step>

      <Step n="3" title="Three wires, no resistors">
        <img
          src={wiringDiagram}
          alt="Wiring diagram. Nano D11 goes to cavity 3, D10 to cavity 4, ground to cavity 2. Cavity 6 is 12 volts and stays empty."
          className="w-full rounded-lg border border-line bg-raised"
        />
        <ul className="flex flex-col gap-2">
          <li>
            <span className="font-semibold">Wire A</span> — Nano pin <span className="font-semibold">D10</span> — later, plug cavity 4, the wire the computer talks on.
          </li>
          <li>
            <span className="font-semibold">Wire B</span> — Nano pin <span className="font-semibold">D11</span> — later, cavity 3, the wire the computer listens on.
          </li>
          <li>
            <span className="font-semibold">Wire C</span> — Nano <span className="font-semibold">GND</span> — later, cavity 2, ground.
          </li>
        </ul>
        <p>No resistors. A 1k pull-up to 5 V on D10 holds the line high and the computer is never heard. Label A, B, and C with tape. Put a 1/4 inch male spade on the plug end of each.</p>
        <p className="text-muted">
          Bench check with a meter before the car: each spade beeps only to its own Nano pin, and no two wires beep to each other. With the Nano powered from USB, wire A must not show 5 V. If it does, a pull-up is still in the circuit. Take it out.
        </p>
      </Step>

      <Step n="4" title="Meter the plug before any wire goes in">
        <img
          src={plugPhoto}
          alt="The six-cavity diagnostic plug, numbered down each column: 1 and 2 on the left, 3 and 4 in the middle, 5 and 6 on the right."
          className="max-h-96 w-full rounded-lg border border-line object-contain"
        />
        <p>This photo is one 1994 Cherokee. Yours should look like it, but the voltages are what count, not the wire colors. On that car the ground and the 12 V cavity are the same black/white.</p>
        <ol className="list-decimal pl-5">
          <li>Key off. Black meter lead on battery negative. Meter on DC volts.</li>
          <li>Key on, engine off. Touch the red lead into every cavity that has metal in it and write the voltage down.</li>
          <li>You want: one ground (0 V, and it beeps to battery negative), one near 5 V, one near 0 V that is not ground, and one at battery voltage.</li>
        </ol>
        <dl className="grid gap-3">
          <div className="grid grid-cols-[3.5rem_1fr] gap-3">
            <dt className="font-display text-2xl text-accent">2</dt>
            <dd>Ground. About 0 V, and it beeps to battery negative with the key off. Wire C.</dd>
          </div>
          <div className="grid grid-cols-[3.5rem_1fr] gap-3">
            <dt className="font-display text-2xl text-accent">3</dt>
            <dd>About 5 V with the key on. The computer listens here. Wire B, to D11. Do not power anything from it.</dd>
          </div>
          <div className="grid grid-cols-[3.5rem_1fr] gap-3">
            <dt className="font-display text-2xl text-accent">4</dt>
            <dd>About 0 V, and it does not beep as ground. The computer talks here. Wire A, to D10. Watch it while you turn the key on: if it jumps to 12 V for a second, it is not this wire.</dd>
          </div>
          <div className="grid grid-cols-[3.5rem_1fr] gap-3">
            <dt className="font-display text-2xl text-warn">6</dt>
            <dd className="text-warn">About 12 V with the key on. Nothing goes here. Ever.</dd>
          </div>
        </dl>
        <p>Cavities 1 and 5 were empty on the test car. If your voltages don’t match this pattern, stop. Don’t connect.</p>
      </Step>

      <Step n="5" title="Connect, key off">
        <p>Key off. Push wire C (ground) in first, then B, then A. Seat each spade all the way. Then key on, engine off.</p>
      </Step>

      <Step n="6" title="First reading, in Chrome">
        <p>Safari cannot open a serial port. Use Chrome or Edge. Press Connect Nano and pick the port named usbserial or wchusbserial.</p>
        <p>Good: the messages say the line idles LOW, then “PCM is talking” with a battery around 12 V, then the fault codes or none.</p>
        <p className="text-muted">If the port list never appears inside this chat, open the app in its own Chrome window. A page inside another page is often not allowed to see USB devices.</p>
      </Step>

      <section className="rounded-lg border border-line bg-surface p-4">
        <h3 className="font-display text-2xl uppercase tracking-wide">If it doesn’t answer</h3>
        <ul className="mt-3 flex flex-col gap-3">
          <li>
            <span className="font-semibold">The Nano is not in the device list.</span> Chrome only shows ports the Mac already has. A power light does not mean the data wires work. Try a cable that can sync a phone, plug straight into the Mac, and tap Allow if macOS asks about the accessory. Then look in Apple menu → System Information → USB. QinHeng or vendor 1a86 is a CH340 clone: install the WCH CH340 Mac driver, allow it under Privacy & Security, and reboot. Nothing new under USB means the cable or the port, not the sketch.
          </li>
          <li>
            <span className="font-semibold">Line idles HIGH.</span> Key is off, A and B are swapped, or a spade isn’t touching. Key on and reseat. Do not move a wire onto the 12 V cavity.
          </li>
          <li>
            <span className="font-semibold">Idles LOW, but “no echo.”</span> Wire B isn’t reaching the computer, A and B are swapped, or the ground is bad.
          </li>
          <li>
            <span className="font-semibold">Echo works, numbers are nonsense.</span> Disconnect, set byte order to swap, connect again.
          </li>
          <li>
            <span className="font-semibold">It worked, then died after the wires moved.</span> A spade backed out. Push them home.
          </li>
        </ul>
        <p className="mt-3 text-muted">
          The sniff sketch is only for a stubborn wiring problem. Upload it, then come back and tell me what you see. When you’re done, upload XJ Bridge again or this page will not connect.
        </p>
      </section>

      <section className="rounded-lg border border-line bg-surface p-4">
        <h3 className="font-display text-2xl uppercase tracking-wide">Two numbers that lie</h3>
        <p className="mt-3">
          Long-term fuel trim is counts away from zero, not the percent some other scanner prints. Zero is no correction. Below zero means the computer is removing fuel. One count is about 0.26% fuel.
        </p>
        <p className="mt-2">
          Vehicle speed on the test Cherokee reads about double. Check yours against the speedometer before you believe it.
        </p>
        <p className="mt-2 text-muted">Erasing fault codes also wipes what the computer has learned about fuel. Don’t do that before a drive you want to compare.</p>
      </section>
    </div>
  );
}

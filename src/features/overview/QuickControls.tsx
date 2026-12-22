import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Microphone, MicrophoneSlash, MoonStars, SunDim, type Icon } from "../../ui/iconset";
import { springs } from "../../design/motion";
import { systemControls, type PowerAction, type QuickState } from "../../platform/services";
import type { Hue } from "../themes/hues";
import { design } from "../../design/design";
import { discLook } from "./quickDisc";
import { t } from "../../i18n";
import { BluetoothGlyph, NetGlyph } from "../../ui/glyphs";
import { noWinApis } from "../../platform/native";
import { visibleOverviewPowerButtons, type OverviewPowerButton } from "./powerActions";
import { powerButtonInfo } from "./powerButtonInfo";
import { drawn, inOrder, runSwitch, sameAnswer, type SwitchTarget } from "../taskbar/quickMemory";

/*
 * Overview's quick controls: Wi-Fi, Bluetooth, the dark theme, microphone mute and Night light, then the configured power
 * actions. Controls whose states are unavailable are left out.
 */

/** The row (h-11) and the gap above it (gap-2.5), for Overview's size. */
export const CONTROLS_ROW = 54;
const ARM_MS = 3000;
const NOTE_MS = 4000;

/** What a rejected command says, by the codes of services.ts and quick.rs. */
function failure(e: unknown): string {
  const code = String(e);
  if (code === "denied") return t("Vom System nicht erlaubt");
  if (code === "settings") return t("In den Windows-Einstellungen ändern");
  return t("Das hat nicht geklappt");
}

/** The last read, across mounts: a view that shows again (the bar's quick panel mounts on each open) draws the switches in its first frame. */
let lastQuick: QuickState | null = null;

/**
 * The controls' state, read while Overview shows (a key or the quick settings may change them); the last read until read again, null
 * before the first or where none exist. `on` false (Overview's Quick controls part switched off) reads nothing and gives null. The third
 * is whether this view has read it itself yet.
 */
export function useQuick(on = true): [QuickState | null, () => Promise<void>, boolean] {
  const [state, setState] = useState<QuickState | null>(lastQuick);
  const [fresh, setFresh] = useState(false);
  const [reads] = useState(() =>
    inOrder(systemControls.quick, (next) => {
      lastQuick = next;
      setState((was) => (sameAnswer(was, next) ? was : next));
      setFresh(true);
    }),
  );
  useEffect(() => {
    if (!on) return;
    void reads.load();
    const id = setInterval(reads.load, 4000);
    // The microphone shortcut changes the mute from outside the page.
    const off = systemControls.onMic(reads.load);
    return () => {
      reads.drop();
      clearInterval(id);
      off();
    };
  }, [on]);
  return [on ? state : null, reads.load, fresh];
}

/**
 * A switch's command under way, the state it asks for (`target`, drawn from the click until the real state is read again: drawn()),
 * and what went wrong with the last one, shared by the switches of one view.
 */
export type SwitchJob = { busy: boolean; target: SwitchTarget | null; note: string | null; run: (job: Promise<void>, target?: SwitchTarget) => void; fail: (e: unknown) => void };

export function useSwitchJob(reload: () => Promise<void>): SwitchJob {
  // A switch is off limits while its command runs (a radio can take a second or two), so a second click cannot repeat it.
  const [running, setRunning] = useState<{ busy: boolean; target: SwitchTarget | null }>({ busy: false, target: null });
  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(noteTimer.current), []);
  const fail = (e: unknown) => {
    setNote(failure(e));
    window.clearTimeout(noteTimer.current);
    noteTimer.current = window.setTimeout(() => setNote(null), NOTE_MS);
  };
  const run = (job: Promise<void>, target: SwitchTarget | null = null) => void runSwitch(job, target, reload, fail, (busy, target) => setRunning({ busy, target }));
  return { ...running, note, run, fail };
}

export function QuickControls({ state, reload, powerButtons }: { state: QuickState; reload: () => Promise<void>; powerButtons: OverviewPowerButton[] }) {
  const job = useSwitchJob(reload);
  const { nightLight } = state;
  return (
    <div className="flex h-11 shrink-0 items-center gap-1.5 rounded-[12px] bg-fill-1 px-1.5 material:rounded-full @max-[440px]:gap-1 @max-[440px]:[&>button]:size-7">
      {state.wifi !== null && <RadioSwitch kind="wifi" on={state.wifi} job={job} />}
      {state.bluetooth !== null && <RadioSwitch kind="bluetooth" on={state.bluetooth} job={job} />}
      <Switch icon={MoonStars} hue="violet" label={t("Dunkles Design")} on={state.dark} busy={job.busy} onToggle={() => job.run(systemControls.setDark(!state.dark))} />
      {/* Lit while muted, like the mute button of a call. */}
      {state.micMuted !== null && <Switch icon={state.micMuted ? MicrophoneSlash : Microphone} hue="red" label={t("Mikrofon stummschalten")} on={state.micMuted} busy={job.busy} onToggle={() => job.run(systemControls.setMicMuted(!state.micMuted))} />}
      {typeof nightLight === "boolean" && <Switch icon={SunDim} hue="amber" label={t("Nachtmodus")} on={nightLight} busy={job.busy} onToggle={() => job.run(systemControls.setNightLight(!nightLight))} />}
      {/* Switches on one end, the power actions on the other; between them, what went wrong. */}
      <span role="status" className="min-w-0 flex-1 truncate ps-1 text-caption text-label-3">
        {job.note}
      </span>
      {visibleOverviewPowerButtons(powerButtons, !noWinApis, state.hibernate)
        .map(({ id }) => <PowerButton key={id} action={id} {...powerButtonInfo(id)} onError={job.fail} />)}
    </div>
  );
}

/** The Wi-Fi or the Bluetooth switch, in Overview's row and in the bar's quick panel. */
export function RadioSwitch({ kind, on, job }: { kind: "wifi" | "bluetooth"; on: boolean; job: SwitchJob }) {
  const wifi = kind === "wifi";
  return (
    <Switch
      glyph={<RadioGlyph kind={kind} size={16} />}
      hue={wifi ? "blue" : "indigo"}
      label={wifi ? t("WLAN") : t("Bluetooth")}
      on={drawn(job.target, kind, on)}
      busy={job.busy}
      onToggle={() => job.run(systemControls.setRadio(kind, !on), { kind, on: !on })}
    />
  );
}

/** A radio's glyph, the same shape on and off: the full fan for Wi-Fi, the rune for Bluetooth. */
export function RadioGlyph({ kind, size }: { kind: "wifi" | "bluetooth"; size: number }) {
  return kind === "wifi" ? <NetGlyph glyph="wifi-3" size={size} /> : <BluetoothGlyph size={size} />;
}

/** A radio's disc as Switch draws it, for a glyph that is not a button of its own: only its colour says on. */
export function RadioDisc({ kind, on, children }: { kind: "wifi" | "bluetooth"; on: boolean; children: ReactNode }) {
  const look = discLook(design.use(), kind === "wifi" ? "blue" : "indigo", on);
  // relative: the tile's button is pressed with the disc inside it, and the pressed corners (.m3-morph::before) must stay on the disc.
  return (
    <span className={`relative flex size-8 shrink-0 items-center justify-center rounded-full transition-colors duration-200 ${look.className}`} style={look.style}>
      {children}
    </span>
  );
}

/** A round switch: its Phosphor icon (filled when on), or a glyph of Crest's own drawn as it is. */
function Switch({ icon: I, glyph, hue, label, on, busy, onToggle }: { icon?: Icon; glyph?: ReactNode; hue: Hue; label: string; on: boolean; busy: boolean; onToggle: () => void }) {
  const look = discLook(design.use(), hue, on);
  return (
    <button
      aria-label={label}
      aria-pressed={on}
      title={label}
      disabled={busy}
      onClick={onToggle}
      className={`pressable flex size-8 shrink-0 items-center justify-center rounded-full transition-colors duration-200 disabled:opacity-60 ${look.className} ${on ? "" : "hover:text-label"}`}
      style={look.style}
    >
      {glyph ?? (I && <I size={15} weight={on ? "fill" : "bold"} />)}
    </button>
  );
}

/** Actions that require confirmation arm on the first click and run on the second, or disarm after ARM_MS. */
function PowerButton({ icon: I, label, action, confirm, onError }: { icon: Icon; label: string; action: PowerAction; confirm?: boolean; onError: (e: unknown) => void }) {
  const [armed, setArmed] = useState(false);
  const disarm = useRef(0);
  useEffect(() => () => window.clearTimeout(disarm.current), []);
  const onClick = () => {
    if (confirm && !armed) {
      setArmed(true);
      disarm.current = window.setTimeout(() => setArmed(false), ARM_MS);
      return;
    }
    window.clearTimeout(disarm.current);
    setArmed(false);
    void systemControls.power(action).catch(onError);
  };
  // Keeps the action's name: two armed buttons must not read alike.
  const tip = armed ? `${label}: ${t("Zum Bestätigen erneut klicken")}` : label;
  return (
    <button
      aria-label={tip}
      title={tip}
      onClick={onClick}
      className={`pressable relative flex size-8 shrink-0 items-center justify-center rounded-full transition-colors duration-200 ${armed ? "bg-red/20 text-red" : "text-label-2 hover:bg-fill-2 hover:text-label"}`}
    >
      <I size={15} weight="bold" />
      <AnimatePresence>
        {armed && (
          <motion.span
            aria-hidden
            className="pointer-events-none absolute inset-0 rounded-full border-2 border-red"
            initial={{ opacity: 0, transform: "scale(0.7)" }}
            animate={{ opacity: 1, transform: "scale(1)", transition: springs.snappy }}
            exit={{ opacity: 0, transition: { duration: 0.15 } }}
          />
        )}
      </AnimatePresence>
    </button>
  );
}

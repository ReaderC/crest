import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { Clock, Microphone, MicrophoneSlash, MoonStars, SunDim, X, type Icon } from "../../ui/iconset";
import { popover, springs } from "../../design/motion";
import { systemControls, type QuickState } from "../../platform/services";
import type { Hue } from "../themes/hues";
import { design } from "../../design/design";
import { activeTheme } from "../themes/store";
import { discLook } from "./quickDisc";
import { t } from "../../i18n";
import { BluetoothGlyph, NetGlyph } from "../../ui/glyphs";
import { MENU_PANEL_CLASS } from "../../ui/menu";
import { holdOpen } from "../../notch/useNotchState";
import { isNotchWindow } from "../../lib/windowKind";
import { noWinApis } from "../../platform/native";
import { useSecondTick } from "../timer/store";
import { formatLeft } from "./awake";
import { visibleOverviewPowerButtons, type OverviewPowerAction, type OverviewPowerButton } from "./powerActions";
import { failure, powerButtonInfo, refusedText } from "./powerButtonInfo";
import { drawn, inOrder, runSwitch, sameAnswer, type SwitchTarget } from "../taskbar/quickMemory";
import { POWER_TIMER_MINUTES, defaultTimeValue, powerTimerLeft, scheduleAfter, scheduleAt, type PowerTimer } from "./powerTimer";
import { cancelPowerTimer, powerRefused, powerTimer, powerWarning, startPowerTimer, type PowerRefusal } from "./store";

/*
 * Overview's quick controls: Wi-Fi, Bluetooth, the dark theme, microphone mute and Night light, then the configured power
 * actions. Controls whose states are unavailable are left out.
 */

/** The row (h-11) and the gap above it (gap-2.5), for Overview's size. */
export const CONTROLS_ROW = 54;
const ARM_MS = 3000;
const NOTE_MS = 4000;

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

/** Also usable on its own when Quick controls are off or still loading. */
export function PowerCountdown({ timer, wide = false }: { timer: PowerTimer; wide?: boolean }) {
  const now = useSecondTick(true, timer.endsAt % 1000);
  const left = powerTimerLeft(timer, now);
  if (left === null) return null;
  const { label } = powerButtonInfo(timer.action);
  return (
    <button
      type="button"
      onClick={cancelPowerTimer}
      title={`${label} · ${t("Abbrechen")}`}
      aria-label={`${label}: ${formatLeft(left)}, ${t("Abbrechen")}`}
      className="pressable inline-flex h-6 max-w-full items-center gap-1 rounded-full bg-orange/15 px-2 text-caption font-semibold text-orange ring-1 ring-orange/40 transition-colors hover:bg-orange/25"
    >
      <Clock size={11} weight="bold" className="shrink-0" />
      <span className="tabular truncate">{wide && label + " · "}{formatLeft(left)}</span>
      <X size={10} weight="bold" className="shrink-0 opacity-75" />
    </button>
  );
}

/** An error in the row, on two lines in the room the buttons leave it. */
const NOTE = "line-clamp-2 text-center text-caption text-label-3";

/** Why the system refused the action, after the action's name, which only a screen reader gets where there is no room for both (`wide`: there is). */
export function PowerRefused({ refusal, wide = false }: { refusal: PowerRefusal; wide?: boolean }) {
  return (
    <span role="status" title={refusedText(refusal)} className={NOTE}>
      <span className={wide ? undefined : "@max-[600px]:sr-only"}>{powerButtonInfo(refusal.action).label}: </span>
      {failure(refusal.error)}
    </span>
  );
}

export function QuickControls({ state, reload, powerButtons }: { state: QuickState; reload: () => Promise<void>; powerButtons: OverviewPowerButton[] }) {
  const job = useSwitchJob(reload);
  const scheduled = powerTimer.use();
  const refused = powerRefused.use(), final = powerWarning.use()?.final;
  const [menu, setMenu] = useState<{ action: OverviewPowerAction; mode: "confirm" | "schedule"; anchor: HTMLElement } | null>(null);
  const { nightLight } = state;

  useEffect(() => {
    if (!menu) return;
    holdOpen(true);
    return () => holdOpen(false);
  }, [menu]);

  const runAction = (action: OverviewPowerAction) => {
    setMenu(null);
    if (scheduled?.action === action) cancelPowerTimer();
    // The notch keeps a refusal, and Overview in its tool bar with it, until it is told; the bar's panel notes it for a moment.
    void systemControls.power(action).then(
      () => powerRefused.set(null),
      (error) => (isNotchWindow ? powerRefused.set({ action, error }) : job.fail(error)),
    );
  };

  const openMenu = (action: OverviewPowerAction, mode: "confirm" | "schedule", anchor: HTMLElement) => {
    setMenu((cur) => (cur?.action === action && cur.mode === mode ? null : { action, mode, anchor }));
  };

  return (
    // The buttons give way to what has to be read between them: all eleven leave it too little at the panel's usual width.
    <div className="flex h-11 shrink-0 items-center gap-1.5 rounded-[12px] bg-fill-1 px-1.5 material:rounded-full [&>button]:aspect-square [&>button]:h-auto [&>button]:shrink @max-[440px]:gap-1 @max-[440px]:[&>button]:w-7">
      {state.wifi !== null && <RadioSwitch kind="wifi" on={state.wifi} job={job} />}
      {state.bluetooth !== null && <RadioSwitch kind="bluetooth" on={state.bluetooth} job={job} />}
      <Switch icon={MoonStars} hue="violet" label={t("Dunkles Design")} on={state.dark} busy={job.busy} onToggle={() => job.run(systemControls.setDark(!state.dark))} />
      {/* Lit while muted, like the mute button of a call. */}
      {state.micMuted !== null && <Switch icon={state.micMuted ? MicrophoneSlash : Microphone} hue="red" label={t("Mikrofon stummschalten")} on={state.micMuted} busy={job.busy} onToggle={() => job.run(systemControls.setMicMuted(!state.micMuted))} />}
      {typeof nightLight === "boolean" && <Switch icon={SunDim} hue="amber" label={t("Nachtmodus")} on={nightLight} busy={job.busy} onToggle={() => job.run(systemControls.setNightLight(!nightLight))} />}
      {/* Switches on one end, the power actions on the other; between them, an error note or the active power timer. A refusal beside a timer is newer
          (scheduling clears it), so it is told first, but for the last ten seconds. */}
      <div className={`flex flex-1 items-center justify-center ps-1 ${scheduled || job.note || refused ? "min-w-26" : "min-w-0"}`}>
        {scheduled && (final || !refused) ? (
          <PowerCountdown timer={scheduled} />
        ) : job.note ? (
          <span role="status" title={job.note} className={NOTE}>
            {job.note}
          </span>
        ) : (
          refused && <PowerRefused refusal={refused} />
        )}
      </div>
      {visibleOverviewPowerButtons(powerButtons, !noWinApis, state.hibernate).map(({ id }) => (
        <PowerButton
          key={id}
          {...powerButtonInfo(id)}
          scheduled={scheduled?.action === id}
          menuOpen={menu?.action === id}
          onRun={() => runAction(id)}
          onOpenMenu={(mode, el) => openMenu(id, mode, el)}
        />
      ))}
      <PowerTimerPopover
        menu={menu}
        scheduled={scheduled}
        onClose={() => setMenu(null)}
        onRun={runAction}
        onSchedule={(next) => {
          startPowerTimer(next);
          setMenu(null);
        }}
        onCancel={() => {
          cancelPowerTimer();
          setMenu(null);
        }}
      />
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

/**
 * Power action button (#159):
 * - Actions that require confirmation (`sleep`, `hibernate`, `restart`, `shutdown`) open the confirm+schedule popover on the first
 *   left-click; a second left-click on the button still confirms immediately, preserving quick double-click muscle memory.
 * - Immediate actions (`lock`, `displayOff`) run on left-click.
 * - Only the notch offers scheduling on right-click or confirmation. The bar keeps its two-click confirmation.
 */
function PowerButton({
  icon: I,
  label,
  confirm,
  scheduled,
  menuOpen,
  onRun,
  onOpenMenu,
}: {
  icon: Icon;
  label: string;
  confirm?: boolean;
  scheduled: boolean;
  menuOpen: boolean;
  onRun: () => void;
  onOpenMenu: (mode: "confirm" | "schedule", anchor: HTMLElement) => void;
}) {
  const [armed, setArmed] = useState(false);
  const disarm = useRef(0);
  useEffect(() => () => window.clearTimeout(disarm.current), []);
  useEffect(() => {
    if (isNotchWindow && !menuOpen && armed) {
      window.clearTimeout(disarm.current);
      setArmed(false);
    }
  }, [menuOpen, armed]);

  const onClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (confirm && !armed) {
      setArmed(true);
      disarm.current = window.setTimeout(() => setArmed(false), ARM_MS);
      if (isNotchWindow) onOpenMenu("confirm", e.currentTarget);
      return;
    }
    window.clearTimeout(disarm.current);
    setArmed(false);
    onRun();
  };

  const onContextMenu = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    window.clearTimeout(disarm.current);
    setArmed(false);
    onOpenMenu("schedule", e.currentTarget);
  };

  const tip = armed ? `${label}: ${t("Zum Bestätigen erneut klicken")}` : label;
  const ringTone = armed ? "border-red" : "border-orange";
  return (
    <button
      aria-label={tip}
      aria-expanded={isNotchWindow ? menuOpen : undefined}
      title={tip}
      onClick={onClick}
      onContextMenu={isNotchWindow ? onContextMenu : undefined}
      className={`pressable relative flex size-8 shrink-0 items-center justify-center rounded-full transition-colors duration-200 ${
        armed ? "bg-red/20 text-red" : scheduled ? "bg-orange/15 text-orange" : "text-label-2 hover:bg-fill-2 hover:text-label"
      }`}
    >
      <I size={15} weight="bold" />
      <AnimatePresence>
        {(armed || scheduled) && (
          <motion.span
            key={armed ? "armed" : "scheduled"}
            aria-hidden
            className={`pointer-events-none absolute inset-0 rounded-full border-2 ${ringTone}`}
            initial={{ opacity: 0, transform: "scale(0.7)" }}
            animate={{ opacity: 1, transform: "scale(1)", transition: springs.snappy }}
            exit={{ opacity: 0, transition: { duration: 0.15 } }}
          />
        )}
      </AnimatePresence>
    </button>
  );
}

const POP_WIDTH = 224;
const POP_GAP = 6;
const POP_EDGE = 8;

/** Portaled popover anchored to a PowerButton for running immediately or scheduling after a delay / at a clock time (#159). */
function PowerTimerPopover({
  menu,
  scheduled,
  onClose,
  onRun,
  onSchedule,
  onCancel,
}: {
  menu: { action: OverviewPowerAction; mode: "confirm" | "schedule"; anchor: HTMLElement } | null;
  scheduled: PowerTimer | null;
  onClose: () => void;
  onRun: (action: OverviewPowerAction) => void;
  onSchedule: (next: PowerTimer) => void;
  onCancel: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; bottom?: number; top?: number; up: boolean; zoom: number } | null>(null);
  const [time, setTime] = useState(() => defaultTimeValue(Date.now()));
  const style = design.use();
  const dark = activeTheme.use().dark;
  const reduced = useReducedMotion() === true;

  useEffect(() => {
    if (menu) setTime(defaultTimeValue(Date.now()));
  }, [menu]);

  useLayoutEffect(() => {
    if (!menu) return setPos(null);
    const trigger = menu.anchor.getBoundingClientRect();
    const bounds = menu.anchor.closest("[data-notch-hit]")?.getBoundingClientRect();
    const minY = (bounds?.top ?? 0) + POP_EDGE;
    const maxY = Math.min(bounds?.bottom ?? window.innerHeight, window.innerHeight) - POP_EDGE;
    const z = (menu.anchor as { currentCSSZoom?: number }).currentCSSZoom ?? 1;
    const width = POP_WIDTH * z;
    const wanted = (menu.mode === "confirm" ? 168 : 132) * z;
    const above = trigger.top - minY - POP_GAP;
    const below = maxY - trigger.bottom - POP_GAP;
    const up = above >= wanted || above >= below;
    const maxRight = Math.min(bounds?.right ?? window.innerWidth, window.innerWidth) - POP_EDGE;
    const minLeft = (bounds?.left ?? 0) + POP_EDGE;
    const left = Math.max(minLeft, Math.min(trigger.right - width, maxRight - width));
    setPos({
      left: left / z,
      up,
      zoom: z,
      ...(up ? { bottom: (window.innerHeight - trigger.top + POP_GAP) / z } : { top: (trigger.bottom + POP_GAP) / z }),
    });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !menu.anchor.contains(target)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu, onClose]);

  const info = menu ? powerButtonInfo(menu.action) : null;
  const IconComp = info?.icon;
  const destructive = menu?.action === "shutdown" || menu?.action === "restart";
  const isThisScheduled = !!menu && scheduled?.action === menu.action;

  return createPortal(
    <AnimatePresence>
      {menu && pos && info && IconComp && (
        <motion.div
          ref={panel}
          data-notch-menu
          className={`${MENU_PANEL_CLASS} flex flex-col gap-2 p-2.5`}
          style={{
            left: pos.left,
            width: POP_WIDTH,
            top: pos.top,
            bottom: pos.bottom,
            zoom: pos.zoom !== 1 ? pos.zoom : undefined,
            transformOrigin: pos.up ? "100% 100%" : "100% 0",
          }}
          initial={{ opacity: 0, transform: `scale(${style === "material" && !reduced ? 0.85 : 0.96}) translateY(${pos.up ? 3 : -3}px)` }}
          animate={{ opacity: 1, transform: "scale(1) translateY(0px)", transition: popover.enter }}
          exit={{ opacity: 0, transform: "scale(0.98)", transition: popover.exit }}
        >
          {menu.mode === "confirm" ? (
            <>
              <button
                type="button"
                onClick={() => onRun(menu.action)}
                className={`pressable flex h-8 w-full items-center justify-center gap-1.5 rounded-[8px] text-footnote font-semibold transition-colors material:rounded-full ${
                  destructive ? "bg-red/20 text-red hover:bg-red/30" : "bg-fill-2 text-label hover:bg-fill-3"
                }`}
              >
                <IconComp size={14} weight="bold" />
                <span>{t("{action} jetzt", { action: info.label })}</span>
              </button>
              <div className="h-px bg-separator/60" />
              <span className="px-0.5 text-caption font-medium text-label-3">{t("Planen")}</span>
            </>
          ) : (
            <div className="flex items-center justify-between gap-2 px-0.5">
              <span className="flex min-w-0 items-center gap-1.5">
                <span className={`flex size-5 shrink-0 items-center justify-center rounded-full ${destructive ? "bg-red/15 text-red" : "bg-fill-2 text-label-2"}`}>
                  <IconComp size={11} weight="bold" />
                </span>
                <span className="truncate text-footnote font-semibold text-label">{info.label}</span>
              </span>
              <span className="shrink-0 text-caption text-label-3">{t("Planen")}</span>
            </div>
          )}

          <div className="grid grid-cols-4 gap-1">
            {POWER_TIMER_MINUTES.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  const next = scheduleAfter(menu.action, m, Date.now());
                  if (next) onSchedule(next);
                }}
                className="pressable h-7 rounded-[7px] bg-fill-2 text-caption font-medium text-label transition-colors hover:bg-fill-3 material:rounded-full"
              >
                {m < 60 ? t("{n} Min.", { n: m }) : t("{n} Std.", { n: m / 60 })}
              </button>
            ))}
          </div>

          <form
            className="flex h-7 items-center gap-1 rounded-[7px] bg-fill-2 p-0.5 ps-2 material:rounded-full"
            onSubmit={(e) => {
              e.preventDefault();
              const next = scheduleAt(menu.action, time, Date.now());
              if (next) onSchedule(next);
            }}
          >
            <input
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
              aria-label={t("Planen")}
              style={{ colorScheme: dark ? "dark" : "light" }}
              className="tabular min-w-0 flex-1 bg-transparent text-caption font-medium text-label outline-none [&::-webkit-calendar-picker-indicator]:hidden"
            />
            <button
              type="submit"
              className="pressable h-6 shrink-0 rounded-[5px] bg-primary px-2.5 text-caption font-semibold text-on-primary transition-opacity hover:opacity-90 material:rounded-full"
            >
              {t("Planen")}
            </button>
          </form>

          {isThisScheduled && (
            <button
              type="button"
              onClick={onCancel}
              className="pressable h-7 w-full rounded-[7px] bg-orange/15 text-caption font-semibold text-orange transition-colors hover:bg-orange/25 material:rounded-full"
            >
              {t("Abbrechen")}
            </button>
          )}
        </motion.div>
      )}
    </AnimatePresence>,
    document.body,
  );
}

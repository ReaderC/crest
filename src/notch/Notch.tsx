import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { AnimatePresence, animate, frame, motion, useIsPresent, useMotionValue, useReducedMotion, useTransform, type AnimationPlaybackControls, type MotionValue, type Transition } from "motion/react";
import { GearSix, PushPin } from "../ui/iconset";
import { content, fade as nameFade, springs } from "../design/motion";
import { revealPower } from "./revealer";
import { bare as bareNotch, powerReveal } from "./reveal";
import { livePosition, useNowPlaying } from "../platform/media";
import { isLinux, isMac, noWinApis, isNative, keyboardFocus, onNativeBlur, onNativeHover, onNativeHoverAt, onShortcut, onTrayOpen, setHitRect, setMemoryLow, setPassthrough } from "../platform/native";
import { Dots, PrivacyDots, usePrivacyDots } from "../features/privacy/PrivacyDots";
import { privacy, usePresenting } from "../features/privacy/store";
import { fullscreen, useGamingLive } from "../features/system/gaming";
import { focusMode, setFocusMode } from "./focus";
import { clickOpens, focusLine, hoverDelayNow, isFullscreenHold, openModeNow, startsOnNotch, togglesFocus } from "./focusRules";
import { dragArea, edgeOf, placementKey, useDragToMove, viewLine, windowLength, windowY } from "./drag";
import { useLiveActivity } from "./live";
import { CompactRow } from "./row/CompactRow";
import { CompactColumn } from "./row/CompactColumn";
import { NoticeLayer } from "./row/NoticeLayer";
import { CARD_H, CARD_INSET } from "./row/NoticeCard";
import { Nest } from "./pet/Nest";
import { breakShown } from "../features/breaks/store";
import { powerState, statusAlert } from "../features/status/store";
import { effectiveIdleStyle, screen } from "../features/window/store";
import { ResizeHandles, stepToolSize, useResizing, useToolSize, wheelTaken } from "../features/window/panel";
import { cycle, startTool } from "../features/window/model";
import { display, windowShell } from "../platform/services";
import { DOCK_HEIGHT, HEADER_HEIGHT, closedGeometry, columnGeometry, lineGeometry, NAME, dockWidth, nameRoom, openGeometry, revealScroll, openWidth, peekGeometry, type NotchGeometry } from "./geometry";
import { across, frameCss, pointerIn, windowLine, type Edge } from "./edge";
import { linePreview } from "./preview";
import { columnRoom, columnSurface } from "./column";
import { capsuleY, hasBridge, lineCapsuleY, panelTop, surfaceOf, windowYFor } from "./capsule";
import { contentScale, lineFill, lineProgressFill, sideLength } from "./collapsed";
import { monitor, monitorMetrics, monitors, notchBusy, sharedSpan } from "./monitor";
import { useMirror } from "./mirror";
import { ROW, rowRoom, surfaceWidth } from "./row/layout";
import { fontEpoch, measureText } from "./row/measure";
import { limits, sizeFor, toPageCss } from "../features/window/panelSize";
import { HeaderButton, ToolScope, activeTool, headerSlot } from "./header";
import { sizeExtra, sizeOverride } from "./size";
import { NotchShape, ShapeHeight } from "./NotchShape";
import { rideGap, RIDE_START, type Ride } from "./ride";
import type { GlassMode } from "./glass/GlassLayer";
import { barInk, barRect, barRide, useBarDrop, usePlainDrop } from "./glass/bar";
import { CLOSE_SETTLE_MS, HUD_LIVE_LINGER_MS, SNAPSHOT_STALE_MS, dockNeed, dropLens, glassAllowed, glassShape, liveNeed, snapshotLead } from "./glass/params";
import { contrastMore, dropSnapshot, glassBroken, reducedTransparency, requestSnapshot, snapshot } from "./glass/snapshot";
import { dropLive, liveForDock, liveForHud, liveFrame, liveSession, liveSupport, restartLive, wantLive } from "./glass/live";
import { ClosedResize, ClosedResizeBar, closedEdit, closedLive } from "./ClosedResize";
import { appDrop, drop, filesDrop, takeDropped } from "../platform/drop";
import { hoverDelayMs, settings, updateSettings } from "../settings/store";
import { toolOff } from "../settings/tools";
import { createStore } from "../lib/store";
import { dockLook } from "../features/taskbar/look";
import { dragThreshold } from "../features/taskbar/panelModel";
import { inBox, type Box } from "../features/taskbar/position";
import { pressDragged, startPress } from "../features/taskbar/window/press";
import { DropTrash, useTrashArmed } from "../features/taskbar/window/DropTrash";
import { useUnseen } from "../lib/changelog";
import { nav, navigate, openOn, takeOpenTarget } from "./nav";
import { clickedPart, noticeAt, pointedOpen, type Pointed } from "./row/noticeOpen";
import { navRoute } from "./navRoute";
import { stepTool, toolArrow } from "./toolKeys";
import { windowKind } from "../lib/windowKind";
import { update } from "../lib/update";
import { findOnScreenTab, findTab, pageTabs, settingsTab, setupTab, tabs, type NotchTab } from "./tabs";
import { scanScreens } from "../features/find/store";
import { holdOpen, notchOpen, pinned, togglePin, useNotchState, visited, type NotchStatus } from "./useNotchState";
import { lang, t, type Language } from "../i18n";
import { timer, useSecondTick } from "../features/timer/store";
import { dueTasks } from "../features/todos/store";
import { asks, popping } from "../features/notices/store";
import { powerRefused, powerTimer, powerWarning, refusalTold } from "../features/overview/store";
import { POWER_TIMER_WARN_SHOW_MS } from "../features/overview/powerTimer";
import { activeTheme, forcedColors, refreshTheme, useClosedGlassInk, useClosedInk, useThemedAccent } from "../features/themes/store";
import { useHue, useIconColors, type Hue } from "../features/themes/hues";
import { HUE_PILL, plusInk } from "../features/themes/themes";
import { recording } from "../features/capture/store";
import { plugins } from "../features/plugins/store";
import { ocrCard, ocrPanel, pauseOcrCard } from "../features/ocr/store";
import { incoming, translatePanel } from "../features/translate/incoming";
import { viewMetrics, viewZoom } from "./viewZoom";
import { CoverBackdrop, coverBackdrop } from "../features/now-playing/CoverBackdrop";
import { darkInk } from "../features/themes/store";

/** If the notch was closed at most this long, it reopens on the last used tool. */
const RESUME_MS = 60_000;
const NOOP = () => {};
/** A part seen under the pointer this recently still decides the tool a hover opens (natively the page may miss the pointer leaving). */
const POINTED_MS = 1500;
/** Closed this long → lower WebView2's memory target. */
const MEMORY_LOW_AFTER_MS = 20_000;
/** After a drag ends without files, the native drop's paths may still be on their way for this long. */
const DROP_WAIT_MS = 500;
/** The wrapper's opacity fade (`duration-200`): a bare notch's shape keeps an alert's size this long, so it never shrinks in sight. */
const BARE_FADE_S = 0.2;
/** A tool dragged off the open panel's tool bar (Dock), by its id, and the pointer, in client px; null while none is (DockDrop). */
const toolDrag = createStore<{ id: string; x: number; y: number; pointerId: number } | null>(null);

export function Notch() {
  // Picks the tool it opens on (set below, where the tools and the live activity are known).
  const onOpening = useRef<(() => void) | null>(null);
  const { status, hold, open, close, dismiss, toggle, onPointerEnter, onPointerLeave, pointerInside } = useNotchState(onOpening);
  const focus = focusMode.use();
  const { tools: toolSettings, display: displaySettings, behavior, closedSize: savedSizes, themes, closed: closedSettings, taskbar } = settings.use();
  // Resize mode (ClosedResize.tsx): the closed shape shows grips instead of its parts and neither opens nor moves; a grip's drag draws at once.
  const editing = closedEdit.use();
  const liveSize = closedLive.use();
  const sizes = liveSize ? { ...savedSizes, ...liveSize } : savedSizes;
  // Window rules (display.rs): "line" turns the closed look into the idle line, "hide" means Rust hid the window.
  const screenBehavior = screen.use();
  // The resize mode changes the chosen look, not the line a window rule turned it into for now.
  const idleStyle = editing ? displaySettings.idleStyle : effectiveIdleStyle(displaySettings.idleStyle, screenBehavior);
  // Focus mode as a line: no live activity, no dots, only the thin strip at the edge.
  const line = focus && displaySettings.focusStyle === "line";
  // Line as the normal closed look: hover and click work as usual, but nothing shows
  // while closed but the song's progress. Only an urgent notice opens it into the notch, until answered or for its time:
  // a finished timer, a due to-do reminder (the user asked to be told at that time), a running recording (its stop button stays in reach), a status alert,
  // or an app's notice popping up, for its few seconds (issue #31). Do Not Disturb, quiet hours or presenting send that one to the history instead.
  // Each store hook runs on every render: chained with || a finished timer skipped the other two and broke the hook order.
  const timerFinished = timer.use().finished;
  const tasksDue = dueTasks.use().length > 0;
  const recordingOn = recording.use().phase !== "idle";
  // A crest-notify ask: a coding agent waits on the answer.
  const asking = asks.use().length > 0;
  const powerWarningNow = powerWarning.use();
  const powerWarnOn = powerWarningNow !== null;
  // A power action the system refused: the PC is still on, which whoever scheduled it finds out only here.
  const refusal = powerRefused.use(), refused = refusal !== null;
  const ocrCardOn = ocrCard.use() !== null;
  const presentingMode = usePresenting();
  const sharing = privacy.use().screen;
  const presenting = presentingMode || sharing;
  // A recognition card was asked for just now, by shortcut or button: it opens the line and
  // the focus mode like a question does. Not while presenting: it holds recognised screen
  // text, and its clock waits in the store until presenting ends.
  const ocrAlert = ocrCardOn && !presenting;
  const urgent = timerFinished || tasksDue || recordingOn || asking || powerWarnOn || refused || ocrAlert;
  const statusOn = statusAlert.use() !== null;
  const breakOn = breakShown.use() !== null;
  const pop = popping.use(), popped = pop !== null;
  const idleLine = !focus && idleStyle === "line";
  const alert = idleLine && (urgent || statusOn || popped);
  // Plugin tools exist once their list has been read (findTab reads it). The same array while neither changes, for the memo'd Dock.
  const installed = plugins.use();
  // A scheduled action counts down in Overview and is cancelled there, so the tool stays until then, also when switched off meanwhile.
  // A refused one is told there too.
  const scheduled = powerTimer.use() !== null || refused;
  // A recognition card expanded into its tool, or handed to Translate, keeps that tool for
  // this open, also with the tool itself off (features/ocr/store.ts, features/translate/incoming.ts).
  const ocrPanelOn = ocrPanel.use();
  const translatePanelOn = translatePanel.use();
  const visible = useMemo(() => toolSettings.filter((t) => t.enabled || (scheduled && t.id === "overview") || (ocrPanelOn && t.id === "ocr") || (translatePanelOn && t.id === "translate")).map((t) => findTab(t.id)).filter((t): t is NotchTab => !!t), [toolSettings, installed, scheduled, ocrPanelOn, translatePanelOn]);
  const { tabId } = nav.use();
  // Hidden tool active (e.g. just disabled) → first visible one.
  const tab = pageTabs.find((t) => t.id === tabId) ?? visible.find((t) => t.id === tabId) ?? visible[0] ?? tabs[0];
  // Header actions follow the tool on screen (header.tsx).
  useLayoutEffect(() => {
    activeTool.set(tab.id);
  }, [tab.id]);
  const np = useNowPlaying();
  const live = useLiveActivity();
  const accent = useThemedAccent(np?.accent);
  const closedInk = useClosedInk(np?.accent);
  const tinted = themes.coverTint && !!np?.artwork;
  const backdrop = coverBackdrop.use() !== null;
  const darkTheme = activeTheme.use().dark;

  // Like the Dynamic Island: opening jumps to the running activity's tool,
  // but only after a pause. Closed briefly (copying a key, grabbing a file) → you
  // land where you were, e.g. in the settings.
  // Picked as the status turns open (useNotchState), so the panel's first render shows that tool: no other tool mounts and fades out first.
  const prevStatus = useRef(status);
  const closedAt = useRef(0);
  // A target tool from the tray (settings entry) or a clicked notice takes priority over the live activity.
  const trayTab = useRef<string | null>(null);
  // The closed-row part last under the pointer: the hover that opens the notch over it opens its tool.
  const pointed = useRef<Pointed>({ tool: null, notice: null, at: 0 });
  /**
   * The tool of the closed-row part at a point (data-open, CompactRow), when that tool is in the tool bar. Every element there is looked
   * at, not only the top one: the panel fading out after a close still lies over the row for a moment. A row covered by a notice is
   * skipped: a click on the notice is the notice's own (What's new opens its page, not the Hardware readings under it).
   */
  const partTarget = (e: { clientX: number; clientY: number }) => {
    const part = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el.closest("[data-open]") && !el.closest("[data-covered]"));
    const tool = part?.closest("[data-open]")?.getAttribute("data-open");
    return tool && visible.some((t) => t.id === tool) ? tool : null;
  };
  // Natively the page sees no pointermove until the window stops letting the pointer through, after the hover: Rust says where it came in.
  const partTargetRef = useRef(partTarget);
  partTargetRef.current = partTarget;
  // A fresh install greets with the setup in the settings window, once at start, until it is finished or skipped.
  useEffect(() => {
    if (isNative && !settings.get().setup.done) navigate(setupTab.id);
  }, []);
  useEffect(() => onNativeHoverAt((x, y) => (pointed.current = { tool: partTargetRef.current({ clientX: x, clientY: y }), notice: noticeAt(x, y), at: Date.now() })), []);
  onOpening.current = () => {
    // `status` still open: closed and opened again before a render (two events in one task), so the effect below has not seen it close.
    const resumed = status === "open" || Date.now() - closedAt.current < RESUME_MS;
    const cur = settings.get();
    const holdMs = isFullscreenHold(cur.openMode, cur.fullscreenOpen, fullscreen.get()) ? cur.fullscreenHoldMs : 0;
    const pick = pointedOpen(pointed.current, Date.now(), POINTED_MS + holdMs, cur.behavior.hoverParts);
    // While a scheduled action warns, where it is cancelled, and after one was refused.
    const asked = trayTab.current ?? takeOpenTarget() ?? (powerWarning.get() || powerRefused.get() ? "overview" : null);
    const target = asked ?? (pick && "tool" in pick ? pick.tool : null);
    // Opened by the pointer over a notice: what a click on it opens (What's new its page), not the tool open last.
    if (!asked && pick && "notice" in pick) pick.notice();
    else if (target) navigate(target, null, false);
    // In the browser demo a fresh install opens on the setup until it is finished or skipped; the app shows it in the settings window.
    else if (!isNative && !settings.get().setup.done) navigate(setupTab.id, null, false);
    else {
      // The live activity's tool, the tool open last or the one chosen (Settings, Window: Opens on, #87).
      const start = startTool(settings.get().behavior.openOn, live.id ?? null, visible.map((t) => t.id), resumed);
      if (start) navigate(start, null, false);
    }
    trayTab.current = null;
  };
  useLayoutEffect(() => {
    // Handed-over recognised text lives for this open only: closing drops it, so the
    // saved draft is what Translate shows next time, untranslated until asked.
    if (status !== "open") { ocrPanel.set(false); translatePanel.set(false); incoming.set(null); }
    if (status !== "open" && prevStatus.current === "open") closedAt.current = Date.now();
    prevStatus.current = status;
  }, [status]);

  useQuickDrop(status, open, dismiss);

  const override = sizeOverride.use();
  const toolSize = useToolSize(tab.id, tab.size);
  // A tool's own runtime request (e.g. the clipboard's image preview) wins over the dragged size.
  const overridden = override?.tabId === tab.id;
  // Held to the monitor like a saved size is.
  const extra = sizeExtra.use();
  const extraH = !overridden && extra?.tabId === tab.id ? extra.h : 0;
  const maxH = limits(tab.size, monitorMetrics().height).maxH;
  const own = overridden ? { w: override.w, h: Math.min(override.h, maxH) } : extraH ? { w: toolSize.w, h: Math.min(toolSize.h + extraH, maxH) } : toolSize;
  // Never narrower than the tool bar at full size, where the monitor holds it (#82), with the selected tool's name where it fits,
  // measured again once a font has loaded (textWidth).
  fontEpoch.use();
  const font = behavior.toolNames ? getComputedStyle(document.body).fontFamily : "";
  const nameW = behavior.toolNames ? nameRoom([...visible, settingsTab].map((tool) => textWidth(t(tool.label), font))) : 0;
  const size = { w: openWidth(own.w, visible.length, monitorMetrics().width, nameW), h: own.h };
  // Focus mode as a line draws the line whatever the look; outside it, the look a window rule may have turned into the line.
  const style = line ? "line" : idleStyle;
  const hiddenForFullscreen = screenBehavior === "hide";
  // Content width of the closed row, as it last reported it (kept while open, so closing goes straight to it).
  const [rowWidth, setRowWidth] = useState(0);
  // Notices cover the row; on the idle line only urgent ones show (timer, reminder, a status alert, an app's notice), in dimmed focus mode only a
  // finished timer, a due reminder, a question, a refused power action or the recording. While one shows the shape takes its width.
  // The capsule snaps with its closed shape, read when a drag moves (closedW and closedH are set below).
  const drag = useDragToMove(status, () => closedGeometry(surface, closedW, closedH));
  // The edge it hangs from (the capsule floats on the top frame); on a side edge the row stands as a column, which shows notices as an icon line.
  const edge = edgeOf(style, drag.dock);
  const side = across(edge);
  // The idle line turns into the closed notch or capsule while the pointer is on it, when that preview is chosen (#162); otherwise it never passes
  // through the small notch: line → slightly bigger line on hover → open, and straight back to the line on close.
  const preview = editing ? null : linePreview(idleLine, alert, status, displaySettings.linePeek, edge);
  const lineIdle = idleLine && !alert && !preview;
  // What opens a capsule that a window rule turned into the line comes as the capsule, the look that was chosen.
  const surface = preview ?? surfaceOf(style, displaySettings.idleStyle, alert || ocrAlert);
  // The row is on screen closed or peeking, not as a line (but as its preview), not in focus mode, not while Rust hides the window for a window rule.
  const showRow = status !== "open" && !line && (!idleLine || preview !== null) && !focus && !hiddenForFullscreen && !editing;
  // Glass (src/notch/glass): Windows, the capsule's open panel, or one hanging from the top edge from the notch or the line. The layer
  // stays mounted while the setting is on, whatever the shape: remounting it would build its context again (37-65 ms) on every change.
  const glassFits = glassShape(idleStyle, edge);
  const broken = glassBroken.use();
  const shot = snapshot.use();
  // Switched off with a copy on screen, the layer stays until the copy goes: its full veil covers the copy while --shape comes back.
  const armed = (themes.glass || shot.ready) && !noWinApis && !broken;
  const gaming = useGamingLive();
  // The hide shortcut (or a rule) hides the window and may leave the panel open meanwhile.
  const [windowHidden, setWindowHidden] = useState(false);
  useEffect(() => windowShell.onHidden(setWindowHidden), []);
  // Rust hides the window: out for a notice or not, no click reaches it.
  const outOfSight = windowHidden || hiddenForFullscreen;
  // A card nobody can see (the window hidden, a fullscreen app over it) keeps its time.
  const ocrCardId = ocrCard.use((c) => c?.id ?? null);
  useEffect(() => {
    pauseOcrCard("out-of-sight", outOfSight);
  }, [outOfSight, ocrCardId]);
  // In sight the refusal stays until Overview has told it; a hidden notch comes out for it, and shows it, only as long as a warning.
  const [refusedOut, setRefusedOut] = useState(false);
  useEffect(() => {
    setRefusedOut(refusal !== null);
    if (!refusal) return;
    const id = window.setTimeout(() => setRefusedOut(false), POWER_TIMER_WARN_SHOW_MS);
    return () => window.clearTimeout(id);
  }, [refusal]);
  const refusalShown = outOfSight && !refusedOut ? null : refusal;
  const powerOut = powerReveal(powerWarningNow, refusedOut, outOfSight, behavior.behind);
  // What turns any glass off. The cover only on a light theme: its veil is light, and the panel takes light text over the cover. Focus mode
  // counts as hidden: a notch put aside keeps no live copy of the screen running for itself.
  const blocks = {
    forcedColors: forcedColors.use(), contrastMore: contrastMore.use(), reducedTransparency: reducedTransparency.use(),
    saver: powerState.use()?.saver === true, fullscreen: fullscreen.use() || gaming, hidden: hiddenForFullscreen || windowHidden || focus,
    presenting, cover: backdrop && !darkTheme, dragging: drag.dragging, editing,
  };
  const allowed = glassAllowed({ on: themes.glass, windows: !noWinApis, fits: glassFits, webgl: !broken, ...blocks });
  // A status alert fills the closed shape (NoticeLayer.tsx, `exact`). With Glass and its "Status alerts" switch on it is clear glass over the live copy,
  // which runs for it also with "Also the closed notch and capsule" off, and HUD_LIVE_LINGER_MS longer, so a run of keys keeps one session. With that
  // switch off it takes the closed notch's colour, also where the closed notch is glass.
  const [noticeSize, setNoticeSize] = useState<{ width: number; height: number; exact: boolean } | null>(null);
  const hud = !side && status !== "open" && noticeSize?.exact === true;
  const [hudLive, setHudLive] = useState(false);
  useEffect(() => {
    if (hud) {
      setHudLive(true);
      return;
    }
    const id = window.setTimeout(() => setHudLive(false), HUD_LIVE_LINGER_MS);
    return () => window.clearTimeout(id);
  }, [hud]);
  const hudGlass = themes.glass && themes.glassAlerts;
  useEffect(() => liveForHud(hudGlass && !themes.glassLive && (hud || hudLive)), [hudGlass, themes.glassLive, hud, hudLive]);
  // The live glass (glass/live.ts): the closed notch on the top edge and the capsule, never the line (but the notch a status alert opens
  // it into); not while the session is locked, away on a remote client or asleep either.
  const support = liveSupport.use(), session = liveSession.use();
  const liveAllowed =
    glassAllowed({ on: themes.glass && (themes.glassLive || (hudGlass && (hud || hudLive))) && support?.supported === true, windows: !noWinApis, fits: edge === "top" && (!idleLine || hud), webgl: !broken, ...blocks }) &&
    !session.locked && !session.remote && !session.asleep;
  // The open panel draws over the copy taken as it opens (snapshot.ts) and keeps it as it closes, under the closed colour coming back;
  // the closed shapes and the peek draw over the live copy (live.ts). Whether a panel is closing is state set during render, React's way
  // for state that follows a prop: a ref written in render could keep a discarded render's value.
  const [lastStatus, setLastStatus] = useState(status);
  const [shrinking, setShrinking] = useState(false);
  if (status !== lastStatus) {
    setLastStatus(status);
    // Only the panel opening or closing: a peek while it still shrinks leaves the time below running.
    if (lastStatus === "open" || status === "open") setShrinking(status !== "open");
  }
  // The panel's look holds for the whole close, copy or not, also through a peek: no texture change while the shape is larger than
  // the live zone.
  useEffect(() => {
    if (!shrinking) return;
    const id = window.setTimeout(() => setShrinking(false), CLOSE_SETTLE_MS);
    return () => window.clearTimeout(id);
  }, [shrinking]);
  const closedLook = status !== "open" && !shrinking;
  const liveReady = liveFrame.use();
  // With the closed notch's own glass off, only a status alert shows glass; the session that lingers after it draws nothing. A status alert follows
  // its own switch, the rest of the closed look the closed notch's.
  const glass: GlassMode = !armed ? "off" : closedLook ? (liveAllowed && liveReady && (hud ? themes.glassAlerts : themes.glassLive) ? "shown" : "armed") : allowed && shot.ready ? "shown" : "armed";
  // The taskbar's Liquid Glass + (look.ts dockLook), with the taskbar on, its switch for the tool bar on and Glass on here, draws the open panel's tool bar its way too:
  // its shape by the look, whether the glass shows or not, as on the bar. While the panel is open and its glass shows, over a live copy
  // around the bar (glass/live.ts liveForDock), which also keeps the notch out of captures meanwhile; not under the Music tool's cover,
  // which leaves little of the glass to see, nor while the session is locked, away on a remote client or asleep.
  const plusDock = dockLook(taskbar, themes.glass, support?.supported === true);
  const dockLive = plusDock && behavior.toolBarFill && glass === "shown" && status === "open" && !backdrop && !session.locked && !session.remote && !session.asleep;
  // The tool bar under the header or at the bottom of the open panel (#76): the same element either way, so it is built once.
  const dockTop = behavior.toolBar === "top";
  // Only the roots call language.use() (main.tsx): the memo'd parts below take the language as a prop, so they follow it.
  const language = lang();
  const dock = <Dock tabs={visible} activeId={tab.id} liquid={glass === "shown"} fades={glass !== "off"} top={dockTop} plus={plusDock} name={nameW} lang={language} />;
  const reduced = useReducedMotion();
  // The closed row over the closed glass (themes.ts closedGlassInk); its colours change with --shape's fade while the switch is on,
  // where the live glass can run: elsewhere (a Mac with a Windows backup restored) the row keeps global.css's fade of the accent.
  const closedGlass = useClosedGlassInk(closedInk?.["--accent"] ?? accent, glass === "shown" && closedLook);
  const inkFade = themes.glass && themes.glassLive && support?.supported === true && !reduced;
  // Under a window rule that hides the window, a status alert still draws: an indicator shown everywhere brings the window out for it, as the
  // last seconds before a scheduled power action do.
  // In dimmed focus mode only what cannot wait comes up, as a card that takes the pointer (setPassthrough below).
  // A break allowed over a fullscreen app (breaks/store.ts) draws in the hidden notch too: its store held it back otherwise.
  const breakOut = hiddenForFullscreen && breakOn;
  // The recognition card also breaks the focus line: it answers a press just made, where
  // the line otherwise stays a strip. Presenting and fullscreen hiding still hold it back.
  const noticeTime = status !== "open" && (showRow || alert || (focus && !line && urgent && !hiddenForFullscreen) || (ocrAlert && !hiddenForFullscreen) || (hiddenForFullscreen && (statusOn || powerOut)) || breakOut);
  const showNotices = !side && noticeTime && !editing;
  // On the idle line or dimmed, only an urgent notice brings the column up: its icon alone, so the shape always has something to click.
  const showColumn = side && noticeTime && !editing;
  const notice = showNotices ? noticeSize : null;
  // The chosen size (collapsed.ts): the content is drawn at the height over its designed 30, the width is a minimum the content widens,
  // and the monitor along the edge only narrows what is drawn. On a side edge the height is the column's depth, the width its length.
  monitor.use(); // the span, windowY and the bridge read the monitor's size and work area
  monitors.use(); // with "All monitors" the span is the narrowest one's
  const area = dragArea(), span = sharedSpan(side ? area.height : area.width, side);
  const closedH = surface === "capsule" ? sizes.capsuleHeight : sizes.notchHeight, scale = contentScale(closedH);
  // A card brings its own padding (NoticeCard.tsx), so the shape keeps a narrow margin; the privacy dots, when on, keep the row's beside it.
  const dotsOn = usePrivacyDots().length > 0;
  const cardInset = notice && notice.height >= CARD_H && !(showRow && dotsOn) ? CARD_INSET[surface] : undefined;
  // A status alert (NoticeLayer.tsx, `exact`) keeps its own size whatever the notch's: no minimum from the chosen width, the designed scale
  // and the row's 30 px, so the shape is just large enough for its icon, bar and text.
  const exact = notice?.exact === true;
  const closedW = exact
    ? surfaceWidth(surface, notice.width, 0, 1, span)
    : surfaceWidth(surface, notice?.width ?? (showRow || status === "open" ? rowWidth : 0), surface === "capsule" ? sizes.capsuleWidth : sizes.notchWidth, scale, span, cardInset);
  // A notice card (NoticeCard.tsx) is taller than the row: the closed shape grows to it, drawn at the same content scale.
  const shapeH = notice ? (exact ? notice.height : Math.max(closedH, notice.height * scale)) : closedH;
  const [column, setColumn] = useState({ length: 0, width: 0, notice: false });
  const columnShows = showColumn || status === "open";
  const sideSize = side ? columnSurface(columnShows ? column.length : 0, columnShows ? column.width : 0, scale, sideLength(sizes.notchWidth), span) : null;

  // Natively the window sits at windowY and the capsule drag.y below the monitor's top; in the browser the
  // viewport stands in for the monitor and the window is only imagined, so the same rules place the panel.
  const workTop = monitorMetrics().workTop;
  const viewH = window.innerHeight / viewZoom(), viewW = window.innerWidth / viewZoom();
  const capY = capsuleY(drag.y, sizes.capsuleHeight, isNative ? monitorMetrics().height : viewH);
  const bridged = hasBridge(style, capY, workTop);
  // The capsule a line previews floats below the edge where the pointer is: its hit zone reaches up to the edge, as a bridged capsule's does,
  // or the pointer would leave it as it comes and the line would come back under the pointer, over and over.
  const reachEdge = bridged || preview === "capsule";
  const winTop = isNative ? windowY(capY) : windowYFor(style, capY, viewH, workTop);
  const capsuleTop = style === "capsule" ? capY - winTop : surface === "capsule" ? lineCapsuleY(capY, workTop) - winTop : 0;
  const lineShape = (line && !ocrAlert) || (status !== "open" && (lineIdle || (focus && focusLine(displaySettings.focusStyle, idleStyle === "line", noticeTime))));
  // Open, a bridged capsule hangs from the edge like the notch; a floating one opens from its top, moved up as far as the panel needs (a notice card the same, so it stays in the window).
  // The line's distance from the edge is a place on the screen, saved at 100 % like display.y.
  const shapeTop = status !== "open" ? (lineShape ? toPageCss(sizes.lineTop, behavior.scale) : notice ? panelTop(capsuleTop, shapeH) : capsuleTop) : bridged ? 0 : panelTop(capsuleTop, size.h);
  const top = (isNative ? 0 : winTop) + shapeTop;

  const shape = lineShape
    ? lineGeometry(Math.min(sizes.lineLength, span), sizes.lineThickness, sizes.lineTop > 0, !line && status === "peek")
    : shapeFor(status, surface, closedW, shapeH, size, !bridged, sideSize);
  const tightHit = lineShape && !editing;
  // On a side edge the open panel reaches across the screen as far as the page is wide.
  const sticky = useStickyHitZone(status, side ? size.w : size.h, edge);
  // Hidden with nothing to show, the notch draws nothing (display.rs `sync` waits for that frame before hiding the window).
  // On a side edge an alert is a line of the column, never `notice`.
  const noticeOut = notice !== null || (showColumn && column.notice);
  const bare = bareNotch(windowHidden, noticeOut);
  const transition = useTransitionFor(status, shape, exact, bare);
  const topValue = useSpringTop(top, transition, drag.dragging);
  // The pet's nest stands beside the closed shape, its top a little below the shape's (topValue: as padding or margin, the shape's top).
  const pet = closedSettings.pet;
  const nestShown = !!pet.id && status !== "open" && !lineShape && !hiddenForFullscreen && !editing && !focus;
  const nestTop = useTransform(topValue, (v) => v + 4);

  // "Follow the cursor" and "All monitors" (monitor.ts) move the notch only while it is closed, not dragged and not recording.
  const busy = status !== "closed" || drag.dragging || recordingOn;
  useEffect(() => notchBusy.set(busy), [busy]);
  // "All monitors": the copies on the other monitors draw the closed notch as it is here.
  const rootRef = useRef<HTMLDivElement>(null);
  useMirror(rootRef, status === "closed" && screenBehavior === "normal");

  // Click outside closes (in the browser the fake desktop, in Tauri the window blur).
  const hitRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element;
      // A select menu is portaled into the body (controls.tsx) but belongs to the notch.
      // A press inside also registers the pointer as over the panel (useNotchState), before
      // the press moves focus out of a text field and ends its hold.
      if (hitRef.current?.contains(target) || target.closest?.("[data-notch-menu]")) pointerInside();
      else dismiss();
    };
    window.addEventListener("pointerdown", onDown);
    const offBlur = onNativeBlur(dismiss);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      offBlur();
    };
  }, [dismiss, pointerInside]);

  // Hover stays off in focus mode (a card there takes the pointer, see below), while a question waits, or the card would vanish under the
  // pointer, and while a Windows notice shows: a click on its card opens its app (issue #34), and the panel opening on the way there would
  // take the card away first. Open, the enter still has to run: it cancels the close timer a leave started.
  const hoverOff = editing || focus || ((asking || pop?.source === "windows" || ocrCardOn) && status !== "open");
  useNativeBridge(hitRef, topValue, hoverOff ? NOOP : onPointerEnter, onPointerLeave, edge);
  // Focus mode is click-through, except while a card to click shows (a question, a finished timer, a reminder, a refused power action, the recording): it needs the pointer.
  useEffect(() => setPassthrough(focus && !noticeTime), [focus, noticeTime]);
  // Starting the resize mode from the settings closes the panel onto the closed shape it changes.
  useEffect(() => {
    if (editing) close();
  }, [editing, close]);

  // Focus mode on → notch closes, no more hover.
  useEffect(() => {
    if (focus) close();
  }, [focus, close]);
  // Opened on purpose in focus mode (a shortcut, the tray, a card's link): the panel would ignore the pointer, so focus mode ends.
  useEffect(() => {
    if (focus && status === "open") setFocusMode(false);
  }, [focus, status]);

  // Three quick clicks toggle focus mode while its switch is on (natively Rust counts the ones that leave it). A series is judged by its
  // first click (focusRules.ts): begun on the notch, its later clicks never reach the panel, and the third puts focus mode the other way
  // from how the series found it, so a series that leaves cannot enter again.
  const series = useRef({ onNotch: false, enter: true });
  const onClickCapture = (e: React.MouseEvent) => {
    if (drag.moved() || editing) return;
    if (e.detail <= 1) {
      const onHeader = e.target instanceof Element && !!e.target.closest("[data-drag-handle]");
      series.current = { onNotch: startsOnNotch(status === "open", onHeader, isInteractive(e.target)), enter: !focus };
      return;
    }
    if (!displaySettings.focusClicks || !series.current.onNotch) return;
    e.stopPropagation();
    if (!togglesFocus(e.detail, true, true)) return;
    // Closed first: the first click opened the panel, and an open panel ends focus mode (above).
    if (series.current.enter) close();
    setFocusMode(series.current.enter);
  };
  const onClick = (e: React.MouseEvent) => {
    if (drag.moved() || editing) return;
    // In focus mode the closed notch takes no click, a card does: its click opens the notch, which ends focus mode.
    if (!clickOpens(status === "open", focus, noticeTime)) return;
    // A click on a part of the closed row opens its tool while that option is on (a click elsewhere, as usual).
    const part = clickedPart(partTarget(e), settings.get().behavior.hoverParts);
    if (part) openOn(part);
    else open();
  };

  /** Opens on `tab` (null = as usual). */
  const openOn = (tab: string | null) => {
    // The settings open in their window, not in the notch; trayTab stays unset, so the next open does not go there again.
    if (tab && navRoute(tab, windowKind, isNative) === "settings-window") return navigate(tab);
    // Only remember it while opening, otherwise it would stick for the next open. By the store, as open() asks: `status` is the last render's.
    trayTab.current = notchOpen.get() ? null : tab;
    if (tab) navigate(tab);
    open();
  };
  useEffect(() => {
    if (!powerWarnOn) return;
    if (focus) setFocusMode(false);
  }, [powerWarnOn, focus]);
  const kept = pinned.use();
  useEffect(() => {
    if (powerOut) revealPower(true);
    // With Behind on, the notch stays on top while the pointer is on it, and a panel opened from the card until it closes; one kept open goes back under.
    else if (status === "closed" || windowHidden || kept) revealPower(false);
    // A panel left open as the window was hidden would come out whole, with buttons no click reaches.
    if (powerOut && windowHidden) close();
  }, [powerOut, status, windowHidden, kept, close]);
  // The last ten seconds: the closed notch counts down in its card, with Cancel; the open panel only in Overview.
  useEffect(() => {
    if (!powerWarningNow?.final) return;
    // The resize mode shows no card.
    if (editing) closedEdit.set(false);
    if (status === "open" && !windowHidden) navigate("overview");
  }, [powerWarningNow?.final, status, editing, windowHidden]);
  // Refused with the panel open: Overview says so. A panel opened later on another tool stays there.
  useEffect(() => {
    if (refusal && notchOpen.get()) navigate("overview");
  }, [refusal]);
  // Told once Overview showed it for a second: it ends as the panel closes or changes tool.
  useLayoutEffect(() => {
    if (!refusal || status !== "open" || tab.id !== "overview") return;
    const from = Date.now();
    return () => refusalTold(refusal, from);
  }, [refusal, status, tab.id]);

  // Right click on the notch opens the settings; text fields keep their menu.
  const onContextMenu = (e: React.MouseEvent) => {
    if (!behavior.rightClickSettings || focus || editing || isTextField(e.target) || drag.moved()) return;
    openOn(settingsTab.id);
  };

  // The wheel over the open panel switches tools, one step per gesture, unless something under the pointer scrolls or took it.
  const wheelAt = useRef(0);
  const onWheel = (e: React.WheelEvent) => {
    if (status !== "open" || !behavior.wheelTools || pageTabs.includes(tab)) return;
    if (e.nativeEvent.defaultPrevented || wheelTaken(e.target, e.currentTarget, e.deltaX, e.deltaY)) return;
    const now = performance.now(), quiet = now - wheelAt.current > 350;
    wheelAt.current = now;
    const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    const next = quiet && delta !== 0 ? cycle(visible.map((t) => t.id), tab.id, delta > 0 ? 1 : -1) : null;
    if (next) navigate(next);
  };

  // The tray and the shortcuts below listen once: each listen and unlisten is a round trip to Rust, and an event that came between the
  // two was lost. They read this render's values.
  const latest = useRef({ status, tab, overridden, w: size.w, openOn });
  latest.current = { status, tab, overridden, w: size.w, openOn };
  // Shortcut: opening takes focus (Esc, typing), closing gives it back.
  useEffect(() => onShortcut(() => toggle() === "open" && keyboardFocus(true)), [toggle]);
  useEffect(
    () =>
      onTrayOpen((tab) => {
        latest.current.openOn(tab);
        keyboardFocus(true);
      }),
    [],
  );
  // Find on screen: opening the page reads the screens; pressed again while it is open, it reads them again.
  useEffect(
    () =>
      windowShell.onFindKey(() => {
        const { status, tab, openOn } = latest.current;
        if (status === "open" && tab.id === findOnScreenTab.id) scanScreens();
        else openOn(findOnScreenTab.id);
        keyboardFocus(true);
      }),
    [],
  );
  // A tool's own shortcut: opens the notch on that tool, switches to it while open, and closes the notch when it already shows.
  useEffect(
    () =>
      windowShell.onToolKey((id) => {
        const { status, tab, openOn } = latest.current;
        if (status === "open" && tab.id === id) return close();
        openOn(id);
        keyboardFocus(true);
      }),
    [close],
  );
  // Resize shortcut: each arrow press resizes the open tool; while closed the first press opens it.
  useEffect(
    () =>
      windowShell.onResizeKey((dir) => {
        const { status, tab, overridden, w } = latest.current;
        if (status !== "open") {
          open();
          keyboardFocus(true);
        } else if (!overridden) stepToolSize(tab.id, tab.size, dir, w);
      }),
    [open],
  );
  useEffect(() => {
    if (status === "closed") keyboardFocus(false);
    // A day/night change missed in sleep or across a clock shift shows up on the next open.
    if (status === "open") refreshTheme();
  }, [status]);

  // Closed for a while → WebView2 may trim memory; back to normal on the first touch
  // (peek), so the hover delay covers paging it back in before the notch opens; not while the closed notch draws a live copy, which
  // uploads and draws up to 30 times a second (Frames per second).
  useEffect(() => {
    if (status !== "closed" || liveReady) return setMemoryLow(false);
    const id = window.setTimeout(() => setMemoryLow(true), MEMORY_LOW_AFTER_MS);
    return () => window.clearTimeout(id);
  }, [status, liveReady]);

  // The live glass's zone (glass/live.ts): the closed shape's hover nudge and room for the bend around it, once the panel has closed
  // (the peek stops it, the panel takes its own copy). Natively the window is the page; in the browser the notch sits in the view.
  // Before the effect on `place` below, so a move starts once, for the new zone. The page's scale and width are state (viewMetrics): on a
  // monitor with another scale they change after `place` has, and the zone, in physical px, is taken again for them.
  const view = viewMetrics.use();
  const reach = peekGeometry(surface, closedW, shapeH);
  // Open, the tool bar's zone under Liquid Glass +, from its capsule as measured (glass/bar.ts). None while a grip resizes the panel:
  // the bar moves with nearly every pointer move, and each new zone would be a new session; one for where it ends, on release.
  const bar = barRect.use();
  const resizing = useResizing();
  // WebView2 can briefly report the wrong width during a DPI change. Let the viewport centre the notch again
  // as soon as it catches up, or when the handoff ends if the window was clamped.
  const requested = view.dpiHandoff && edge === "top" ? windowLength(drag.dock) : undefined;
  const handoffWidth = requested !== view.width ? requested : undefined;
  const at = { mid: (handoffWidth ?? view.width) / 2 + (isNative ? 0 : drag.offset * viewZoom()), zoom: viewZoom(), dpr: view.dpr };
  // The panel heights of the tools on the bar, shortest and tallest, the one open as it is now: the zone holds the bar for each (#155).
  const heights = [...visible, settingsTab].map((tool) => (tool.id === tab.id ? own.h : sizeFor(tool.size, behavior.sizes[tool.id], monitorMetrics().height).h));
  const need = liveAllowed && status === "closed" ? liveNeed(reach, top, surface === "capsule", at) : dockLive && !resizing ? dockNeed(bar, top, at, [Math.min(...heights), Math.max(...heights)]) : null;
  const needKey = need && `${need.x},${need.y},${need.w},${need.h}`;
  // Before the zone: at a close the exclusion goes back first, and Rust stops the session with it.
  useEffect(() => liveForDock(dockLive), [dockLive]);
  useEffect(() => wantLive(need), [needKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The last copy stays on the peek's glass; it goes once the panel opens, at once when the live glass may not show at all, and once
  // the tool bar's is no longer wanted (the closed look never draws that one). The tool bar's stays while it is wanted, whatever the
  // closed notch's switch does meanwhile.
  useEffect(() => {
    if (status === "open") dropLive();
  }, [status]);
  useEffect(() => {
    if (!dockLive) dropLive();
  }, [liveAllowed, dockLive]);

  // The glass's copy of the screen goes at once when presenting, moving or hidden: the full veil covers the panel until --shape is
  // opaque. Hidden, a new copy comes when the window shows again.
  useEffect(() => {
    if (presenting || drag.dragging || windowHidden) dropSnapshot();
  }, [presenting, drag.dragging, windowHidden]);
  // Glass switched off: the copy goes once --shape covers the panel again, and the layer with it.
  useEffect(() => {
    if (themes.glass) return;
    const id = window.setTimeout(dropSnapshot, CLOSE_SETTLE_MS);
    return () => window.clearTimeout(id);
  }, [themes.glass]);
  // Moved, rescaled or on another monitor while open: the copy no longer lies under the window. Before the effect below, so a drag's
  // release asks once.
  const place = `${placementKey()}|${displaySettings.offset}|${behavior.scale}|${view.dpr}`;
  const lastPlace = useRef(place);
  useEffect(() => {
    if (lastPlace.current === place) return;
    lastPlace.current = place;
    dropSnapshot();
    // The live copy's zone is in the window, its capture in the monitor: a new session even for the same zone.
    restartLive();
    if (status === "open" && allowed) requestSnapshot();
  }, [place, status, allowed]);
  // A fresh copy for every opening, asked for ahead of the hover delay (the shortcut opens without a peek); none while something
  // turns the glass off.
  useEffect(() => {
    if (!allowed) return;
    if (status === "peek") {
      const s = settings.get();
      const fs = fullscreen.get();
      const id = window.setTimeout(() => requestSnapshot(), snapshotLead(openModeNow(s.openMode, s.fullscreenOpen, fs), hoverDelayNow(hoverDelayMs[s.hoverDelay], s.fullscreenOpen, fs, s.fullscreenHoldMs)));
      return () => window.clearTimeout(id);
    }
    const now = snapshot.get();
    if (status === "open" && !now.ready && !now.pending) requestSnapshot();
  }, [status, allowed]);
  // At the opening only, not when a block ends: a copy from long before (a long peek in click mode) is taken again, the old one showing meanwhile.
  useEffect(() => {
    const now = snapshot.get();
    if (status === "open" && allowed && now.ready && !now.pending && Date.now() - now.takenAt > SNAPSHOT_STALE_MS) requestSnapshot(true);
  }, [status]);
  // Dropped once the close has played out, under the opaque --shape by then; a copy still on its way is not loaded at all. Opened
  // again before that, the copy goes at once: it belongs to the last opening (PRIVACY.md), and this one asks for its own. A layout
  // effect, so the panel that opens again never paints over that copy.
  useLayoutEffect(() => {
    if (status !== "closed") return;
    if (snapshot.get().pending) return dropSnapshot();
    const id = window.setTimeout(dropSnapshot, CLOSE_SETTLE_MS);
    return () => {
      window.clearTimeout(id);
      dropSnapshot();
    };
  }, [status]);

  // 1 to 9 switch tools while open and not typing; Left/Right step through them, Alt+Left/Right even while typing (toolKeys.ts).
  useEffect(() => {
    if (status !== "open") return;
    const onKey = (e: KeyboardEvent) => {
      const step = toolArrow(e, isTextField(e.target), isMac, document.documentElement.dir === "rtl");
      if (step) {
        // Alt+Left would otherwise be WebView2's "back".
        e.preventDefault();
        const to = stepTool(visible.map((t) => t.id), tab.id, step);
        if (to) navigate(to);
        return;
      }
      if (isTextField(e.target) || e.ctrlKey || e.altKey || e.metaKey) return;
      const nth = visible[Number(e.key) - 1];
      if (!nth) return;
      // Else the digit lands in the field the new tool focuses.
      e.preventDefault();
      navigate(nth.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [status, visible, tab]);

  // Off the top edge everything below is drawn in the edge's frame (edge.ts): as long as the window along the edge, mapped onto it.
  const frame = frameCss(edge, isNative ? windowLine(edge) : viewLine(drag.dock));
  const slide = isNative ? undefined : `translateX(${drag.offset}px)`;
  return (
    <div
      ref={rootRef}
      className="pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center transition-opacity duration-200"
      // In the browser the notch moves inside the window; natively the whole window moves (display.rs).
      style={{
        ["--accent" as string]: accent,
        opacity: bare ? 0 : focus && !line ? 0.5 : 1,
        transform: frame ? [frame, slide].filter(Boolean).join(" ") : slide,
        ...(frame && { right: "auto", width: isNative ? windowLength(drag.dock) : side ? viewH : viewW, transformOrigin: "0 0" }),
        ...(handoffWidth !== undefined && { right: "auto", width: handoffWidth }),
        // In the browser the layer stands in for the window Rust zooms natively.
        ...(!isNative && behavior.scale !== 100 && { zoom: behavior.scale / 100 }),
      }}
    >
      {/* Hit zone: bigger than the visible shape (Fitts) and flush with the top edge, unless the capsule floats. */}
      <motion.div
        ref={hitRef}
        data-notch-hit
        // The line is meant to stay out of the way: only a hair of extra hit zone, so
        // the cursor has to be on it (the normal notch gets the generous Fitts margin).
        // In resize mode the zone reaches below the shape, over its size and the Done button.
        // Closed, nothing below the shape: tab close buttons and title bars sit right there (#181). Open, the margin keeps a small overshoot from closing it.
        className={`pointer-events-auto relative ${tightHit ? "px-1 pb-1" : editing ? (side ? "px-6 pb-28" : "px-6 pb-12") : status === "open" ? "px-4 pb-3" : "px-4"}`}
        // Bridged, the strip up to the screen edge is part of the zone (pushing the pointer up opens it); floating, only the capsule is (CollapsedHover.cs).
        style={{ minHeight: sticky.minHeight, cursor: drag.dragging ? "grabbing" : undefined, paddingTop: reachEdge ? topValue : 0, marginTop: reachEdge ? 0 : topValue }}
        onPointerMove={(e) => {
          visited();
          sticky.onPointerMove(e);
          if (status !== "open") pointed.current = { tool: partTarget(e), notice: noticeAt(e.clientX, e.clientY), at: Date.now() };
        }}
        onPointerDown={focus || editing ? undefined : drag.onPointerDown}
        // In Tauri, hover comes from the Rust poll (useNativeBridge), not the DOM.
        onPointerEnter={isNative || hoverOff ? undefined : onPointerEnter}
        onPointerLeave={() => {
          pointed.current = { tool: null, notice: null, at: 0 };
          if (!isNative && !focus) onPointerLeave();
        }}
        onClickCapture={onClickCapture}
        onClick={onClick}
        onContextMenu={onContextMenu}
        onWheel={onWheel}
      >
        <NotchShape
          geometry={shape}
          transition={transition}
          elevated={status === "open"}
          edge={edge}
          thin={lineShape}
          fill={lineShape ? lineFill(displaySettings.lineColor) : undefined}
          glass={glass}
          look={closedLook ? "closed" : "panel"}
          top={topValue}
          hangs={bridged}
          hud={hud && themes.glassAlerts}
          plus={plusDock}
        >
          {/* The closed parts keep the dark tokens on the black notch whatever the theme (src/features/themes), and their order on screen in any language. */}
          <div data-theme-ink dir="ltr" className="contents" style={{ ...closedInk, ...closedGlass, ...(inkFade && { transition: CLOSED_INK_FADE }) }}>
            {/* Laid out at their designed size and drawn at the content scale, from the edge (the column from its centre). */}
            <div className="absolute inset-0" style={{ transform: `scale(${scale})`, transformOrigin: side ? "50% 50%" : "50% 0" }}>
              {/* presenceAffectsLayout off, here and for the panel below: on, every render hands the motion elements inside a new context, which draws them all, memo or not. */}
              <AnimatePresence presenceAffectsLayout={false}>
                {side
                  ? showColumn && <CompactColumn key="column" parts={showRow && !windowHidden} room={columnRoom(scale, span)} onSize={setColumn} hidden={outOfSight} refusal={refusalShown} />
                  : showRow && <Row key="row" room={rowRoom(surface, scale, span)} scale={scale} covered={notice !== null} onWidth={setRowWidth} lang={language} dpr={view.dpr} />}
              </AnimatePresence>
              {/* The notch's insets are the larger ones, so a notice fits either surface. */}
              <AnimatePresence presenceAffectsLayout={false}>{showNotices && <Notices key="notices" max={rowRoom("notch", scale, span)} scale={scale} onSize={setNoticeSize} urgentOnly={!showRow} breakAnyway={breakOut} mono={hud && hudGlass && liveAllowed} hidden={outOfSight} refusal={refusalShown} lang={language} dpr={view.dpr} />}</AnimatePresence>
              {/* Closed, the dots are the row's last part; dimmed for focus there is no row, and under a notice the row is faded out, so they stand on their own (beside the notice, in the shape's inset). */}
              {(focus || (showRow && notice)) && status !== "open" && !line && (
                <PrivacyDots centered={side} beside={!focus && notice ? (notice.width / 2 + (surface === "capsule" ? ROW.insetCapsule : ROW.insetNotch) / 2) / (exact ? scale : 1) : undefined} />
              )}
            </div>
            {lineIdle && status !== "open" && !hiddenForFullscreen && <LineProgress along={side ? "y" : "x"} />}
          </div>
          {status === "peek" && hold !== null && (
            <div className={`pointer-events-none absolute z-30 overflow-hidden rounded-full ${side ? (edge === "left" ? "inset-y-3 left-0 w-[2px]" : "inset-y-3 right-0 w-[2px]") : "inset-x-3 top-0 h-[2px]"}`}>
              <motion.div
                key={`${hold.run}:${hold.ms}`}
                className="h-full w-full origin-center rounded-full bg-white/45"
                initial={side ? { scaleY: 0, opacity: 0.7 } : { scaleX: 0, opacity: 0.7 }}
                animate={side ? { scaleY: 1, opacity: 1 } : { scaleX: 1, opacity: 1 }}
                transition={{ duration: hold.ms / 1000, ease: "linear" }}
              />
            </div>
          )}
          {editing && status !== "open" && <ClosedResize style={style} edge={edge} widest={span} />}

          <AnimatePresence presenceAffectsLayout={false}>
            {status === "open" && (
              <motion.div
                key="open"
                data-open-panel
                // Anchored at the edge it hangs from, so it stays put while the shape grows from there.
                className={`absolute isolate flex flex-col ${PANEL_ANCHOR[edge]}`}
                style={{
                  width: size.w,
                  height: size.h,
                  ...(side ? { marginTop: -size.h / 2 } : { marginLeft: -size.w / 2 }),
                  ...(glass === "shown" && GLASS_STATUS),
                  ...(glass !== "off" && !reduced && { transition: GLASS_STATUS_FADE }),
                  ...(backdrop && darkInk()),
                }}
                // No scale here: scaling re-rasterizes the small dock icons at shifting subpixels every frame, which reads as jitter (issue #3).
                // No blur either: blurring the whole panel cost a 50-70 ms frame on every open in WebView2 at 200 %.
                initial={{ opacity: 0, transform: SLIDE_IN[edge] }}
                animate={{ opacity: 1, transform: "translate(0px, 0px)", transition: content.enter }}
                exit={{ opacity: 0, transform: SLIDE_OUT[edge], transition: content.exit }}
              >
                {/* Below the content (-z-10 in the panel's own stacking context), so it never sits over text. Off over the glass: the veil is
                    worked out without it, and the cover's colour on top would take text below its minimum. */}
                <div aria-hidden data-ambience={tinted && glass !== "shown" ? "on" : "off"} className="pointer-events-none absolute inset-0 -z-10" style={tinted ? { ["--ambience" as string]: accent } : undefined} />
                {/* The Music tool's cover behind the whole panel; while it shows, the panel takes the closed notch's light ink (darkInk). On a dark
                    theme it stays over the glass, see-through so the glass shows; on a light theme the glass turns off (blocks above). */}
                <CoverBackdrop glass={glass === "shown"} top={dockTop} />
                <Header title={t(tab.label)} showDots={!line && !idleLine} />
                {/* Moved in the tree, not by CSS order, so Tab reaches the tools in the order they show (#76). */}
                {dockTop && dock}
                <EdgeRider clip on={!dockTop && edge === "top"} className="relative min-h-0 flex-1 overflow-clip">
                  {/* Its context is renewed: a tool's rows and marks (`layout`) move along when the panel changes size around them. */}
                  <AnimatePresence mode="popLayout" initial={false}>
                    <motion.div
                      key={tab.id}
                      className="absolute inset-0"
                      // A plain crossfade: a blur over a whole tool dropped a frame on most switches.
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1, transition: content.enter }}
                      exit={{ opacity: 0, transition: content.exit }}
                    >
                      <ToolBody id={tab.id} View={tab.View} lang={language} />
                    </motion.div>
                  </AnimatePresence>
                </EdgeRider>
                {!dockTop && (edge === "top" ? <EdgeRider on>{dock}</EdgeRider> : dock)}
                {/* The grips and their sizes assume a panel hanging from the top edge. */}
                {/* The grips size the user's own size; an extra height (sizeExtra) stays on top of it. */}
                {!overridden && edge === "top" && behavior.resizeEdges && <ResizeHandles id={tab.id} def={tab.size} size={toolSize} shownW={size.w} />}
              </motion.div>
            )}
          </AnimatePresence>
        </NotchShape>

        {editing && status !== "open" && <ClosedResizeBar style={style} edge={edge} />}
      </motion.div>
      {/* The pet's nest, beside the shape and outside its hit zone. */}
      <AnimatePresence>
        {nestShown && pet.id && <Nest key="nest" pet={{ ...pet, id: pet.id }} edge={edge} top={nestTop} shapeWidth={shape.w} shapeTransition={transition} notice={noticeOut} hovered={status === "peek"} />}
      </AnimatePresence>
    </div>
  );
}

/**
 * The open tool's view, drawn again only for another tool or language and for what views read without following it: the settings (the
 * units and the clock of lib/format.ts), the page's size (monitorMetrics in the browser) and the time ("5 min ago", the hour the weather
 * starts at), once a minute. The notch's own updates (a size a tool asks for, the glass, the hit zone, the tool bar) leave it be.
 */
const ToolBody = memo(function ToolBody({ id, View }: { id: string; View: NotchTab["View"]; lang: Language }) {
  settings.use();
  viewMetrics.use();
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const timer = window.setInterval(tick, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <ToolScope.Provider value={id}>
      <View />
    </ToolScope.Provider>
  );
});

/** The closed row and the notices, drawn again for their own stores, their props and what they read without following it: the language and the page's scale. */
type Followed = { lang: Language; dpr: number };
const Row = memo<Parameters<typeof CompactRow>[0] & Followed>(CompactRow);
const Notices = memo<Parameters<typeof NoticeLayer>[0] & Followed>(NoticeLayer);

/** Where the open panel sits in the upright shape, per edge. */
/**
 * Rides the shape's springing bottom edge while a tool of another height opens (ride.ts, #155): the tool bar is moved with it, the tool
 * view above (`clip`) is cut where the bar now is. Written to the DOM on each frame of the spring, transform and clip only; nothing on
 * the way out, so a closing panel stays as it is.
 */
function EdgeRider({ on, clip = false, className, children }: { on: boolean; clip?: boolean; className?: string; children: ReactNode }) {
  const shape = useContext(ShapeHeight);
  const present = useIsPresent();
  const el = useRef<HTMLDivElement>(null);
  const ride = useRef<Ride>(RIDE_START);
  useLayoutEffect(() => {
    const node = el.current;
    if (!node || !shape || !on || !present) return;
    const run = () => {
      const next = rideGap(shape.h.get(), shape.target, ride.current);
      ride.current = next.ride;
      if (clip) node.style.clipPath = next.gap < 0 ? `inset(0 0 ${-next.gap}px 0)` : "";
      else {
        node.style.transform = next.gap ? `translateY(${next.gap}px)` : "";
        barRide.set(next.gap);
      }
    };
    run();
    return shape.h.on("change", run);
  }, [shape, on, present, clip]);
  // The next panel's bar starts from its place.
  useEffect(() => () => void (!clip && barRide.jump(0)), [clip]);
  return (
    <div ref={el} className={className}>
      {children}
    </div>
  );
}

const PANEL_ANCHOR: Record<Edge, string> = { top: "top-0 left-1/2", bottom: "bottom-0 left-1/2", left: "left-0 top-1/2", right: "right-0 top-1/2" };
/** The panel comes out of its edge and goes back into it (upright, i.e. screen, axes). */
const SLIDE_IN: Record<Edge, string> = { top: "translate(0px, -6px)", bottom: "translate(0px, 6px)", left: "translate(-6px, 0px)", right: "translate(6px, 0px)" };
const SLIDE_OUT: Record<Edge, string> = { top: "translate(0px, -4px)", bottom: "translate(0px, 4px)", left: "translate(-4px, 0px)", right: "translate(4px, 0px)" };
/** Over the glass, status text takes the colours themes.ts holds to 4.5:1 over the veil on any backdrop. */
const GLASS_STATUS = { "--color-orange": "var(--glass-orange)", "--color-red": "var(--glass-red)", "--color-green": "var(--glass-green)", "--color-caution": "var(--glass-caution)" };
/** With --shape's fade, so text changes colour along with the background under it. */
const GLASS_STATUS_FADE = "--color-orange 300ms var(--ease-out), --color-red 300ms var(--ease-out), --color-green 300ms var(--ease-out), --color-caution 300ms var(--ease-out)";
/** The closed row's ink over the closed glass changes with --shape's fade, like the open panel's status colours. */
const CLOSED_INK_FADE = `${GLASS_STATUS_FADE}, --color-yellow 300ms var(--ease-out), --color-link 300ms var(--ease-out), --accent 300ms var(--ease-out)`;
/** The Dock's fills step aside for the glass and come back with --shape's fade. */
const FILL_FADE = "transition-colors duration-300 ease-out motion-reduce:transition-none";

/** The song's progress along the idle line, as thick as the line: moved once a second with a 1 s linear transition, only while playing. `along`: the upright axis the edge runs on. */
function LineProgress({ along }: { along: "x" | "y" }) {
  const s = settings.use();
  const on = s.closed.lineProgress;
  const np = useNowPlaying();
  const playing = on && !!np?.isPlaying && np.duration > 0;
  useSecondTick(playing);
  if (!playing || !np) return null;
  const f = Math.min(1, Math.max(0, livePosition(np) / np.duration));
  return (
    <span
      aria-hidden
      className={`absolute inset-0 ${along === "x" ? "origin-left" : "origin-top"}`}
      style={{ background: lineProgressFill(s.display.lineColor), transform: along === "x" ? `scaleX(${f})` : `scaleY(${f})`, transition: "transform 1s linear" }}
    />
  );
}

/** Header: tool title on the left, actions, pin and privacy dots on the right. */
function Header({ title, showDots }: { title: string; showDots: boolean }) {
  const isPinned = pinned.use();
  const dots = usePrivacyDots();
  return (
    // Empty header space = drag handle; the hit zone around it starts the drag (one handler, or two drags would run).
    // The title's colour is body's, worked out from the theme's label: set again here so the cover's ink reaches it.
    <div
      data-drag-handle
      className="flex shrink-0 items-center justify-between gap-3 ps-5 pe-3"
      style={{ height: HEADER_HEIGHT + 4, color: "var(--color-label)" }}
    >
      <div className="relative min-w-0 flex-1">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.h2
            key={title}
            className="truncate text-title font-semibold"
            initial={{ opacity: 0, filter: "blur(4px)" }}
            animate={{ opacity: 1, filter: "blur(0px)", transition: content.enter }}
            exit={{ opacity: 0, filter: "blur(4px)", transition: content.exit }}
          >
            {title}
          </motion.h2>
        </AnimatePresence>
      </div>
      <div className="flex items-center gap-1">
        {showDots && dots.length > 0 && (
          <span className="me-1 flex items-center">
            <Dots dots={dots} />
          </span>
        )}
        {/* Tools render here via <HeaderActions> (src/notch/header.tsx). The grid stacks old and new during a switch. */}
        <div ref={headerSlot.set} className="grid" />
        <HeaderButton label={isPinned ? t("Lösen") : t("Offen halten")} active={isPinned} onClick={togglePin}>
          <PushPin size={14} weight={isPinned ? "fill" : "bold"} />
        </HeaderButton>
      </div>
    </div>
  );
}

/**
 * Tool bar at the bottom (like OmniNotch), or under the header (`top`, #76). The gear at the end opens settings like any tool, also when they are open
 * (#49). A drop under the pointed or the current tool glides with the same spring with the glass and without (glass/bar.ts); without it, a
 * plain pill with no lift, squash or stretch (#155). Over the glass (`liquid`) the
 * shader draws the bar as a capsule of glass and the drop on it, and the Dock's own fills step aside. With the background off (behavior.toolBarFill)
 * there is no capsule, of glass or fill: the icons keep the panel's ink, and the plain drop shows only under the pointer or the keyboard's focus.
 * `fades`: the glass is on, so the fills fade with it; without it they follow the theme's crossfade, as before the glass. `plus`: the
 * taskbar's Liquid Glass + (Notch plusDock): a pill, and over the glass the closed notch's ink as on the bar, with the plain drop.
 * `name`: the room the bar keeps for the current tool's name, its longest name's (geometry.ts nameRoom), 0 with names off.
 * Memo'd, as its buttons: a pointer moving to another tool draws only the two buttons it left and reached. `lang` as ToolBody's.
 */
const Dock = memo(function Dock({ tabs, activeId, liquid, fades, top, plus, name }: { tabs: NotchTab[]; activeId: string; liquid: boolean; fades: boolean; top: boolean; plus: boolean; name: number; lang: Language }) {
  const { toolBarFill: fill, toolNames } = settings.use().behavior;
  // The shader draws the capsule and its drop only with the background on (GlassLayer.tsx uBar); under Liquid Glass + the capsule alone.
  const glassBar = liquid && fill;
  const inSettings = activeId === settingsTab.id;
  const updateReady = update.use().phase === "available";
  // Dot on the gear = update ready or unseen changes → jump straight to that section.
  const unseen = useUnseen().length > 0;
  const badge = updateReady || unseen;

  // A strip of its own: buttons share its width up to 42 px each and never go below 24 px (WCAG target size), so a crowded dock
  // scrolls. The gear stays outside the scrolling part, always in reach, and a fade marks the side with more tools. The panel is as
  // wide as the bar at 42 px, up to the widest panel, where the monitor holds it (geometry.ts openWidth), whose sizes are this bar's:
  // change both (geometry.test.ts checks these classes).
  const strip = useRef<HTMLDivElement>(null);
  const toolIds = tabs.map((tab) => tab.id).join();
  const more = useScrollEdges(strip, `${activeId} ${toolIds} ${name}`);
  const fade = more.start || more.end ? `linear-gradient(${document.documentElement.dir === "rtl" ? 270 : 90}deg, ${more.start ? "transparent, #000 20px" : "#000"}, ${more.end ? "#000 calc(100% - 20px), transparent" : "#000"})` : undefined;
  const capsule = useRef<HTMLDivElement>(null);
  const { pointed, handlers, settle } = useBarDrop(capsule, strip, activeId, toolIds);
  const settleNow = useRef(settle);
  settleNow.current = settle;
  const root = useRef<HTMLDivElement>(null);
  // The tool dragged, only its id: the pointer's moves would draw the whole bar again (DockDrop follows them).
  const dragged = useSyncExternalStore(toolDrag.subscribe, () => toolDrag.get()?.id ?? null);
  /**
   * A press on a tool: past dragThreshold it drags the tool off the bar (DockDrop), with the panel held open meanwhile. The last
   * tool on the bar has no press, as its switch in Settings > Tools stays on. Esc ends the drag (press.ts) and, as the notch's own
   * Esc does not ask whether it was taken, closes the panel too; nothing is written either way.
   */
  const dragFrom = useCallback((id: string, e: ReactPointerEvent<HTMLElement>) => {
    let held = false;
    startPress(e, {
      threshold: dragThreshold(e.pointerType),
      onDrag: (x, y) => {
        if (!held) {
          held = true;
          holdOpen(true);
        }
        toolDrag.set({ id, x, y, pointerId: e.pointerId });
      },
      onEnd: () => {
        if (!held) return;
        holdOpen(false);
        toolDrag.set(null);
        settleNow.current();
      },
    });
  }, []);
  const openSettings = useCallback(() => navigate(settingsTab.id, badge ? "updates" : null), [badge]);
  const pill = useRef<HTMLSpanElement>(null);
  usePlainDrop(pill, !glassBar || plus);
  // Each store hook runs on every render, as for `urgent` in Notch().
  const theme = activeTheme.use();
  const hues = useIconColors();
  const refraction = settings.use().themes.glassRefraction;
  const reduced = useReducedMotion() === true;
  // Under the drop the pointed icon grows as much as the lens shows; without the glass, where its sliders do not show, as at their
  // default; under Liquid Glass + the drop is the plain one.
  const mag = reduced ? 1 : dropLens(glassBar && !plus ? refraction : 100)[1];
  // After useBarDrop's effects, which measure the buttons where they land.
  useNameSlide(capsule, strip, `${activeId} ${toolIds} ${name}`, toolNames && !reduced);
  // With the names the current tool is brought into view with a smooth scroll (DockButton's scrollIntoView is instant, and a promise in
  // Chromium 156): measured where it lands, out from under the faded edge.
  useLayoutEffect(() => {
    const list = strip.current, b = list?.querySelector<HTMLElement>(`[data-tool="${CSS.escape(activeId)}"]`);
    if (!toolNames || !list || !b) return;
    const z = viewZoom(), s = list.getBoundingClientRect(), r = b.getBoundingClientRect();
    const at = (r.left - s.left) / z + list.scrollLeft - (parseFloat(b.style.translate) || 0);
    const to = revealScroll(at, r.width / z, list.scrollLeft, list.clientWidth, 20);
    if (to !== list.scrollLeft) list.scrollTo({ left: to, behavior: reduced ? "auto" : "smooth" });
  }, [strip, activeId, toolIds, toolNames, reduced]);
  const grow = toolNames && !reduced;
  // With the names the capsule is as wide as the bar with the longest name, whichever tool shows, so it never jumps; its row is
  // centred in it, and a strip too long for it scrolls (its px-3 is the panel's, not the capsule's).
  const named = toolNames ? { width: dockWidth(tabs.length) - 24 + NAME.gap + name } : undefined;
  return (
    <div ref={root} className="relative flex shrink-0 items-start justify-center px-3 pt-1" style={{ height: DOCK_HEIGHT }}>
      <div
        ref={capsule}
        {...handlers}
        // Over the glass the icons, the mark and the dot take the one ink that reads best over the bar's clear veil (themes.ts glassInk);
        // over Liquid Glass + the closed notch's, as on the taskbar (BarGlass.tsx), its hues and link flattened to its label (plusInk).
        // Where the glass does not show, the theme's: an opaque light panel cannot take white.
        style={glassBar && plus ? { ...plusInk(darkInk(), hues), ...named } : glassBar ? { ...barInk(theme, hues), ...named } : named}
        // Round ends by the look, not by whether the glass shows, as on the taskbar (look.ts barRadius).
        className={`relative flex h-10 max-w-full items-center ${plus && fill ? "rounded-full" : "rounded-[14px] material:rounded-[20px]"} p-0.5 ${fades ? FILL_FADE : ""} ${fill && !liquid ? "bg-fill-2" : "bg-transparent"} ${named ? "justify-center" : ""}`}
      >
        {/* The drop without the glass (usePlainDrop), behind the buttons and cut to the capsule; not in the strip, which also cuts upwards.
            Under Material it is the state layer that moves with the pointer, so it matches the current tool's pill when it rests there.
            Without the background it shows only while a tool is pointed: no grey behind the current tool, which keeps its mark (#76). */}
        <span
          aria-hidden
          className={`pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit] transition-opacity duration-150 motion-reduce:transition-none ${!fill && pointed === null ? "opacity-0" : ""}`}
        >
          <span
            ref={pill}
            className={`absolute bottom-0 left-1/2 h-9 w-[42px] rounded-[12px] material:rounded-[18px] material:opacity-[0.08] ${fades ? FILL_FADE : ""} ${
              glassBar && !plus ? "bg-transparent" : "bg-fill-3 material:bg-current"
            }`}
          />
        </span>
        <div ref={strip} className="flex min-w-0 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]" style={{ maskImage: fade, WebkitMaskImage: fade }}>
          {tabs.map((tab) => (
            <DockButton
              key={tab.id}
              id={tab.id}
              label={t(tab.label)}
              icon={tab.icon}
              hue={tab.hue}
              active={tab.id === activeId}
              pointed={pointed === tab.id}
              liquid={glassBar}
              lens={pointed === tab.id ? mag : 1}
              grow={grow}
              named={toolNames}
              onPress={tabs.length > 1 ? dragFrom : undefined}
              dimmed={dragged === tab.id}
              onSelect={select}
            />
          ))}
        </div>
        <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-separator" data-slide />
        <DockButton
          id={settingsTab.id}
          label={t(settingsTab.label)}
          icon={GearSix}
          active={inSettings}
          pointed={pointed === settingsTab.id}
          liquid={glassBar}
          lens={pointed === settingsTab.id ? mag : 1}
          grow={grow}
          named={toolNames}
          badge={badge}
          onSelect={openSettings}
        />
      </div>
      <DockDrop root={root} tabs={tabs} top={top} />
    </div>
  );
});

/** A tool's button opens it. */
const select = (id: string) => navigate(id);

/**
 * A tool dragged off the tool bar (toolDrag): its icon under the pointer and, beside the Dock on the tool view's side (above it, or
 * below it with the bar on top), the trash. Let go on the trash once it is armed (useTrashArmed) and the tool is switched off in its
 * place, as its switch in Settings > Tools does; anywhere else nothing changes, as the order is Settings' to change. Both inside the
 * panel, which the shape clips, over the tool view.
 */
function DockDrop({ root, tabs, top }: { root: RefObject<HTMLDivElement | null>; tabs: NotchTab[]; top: boolean }) {
  const drag = toolDrag.use();
  const dragging = drag !== null;
  const disc = useRef<HTMLSpanElement>(null);
  // Where CSS put it, in client px as the pointer is; the outer span, so the armed swell never moves the box.
  const r = drag && disc.current?.getBoundingClientRect();
  const trash = r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null;
  const armed = useTrashArmed(!!drag && !!trash && inBox(trash, drag.x, drag.y));
  // The trash as drawn, for the release: one not armed yet takes nothing.
  const armedTrash = useRef<Box | null>(null);
  armedTrash.current = armed ? trash : null;
  const shown = useRef<string[]>([]);
  shown.current = tabs.map((tab) => tab.id);
  // Over the glass the panel's red is the glass's, held to its veil and not to this glyph's --color-notch; the theme's own red is.
  // The cover's backdrop gives the panel Dark's ink whole, which holds already.
  const theme = activeTheme.use();
  const backdrop = coverBackdrop.use() !== null;
  // As ItemDrop: a layout effect, taken on the way down, before the press ends the drag.
  useLayoutEffect(() => {
    if (!dragging) return;
    const onUp = (m: PointerEvent) => {
      const d = toolDrag.get(), box = armedTrash.current;
      if (!d || d.pointerId !== m.pointerId || !box || !inBox(box, d.x, d.y)) return;
      // The page and the release run in one task, so these are the saved tools of this moment; the last tool left writes nothing.
      const cur = settings.get().tools, next = toolOff(cur, d.id, shown.current);
      if (next !== cur) updateSettings({ tools: next });
    };
    addEventListener("pointerup", onUp, true);
    return () => removeEventListener("pointerup", onUp, true);
  }, [dragging]);

  const at = drag && root.current?.getBoundingClientRect();
  const I = drag ? tabs.find((tab) => tab.id === drag.id)?.icon : undefined;
  // Over the browser's CSS zoom (1 in the app), as glass/bar.ts measures: the panel's slide cancels out against the Dock's rect.
  const z = viewZoom();
  return (
    <>
      {/* Over anything a tool view lifts (up to z-20), and under the ghost after it. */}
      <DropTrash
        ref={disc}
        shown={dragging}
        armed={armed}
        edge={top ? "top" : "bottom"}
        className={`absolute left-1/2 z-30 -ml-5 ${top ? "top-full mt-2" : "bottom-full mb-2"}`}
        style={backdrop ? undefined : { ["--color-red" as string]: theme.vars["--color-red"] }}
      />
      {drag && at && I && (
        // Under Material lifted on a tonal disc at level 4, as on the bar; as far out as it pads in, so the icon stays centred.
        <span
          className="pointer-events-none absolute top-0 left-0 z-30 flex text-label material:-m-1.5 material:p-1.5 material:rounded-full material:bg-secondary-container material:text-on-secondary-container material:shadow-level4"
          style={{ transform: `translate(${(drag.x - at.left) / z - 9}px, ${(drag.y - at.top) / z - 9}px)` }}
        >
          <I size={18} weight="bold" />
        </span>
      )}
    </>
  );
}

/** Whether a horizontal strip has more to scroll to at its start and its end (either direction of writing); `key` changes with its row. */
function useScrollEdges(ref: RefObject<HTMLDivElement | null>, key: string) {
  const [edges, setEdges] = useState({ start: false, end: false });
  // Before paint: a crowded bar has its fade on its first frame.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      // Right to left, scrollLeft runs from 0 down to negative values.
      const pos = Math.abs(el.scrollLeft);
      // The row as laid out: scrollWidth also counts a button still sliding to its place (useNameSlide) and the name fading out, and
      // nothing reads again once they are gone.
      const ends = [el.firstElementChild, el.lastElementChild].flatMap((c) => (c instanceof HTMLElement ? [c.offsetLeft, c.offsetLeft + c.offsetWidth] : [0]));
      const room = Math.max(...ends) - Math.min(...ends) - el.clientWidth;
      const next = { start: pos > 1, end: room - pos > 1 };
      setEdges((cur) => (cur.start === next.start && cur.end === next.end ? cur : next));
    };
    read();
    el.addEventListener("scroll", read, { passive: true });
    const size = new ResizeObserver(read);
    size.observe(el);
    return () => {
      el.removeEventListener("scroll", read);
      size.disconnect();
    };
  }, [ref, key]);
  return edges;
}

/**
 * `pointed`: under the drop (glass/bar.ts), so in the label colour, which over the glass is the bar's ink; `lens`: the icon's scale under it.
 * `grow`: the current tool's icon grows to ICON_GROW; `named` (behavior.toolNames): the current tool shows its name beside the icon, as
 * wide as it is up to NAME.max, and no button narrows, as the strip scrolls instead.
 */
const DockButton = memo(function DockButton(props: {
  id: string;
  label: string;
  icon: NotchTab["icon"];
  hue?: Hue;
  active: boolean;
  pointed: boolean;
  liquid: boolean;
  lens: number;
  grow?: boolean;
  named?: boolean;
  /** Stable across renders, as `onPress`: each gets the button's id. */
  onSelect: (id: string) => void;
  badge?: boolean;
  /** A tool's press, which can drag it off the bar (Dock), and whether it is the one dragged. */
  onPress?: (id: string, e: ReactPointerEvent<HTMLElement>) => void;
  dimmed?: boolean;
}) {
  const I = props.icon;
  const press = props.onPress;
  const color = useHue(props.hue);
  const reduced = useReducedMotion() === true;
  // With the names no button narrows, and the current one is as wide as its icon and name (w-[42px] is the bar without names).
  const name = props.named && props.active;
  const wide = props.named ? { flexShrink: 0, ...(name && { width: "auto", paddingInline: 12 }) } : null;
  const ref = useRef<HTMLButtonElement>(null);
  // A key shortcut can pick a tool scrolled out of the dock's view. Before the Dock's own layout effects, so the drop measures
  // the strip already scrolled.
  useLayoutEffect(() => {
    if (props.active && !props.named) ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [props.active, props.named]);
  return (
    <button
      ref={ref}
      data-tool={props.id}
      aria-label={props.label}
      aria-current={props.active ? "page" : undefined}
      title={props.label}
      onPointerDown={press && ((e) => press(props.id, e))}
      // The click a drag's release makes opens nothing; a key's click (no count) never ends a drag.
      onClick={(e) => {
        if (!(press && e.detail > 0 && pressDragged())) props.onSelect(props.id);
      }}
      // A draggable one keeps a sideways swipe for scrolling the strip; a move off the strip drags it.
      className={`pressable relative flex h-9 w-[42px] min-w-6 shrink items-center justify-center rounded-[12px] material:rounded-[18px] transition-colors duration-150 ${
        props.active ? "text-label material:text-on-secondary-container" : props.pointed ? "text-label" : color ? "" : "text-label-2 hover:text-label"
      } ${press ? "touch-pan-x" : ""} ${props.dimmed ? "opacity-40" : ""}`}
      style={color || wide ? { color, ...wide } : undefined}
    >
      {/* The current tool's mark under the icon, sliding from tool to tool along the bar only: when the panel changes height it stays
          with the bar, as the drop does. The brighter pill over it is the drop: the shader's over the glass, the Dock's own without.
          Under Material the mark gives way to a pill as big as the slot; a coloured one is the tool's hue at HUE_PILL, which keeps
          the icon in that hue at 3:1 where a hue on secondary-container would not. */}
      {props.active && (
        <motion.span layoutId="dock-pill" layout="x" className="absolute inset-0" transition={springs.snappy}>
          <span className="absolute bottom-[3px] left-1/2 h-[2px] w-3 -translate-x-1/2 rounded-full bg-label material:hidden" />
          <span
            className="absolute inset-0 hidden rounded-[18px] bg-secondary-container material:block"
            style={color ? { background: color, opacity: HUE_PILL } : undefined}
          />
        </motion.span>
      )}
      <motion.span
        className="relative flex"
        initial={false}
        animate={{ transform: `scale(${Math.max(props.lens, props.active && props.grow ? ICON_GROW : 1)})` }}
        transition={springs.peek}
      >
        <I size={18} weight={props.active ? "fill" : "bold"} />
        {/* Badge dot (e.g. update available) at the icon's top right; in here it grows with the icon under the drop. Over the glass
            it is the gear's colour (the bar's one ink), so its ring stays, thinned, to keep it off the gear. */}
        <AnimatePresence>
          {props.badge && (
            <motion.span
              className={`absolute top-[-3px] left-1/2 ml-[4px] size-[7px] rounded-full bg-link ring-2 ${props.liquid ? "ring-notch/60" : "ring-notch"}`}
              initial={{ opacity: 0, transform: "scale(0.9)" }}
              animate={{ opacity: 1, transform: "scale(1)" }}
              exit={{ opacity: 0, transform: "scale(0.9)" }}
              transition={springs.snappy}
            />
          )}
        </AnimatePresence>
      </motion.span>
      {/* The name fades in beside the icon; the one left fades out where it was (popLayout), over the bar sliding on (useNameSlide).
          The button's aria-label already says it. */}
      <AnimatePresence initial={false} mode="popLayout">
        {name ? (
          <motion.span
            key="name"
            aria-hidden
            className="relative min-w-0 truncate pl-1.5 text-footnote font-semibold"
            style={{ maxWidth: NAME.gap + NAME.max }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={reduced ? { duration: 0 } : nameFade}
          >
            {props.label}
          </motion.span>
        ) : null}
      </AnimatePresence>
    </button>
  );
});

/** The current tool's icon with its name beside it (behavior.toolNames), as much as the drop's lens lifts one at its default. */
const ICON_GROW = 1.15;

/**
 * How wide `text` draws as the tool bar's name (DockButton's text-footnote font-semibold, in the page's font), in CSS px; 0 where it
 * cannot tell. Through row/measure.ts, which forgets its widths once a font loads: Inter's Cyrillic face loads only when first drawn,
 * and a width kept from the fallback left the bar 8 px short of "Сейчас играет", so it scrolled (#145). `family`: the body's font family,
 * read once per render by the caller, not once per tool.
 */
function textWidth(text: string, family: string): number {
  return measureText(text, `600 12px ${family}`);
}

/**
 * With the current tool's name on (`on`), the tool bar's buttons and its separator slide on the x axis from where they showed to where
 * the name moved them, as a CSS translate, which bar.ts takes off its measure. Only the two buttons whose name came and went change
 * width, at once, so the capsule keeps its own; the bar's height never slides, as the panel's spring moves it. `key` changes with the
 * current tool and the tools on the bar; places are read from the capsule's edge and across the strip's scroll, so neither slides.
 */
function useNameSlide(capsule: RefObject<HTMLDivElement | null>, strip: RefObject<HTMLDivElement | null>, key: string, on: boolean) {
  const places = useRef(new Map<HTMLElement, number>());
  const runs = useRef(new Map<HTMLElement, AnimationPlaybackControls>());
  // Switched off mid-slide, or the bar gone, no button stays aside.
  const stop = useRef(() => {
    runs.current.forEach((run, el) => {
      run.stop();
      el.style.translate = "";
    });
    runs.current.clear();
  });
  useEffect(() => stop.current, []);
  useLayoutEffect(() => {
    const cap = capsule.current, list = strip.current;
    if (!on) stop.current();
    if (!cap) return;
    const was = places.current, z = viewZoom(), left = cap.getBoundingClientRect().left;
    places.current = new Map();
    cap.querySelectorAll<HTMLElement>("[data-tool], [data-slide]").forEach((el) => {
      const shown = parseFloat(el.style.translate) || 0;
      // The centre, which a press's scale (.pressable) leaves in place.
      const r = el.getBoundingClientRect();
      const at = (r.left + r.width / 2 - left) / z - shown + (list?.contains(el) ? list.scrollLeft : 0);
      places.current.set(el, at);
      const from = was.get(el);
      if (!on || from === undefined || Math.abs(from - at) < 0.5) return;
      runs.current.get(el)?.stop();
      runs.current.set(
        el,
        animate(from + shown - at, 0, {
          ...springs.snappy,
          onUpdate: (x) => {
            el.style.translate = `${x}px`;
          },
          onComplete: () => {
            el.style.translate = "";
            runs.current.delete(el);
          },
        }),
      );
    });
  }, [capsule, strip, key, on]);
}

/**
 * A shorter tool moves the panel's bottom up (with the dock at the bottom, the dock with it), so the cursor would
 * suddenly be outside and the notch would close. So the hit zone only shrinks
 * once the cursor is back over the shape (or the notch closes).
 * Applies natively too: Rust gets this zone's rectangle.
 */
function useStickyHitZone(status: NotchStatus, height: number, edge: Edge) {
  const [minHeight, setMinHeight] = useState<number | undefined>(undefined);
  const prev = useRef(height);
  useLayoutEffect(() => {
    if (status !== "open") setMinHeight(undefined);
    else if (height < prev.current) {
      const from = prev.current + HIT_PAD_BOTTOM;
      setMinHeight((m) => Math.max(m ?? 0, from));
    }
    prev.current = height;
  }, [status, height]);

  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (minHeight === undefined) return;
    // Measured away from the edge it hangs from: on top that is the client y below the zone's top.
    if (pointerIn(edge, e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY).depth < height) setMinHeight(undefined);
  };
  return { minHeight, onPointerMove };
}

/** pb-3 of the hit zone. */
const HIT_PAD_BOTTOM = 12;

/** `w` and `h` are the closed size; the hover nudge grows from it, so it also fits the live state. `side`: the column's closed shape on a side edge, where the open page lies across the frame. */
function shapeFor(status: NotchStatus, surface: "notch" | "capsule", w: number, h: number, size: { w: number; h: number }, floating: boolean, side: { w: number; h: number } | null): NotchGeometry {
  if (side) return status === "open" ? openGeometry(size.h, size.w) : columnGeometry(side.w, side.h, status === "peek");
  if (status === "open") return openGeometry(size.w, size.h, floating);
  return status === "peek" ? peekGeometry(surface, w, h) : closedGeometry(surface, w, h);
}

/** The shape's top in the wrapper as a value that springs with the shape, and follows the pointer while dragging. */
function useSpringTop(top: number, transition: Transition, dragging: boolean): MotionValue<number> {
  const value = useMotionValue(top);
  useEffect(() => {
    if (dragging) return value.jump(top);
    const c = animate(value, top, { ...transition, restDelta: 0.01, restSpeed: 0.1 });
    return () => c.stop();
  }, [top, transition, dragging, value]);
  return value;
}

/**
 * Picks the spring for the transition (open ≠ close ≠ morph); a status alert's HUD (`hud`) comes in as the notch opens and goes as it closes.
 * A hidden notch (`bare`) has no shape to grow from: an alert takes its size at once, and when it ends the shape keeps it until it has faded.
 */
function useTransitionFor(status: NotchStatus, shape: NotchGeometry, hud: boolean, bare: boolean): Transition {
  const prev = useRef(status);
  const prevHud = useRef(hud);
  const prevBare = useRef(bare);
  const key = `${shape.w}x${shape.h}x${shape.r}x${shape.ear}x${shape.rt}`;
  const prevKey = useRef(key);

  let t: Transition;
  if (status === "open") t = prev.current === "open" ? springs.morph : springs.open;
  else if (status === "peek") t = springs.peek;
  else if (prev.current === "open") t = springs.close;
  else t = hud === prevHud.current ? springs.morph : hud ? springs.open : springs.close;
  if (bare) t = { duration: 0, delay: BARE_FADE_S };
  else if (prevBare.current) t = { duration: 0 };

  // Only switch when the shape actually changes, otherwise the running spring continues.
  const stable = useRef(t);
  if (prevKey.current !== key) stable.current = t;

  useEffect(() => {
    prev.current = status;
    prevHud.current = hud;
    prevBare.current = bare;
    prevKey.current = key;
  });

  return stable.current;
}

/**
 * Quick drop: drag files over the notch and it opens on the Shelf, ahead of a live activity. Over the open Launcher it stays
 * there (`appDrop`), and only the files that are no app reach the Shelf, which opens then. Over the open Files tool it stays
 * there too, and the files go to that tool alone (`filesDrop`), with the Shelf on or off.
 * A cancelled drag closes it again if it only opened for that. With the Shelf off nothing takes files:
 * the drag is ignored and a drop forgotten, so it cannot turn up when the Shelf is switched on later.
 */
function useQuickDrop(status: NotchStatus, open: () => void, dismiss: () => void) {
  const openedByDrag = useRef(false);
  const holding = useRef(false);
  const statusRef = useRef(status);
  statusRef.current = status;
  // A native drop sets dragging false before its paths arrive (platform/drop.ts), so closing waits a moment for them.
  const closing = useRef(0);

  useEffect(
    () => {
      const off = drop.subscribe(() => {
        const { dragging, dropped } = drop.get();
        if (dragging || dropped) window.clearTimeout(closing.current);
        // The open Files tool takes the drag itself, Shelf or not (`filesDrop`).
        const toTool = (appDrop.get() || filesDrop.get() !== null) && statusRef.current === "open";
        if (!(filesDrop.get() && toTool) && (!findTab("shelf") || !settings.get().tools.some((t) => t.id === "shelf" && t.enabled))) {
          if (dropped) takeDropped();
          return;
        }
        if (dropped && nav.get().tabId !== "shelf") openOn("shelf");
        if (dragging && !holding.current) {
          holding.current = true;
          holdOpen(true);
          if (statusRef.current !== "open") {
            openedByDrag.current = true;
            open();
          }
          if (nav.get().tabId !== "shelf" && !toTool) openOn("shelf");
        } else if (!dragging && holding.current) {
          // Drag over: dropped → stay open, cancelled → close again.
          holding.current = false;
          holdOpen(false);
          if (!dropped && openedByDrag.current) closing.current = window.setTimeout(dismiss, DROP_WAIT_MS);
          openedByDrag.current = false;
        }
      });
      return off;
    },
    [open, dismiss],
  );
}

/**
 * Link to the native shell: reports the hit zone to Rust (click-through), receives
 * hover from the Rust poll and keeps the window clickable while typing.
 */
function useNativeBridge(
  hitRef: RefObject<HTMLDivElement | null>,
  top: MotionValue<number>,
  onEnter: () => void,
  onLeave: () => void,
  // Another edge moves the zone by a transform, which the observer doesn't see either: the effect runs again and reports it.
  edge: Edge,
) {
  useEffect(() => {
    const el = hitRef.current;
    if (!isNative || !el) return;

    // The shape's size is animated by a spring → ResizeObserver fires every frame.
    const report = () => {
      const r = el.getBoundingClientRect();
      setHitRect({ x: r.x, y: r.y, w: r.width, h: r.height });
    };
    const ro = new ResizeObserver(report);
    ro.observe(el);
    report();
    // Moving the capsule changes padding or margin, which the observer doesn't see; measured after Motion has rendered the new value.
    const offTop = top.on("change", () => frame.postRender(report));
    // A window that grows or shrinks moves the centred zone without resizing it, which the observer doesn't see either. A new page
    // scale can be Windows' Text size, which Rust has to read again to size the window and the hit test with it (issue #61).
    let previous = viewMetrics.get();
    const offMetrics = viewMetrics.subscribe(() => {
      const next = viewMetrics.get();
      if (next.dpr !== previous.dpr) display.rescale();
      // Measure after React has applied or removed the temporary width, even if the hit zone itself never resized.
      if (next.dpiHandoff || previous.dpiHandoff) frame.postRender(report);
      else report();
      previous = next;
    });

    const offHover = onNativeHover((inside) => (inside ? onEnter() : onLeave()));
    // Text field focused → hold (clickable, no collapse) until focus leaves.
    let typing = false;
    const onFocusIn = (e: FocusEvent) => {
      if (isTextField(e.target) && !typing) holdOpen((typing = true));
    };
    // On Linux the notch only takes the keyboard when asked (linux/mod.rs refuse_keyboard). A click on a text field asks; a field the page
    // focuses by itself (autoFocus in Find, Notes, the Launcher, a notch opened by hover) must not: it would take the keyboard from the window
    // the user is typing in.
    const onPointerDown = (e: PointerEvent) => {
      if (isLinux && isTextField(e.target)) keyboardFocus(true);
    };
    el.addEventListener("pointerdown", onPointerDown, true);
    const onFocusOut = (e: FocusEvent) => {
      if (typing && !isTextField(e.relatedTarget)) holdOpen((typing = false));
    };
    el.addEventListener("focusin", onFocusIn);
    el.addEventListener("focusout", onFocusOut);
    // A focused field that is removed (switching to another tool) sends no focusout in WebKit (WebView2 does), so the hold would
    // stay for good and the notch would never close. Looked at whenever the page changes.
    const mo = new MutationObserver(() => {
      if (typing && !isTextField(document.activeElement)) holdOpen((typing = false));
    });
    mo.observe(el, { childList: true, subtree: true });

    return () => {
      ro.disconnect();
      offTop();
      offMetrics();
      offHover();
      mo.disconnect();
      el.removeEventListener("pointerdown", onPointerDown, true);
      el.removeEventListener("focusin", onFocusIn);
      el.removeEventListener("focusout", onFocusOut);
      if (typing) holdOpen(false);
    };
  }, [hitRef, top, onEnter, onLeave, edge]);
}

function isInteractive(el: EventTarget | null): boolean {
  return el instanceof Element && !!el.closest("button, input, textarea, a, [role=slider], [role=button], [role=radio], [role=switch], [role=option], [role=tab], [data-no-drag]");
}

function isTextField(el: EventTarget | null): boolean {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable);
}

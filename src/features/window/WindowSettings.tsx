import { useEffect, useRef, useState } from "react";
import { ArrowLineUp, Plus, X } from "../../ui/iconset";
import { isLinux, isMac, noWinApis } from "../../platform/native";
import { windowShell, type HotkeyState, type RunningApp } from "../../platform/services";
import { settings } from "../../settings/store";
import { gamingKeepsVisible } from "../system/gamingRules";
import { tabs, settingsTab, findTab, type NotchTab } from "../../notch/tabs";
import { Button, Group, Row, Segmented, Select, Switch, TextField } from "../../ui/controls";
import type { RowSymbol } from "../../ui/materialNames";
import { t } from "../../i18n";
import { altGrRisk, conflicts, keycaps, record, toolConflicts, type Holder, type HotkeyKind, type RecordError } from "./hotkeys";
import { keyText } from "./keyText";
import { CONTEXTS, MAX_APP_RULES, addRule, newRule, ruleKey, type AppRule, type Behavior, type ScreenContext } from "./model";
import { PANEL_SCALES, currentQuick, quickSize, stepScale, type QuickSize } from "./panelSize";
import { activeToolHotkeys, hotkeyStatus, pauseHotkeys, shortcutsByDesktop, takenByLauncher, toolHotkeyStatus, updateBehavior, usableHotkeys } from "./store";
import { barWidgets } from "../taskbar/widgets";

const contextLabel: Record<ScreenContext, string> = {
  maximized: "Maximiertes Fenster",
  borderless: "Randloses Vollbild",
  exclusive: "Exklusives Vollbild",
};
const contextSymbol: Record<ScreenContext, RowSymbol> = { maximized: "web_asset", borderless: "fullscreen", exclusive: "fit_screen" };
const contextHint: Record<ScreenContext, string> = {
  maximized: "Ein Fenster, das den Bildschirm bis zur Taskleiste füllt",
  borderless: "Spiele, Videos und Browser im Vollbild (F11)",
  exclusive: "Spiele, die den Bildschirm für sich allein nehmen",
};
const behaviorOptions = (): { value: Behavior; label: string }[] => [
  { value: "normal", label: t("Behalten") },
  { value: "line", label: t("Linie") },
  { value: "hide", label: t("Ausblenden") },
];

/** Window rules, app rules, shortcuts, panel size and scale, mouse. */
export function WindowSettings() {
  return (
    <>
      <Rules />
      {!noWinApis && <AppRules />}
      <Shortcuts />
      <Panel />
      <Mouse />
    </>
  );
}

function Rules() {
  const s = settings.use();
  const r = s.behavior.rules;
  const gaming = gamingKeepsVisible(s.gaming.mode, s.display.monitorMode === "all" ? "fullscreen" : s.gaming.monitor);
  return (
    <Group title={noWinApis ? undefined : t("Wenn ein Fenster den Bildschirm füllt")} id="settings-window">
      {/* The window watcher behind the rules is Windows only. */}
      {!noWinApis && (
        <>
          {CONTEXTS.map((c) => (
            <Row key={c} icon={contextSymbol[c]} label={t(contextLabel[c])} hint={gaming && c !== "maximized" ? t("Der Gaming-Modus hält Crest hier sichtbar") : t(contextHint[c])}>
              <Segmented
                id={`rule-${c}`}
                label={t(contextLabel[c])}
                size="sm"
                value={r[c]}
                onChange={(v) => updateBehavior((b) => ({ rules: { ...b.rules, [c]: v } }))}
                options={behaviorOptions()}
              />
            </Row>
          ))}
          <Row icon="layers" label={t("Auch Fenster dahinter prüfen")} hint={t("Ein maximiertes oder randloses Fenster hinter dem aktiven zählt auch")}>
            <Switch label={t("Auch Fenster dahinter prüfen")} checked={r.background} onChange={(background) => updateBehavior((b) => ({ rules: { ...b.rules, background } }))} />
          </Row>
        </>
      )}
      <Row icon="desktop_windows" label={t("Hinter anderen Fenstern")} hint={t("Crest bleibt auf dem Desktop unter allen Fenstern, auch offen gehalten. Mit dem Tastenkürzel oder aus dem Infobereich geöffnet kommt es nach vorne, bis es sich schließt; Lautstärke und Helligkeit erscheinen darüber")}>
        <Switch label={t("Hinter anderen Fenstern")} checked={s.behavior.behind} onChange={(behind) => updateBehavior(() => ({ behind }))} />
      </Row>
      {/* The notch off needs the bar, whose panel then has the tools (#137). */}
      {!noWinApis && s.taskbar.enabled && (
        <Row icon="visibility" label={t("Notch zeigen")} hint={t("Aus: nur die Leiste und ihr Bereich. Ein Werkzeug, das nur die Notch hat, zeigt sie, bis es sich schließt")}>
          <Switch label={t("Notch zeigen")} checked={s.behavior.island} onChange={(island) => updateBehavior(() => ({ island }))} />
        </Row>
      )}
      {!noWinApis && s.taskbar.enabled && !s.behavior.island && (
        <Row icon="notifications" label={t("Hinweise trotzdem zeigen")} hint={t("Lautstärke, Helligkeit, Mitteilungen und Erinnerungen erscheinen kurz in der Notch")}>
          <Switch label={t("Hinweise trotzdem zeigen")} checked={s.behavior.islandAlerts} onChange={(islandAlerts) => updateBehavior(() => ({ islandAlerts }))} />
        </Row>
      )}
      {/* Resting under the windows on purpose, there is nothing to bring to the front. */}
      {!s.behavior.behind && (
        <Row icon="flip_to_front" label={t("Nach vorne holen")} hint={t("Wenn ein anderes Fenster über Crest liegt")}>
          <Button icon={ArrowLineUp} onClick={windowShell.raise}>
            {t("Jetzt")}
          </Button>
        </Row>
      )}
    </Group>
  );
}

function AppRules() {
  const apps = settings.use().behavior.apps;
  const [running, setRunning] = useState<RunningApp[]>([]);
  const [pick, setPick] = useState("");
  const [typed, setTyped] = useState("");
  useEffect(() => {
    void windowShell.apps().then(setRunning);
  }, []);
  const known = new Set(apps.map(ruleKey));
  const choices = running.filter((a) => !known.has(ruleKey(a)) && !known.has(ruleKey({ name: a.name, path: "" })));
  const add = (rule: AppRule) => updateBehavior((b) => ({ apps: addRule(b.apps, rule) }));
  const full = apps.length >= MAX_APP_RULES;
  const set = (key: string, patch: Partial<AppRule>) => updateBehavior((b) => ({ apps: b.apps.map((a) => (ruleKey(a) === key ? { ...a, ...patch } : a)) }));
  const options = [{ value: "follow", label: t("Wie oben") }, ...behaviorOptions()];

  return (
    <Group title={t("App-Regeln")}>
      {apps.map((a) => {
        const key = ruleKey(a);
        const file = a.path ? a.path.split(/[\\/]/).pop() : `${a.name}.exe`;
        return (
          <div key={key} className="px-3 py-2" title={a.path || undefined}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-baseline gap-2">
                <span className="truncate text-body text-label">{a.name}</span>
                <span className="truncate text-caption text-label-3">{file}</span>
              </div>
              <button
                aria-label={t("{name} entfernen", { name: a.name })}
                title={t("Entfernen")}
                className="pressable shrink-0 text-label-3 hover:text-label-2"
                onClick={() => updateBehavior((b) => ({ apps: b.apps.filter((x) => ruleKey(x) !== key) }))}
              >
                <X size={13} weight="bold" />
              </button>
            </div>
            <div className="mt-1.5 grid grid-cols-3 gap-2">
              {CONTEXTS.map((c) => (
                <div key={c} className="flex min-w-0 flex-col gap-1">
                  <span className="truncate text-caption text-label-3">{t(contextLabel[c])}</span>
                  <Select<string> width="w-full" value={a[c] ?? "follow"} onChange={(v) => set(key, { [c]: v === "follow" ? null : (v as Behavior) })} options={options} />
                </div>
              ))}
            </div>
          </div>
        );
      })}
      <Row icon="apps" label={t("Laufende App")} hint={apps.length === 0 ? t("Eigene Regeln für eine App, nach ihrer .exe") : undefined}>
        <div className="flex items-center gap-2">
          <Select<string>
            width="w-44"
            value={pick}
            onChange={setPick}
            options={[{ value: "", label: t("App wählen …") }, ...choices.map((a) => ({ value: a.path, label: a.name }))]}
          />
          <Button
            disabled={!pick || full}
            onClick={() => {
              const app = running.find((a) => a.path === pick);
              if (app) add(newRule(app.name, app.path));
              setPick("");
            }}
          >
            {t("Hinzufügen")}
          </Button>
        </div>
      </Row>
      <Row icon="edit_note" label={t("Nach Name")} hint={t("Für Apps, die gerade nicht laufen")}>
        <div className="flex items-center gap-2">
          <TextField
            value={typed}
            onChange={setTyped}
            placeholder="game.exe"
            width="w-40"
            onSubmit={() => {
              if (!typed.trim() || full) return;
              add(newRule(typed));
              setTyped("");
            }}
          />
          <Button
            disabled={!typed.trim() || full}
            onClick={() => {
              add(newRule(typed));
              setTyped("");
            }}
          >
            {t("Hinzufügen")}
          </Button>
        </div>
      </Row>
    </Group>
  );
}

const hotkeyLabel: Record<HotkeyKind, string> = {
  open: "Öffnen und schließen",
  hide: "Crest aus- und einblenden",
  resize: "Größe ändern",
  find: "Auf dem Bildschirm suchen",
  mic: "Mikrofon stummschalten",
  search: "Suche der Leiste öffnen",
  todoDone: "Nächstes To-do abhaken",
  translateSelection: "Auswahl übersetzen",
};
const hotkeyHint: Record<HotkeyKind, string> = {
  open: "Öffnet und schließt die Notch von überall",
  hide: "Blendet Crest aus, bis du es wieder drückst",
  resize: isMac
    ? "Mit Option, einer weiteren Taste und den Pfeiltasten: ←/→ Breite, ↑/↓ Höhe des offenen Tools"
    : "Mit Alt, einer weiteren Taste und den Pfeiltasten: ←/→ Breite, ↑/↓ Höhe des offenen Tools",
  find: "Liest den Text auf allen Bildschirmen und öffnet die Suche darin",
  mic: "Schaltet das Standard-Mikrofon stumm und wieder ein, von überall",
  search: "Öffnet die Suche von Crests Leiste aus jeder App; ruht, solange eine App im Vollbild läuft",
  todoDone: "Hakt das nächste offene To-do im Widget „Nächstes To-do“ der Leiste als erledigt ab",
  translateSelection: "Übersetzt den markierten Text und zeigt die Übersetzung in der geschlossenen Notch",
};
const recordErrors: Record<RecordError, string> = {
  "need-modifier": isMac ? "Buchstaben und Ziffern brauchen Ctrl, Option oder Cmd; F1 bis F24 gehen allein" : isLinux ? "Buchstaben und Ziffern brauchen Strg, Alt oder Super; F1 bis F24 gehen allein" : "Buchstaben und Ziffern brauchen Strg, Alt oder Win; F1 bis F24 gehen allein",
  "resize-modifiers": isMac ? "Option und eine weitere Taste (Ctrl, Umschalt oder Cmd) halten" : isLinux ? "Alt und eine weitere Taste (Strg, Umschalt oder Super) halten" : "Alt und eine weitere Taste (Strg, Umschalt oder Win) halten",
  "resize-arrow": "Halte die Tasten und drücke eine Pfeiltaste",
  "unsupported-key": "Diese Taste geht nicht als Tastenkürzel",
};

function Shortcuts() {
  return (
    <Group title={t("Tastenkürzel")}>
      <HotkeyRow kind="open" icon="keyboard" />
      <HotkeyRow kind="hide" icon="visibility_off" />
      <HotkeyRow kind="resize" icon="aspect_ratio" />
      {!noWinApis && <HotkeyRow kind="find" icon="screen_search_desktop" />}
      <HotkeyRow kind="mic" icon="mic_off" />
      {!noWinApis && <HotkeyRow kind="search" icon="search" />}
      {!noWinApis && <HotkeyRow kind="todoDone" icon="check_circle" />}
      {!noWinApis && <HotkeyRow kind="translateSelection" icon="translate" />}
      <ToolHotkeys />
    </Group>
  );
}

const toolName = (id: string) => {
  const tab = findTab(id);
  return tab ? t(tab.label) : id;
};

/** What already holds a combination, as the settings name it. */
const holderName = (h: Holder) => (h === "launcher" ? t("Launcher") : h.startsWith("tool:") ? toolName(h.slice(5)) : t(hotkeyLabel[h as HotkeyKind]));

/** Recording into a shortcut box: click it, press the combination. Esc cancels, Backspace or Delete clears. `onStop` follows every end. */
function useRecorder(kind: HotkeyKind, save: (text: string) => void, onStop?: () => void) {
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<RecordError | null>(null);
  const box = useRef<HTMLButtonElement>(null);
  const stop = () => {
    setRecording(false);
    pauseHotkeys(false);
    onStop?.();
  };
  const start = () => {
    setError(null);
    setRecording(true);
    pauseHotkeys(true);
    box.current?.focus();
  };
  // A recorder left open (the panel closed) must not keep the shortcuts off. Only one that records: the search's hidden copy of the
  // page can go just after the visible one started.
  useEffect(() => (recording ? () => pauseHotkeys(false) : undefined), [recording]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === "Escape") return stop();
    const plain = !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey;
    if (plain && (e.code === "Backspace" || e.code === "Delete")) {
      save("");
      setError(null);
      return stop();
    }
    const r = record(kind, e.nativeEvent, !isMac);
    if (!r) return;
    if ("error" in r) return setError(r.error);
    save(r.text);
    setError(null);
    stop();
  };
  return { recording, error, box, start, stop, onKeyDown };
}

/** The hint under a shortcut: what went wrong first, else `fallback`. Orange when something is wrong. */
function shortcutHint(r: { error: RecordError | null; clash: Holder | null; status?: HotkeyState | "duplicate"; altGr: boolean; off?: boolean | string }, fallback: string) {
  const text = r.error
    ? t(recordErrors[r.error])
    : r.clash
      ? t("Schon belegt von „{name}“, bitte eine andere Kombination", { name: holderName(r.clash) })
      : r.off
        ? typeof r.off === "string"
          ? r.off
          : t("Das Tool ist aus; das Tastenkürzel wirkt, sobald du es einschaltest")
        : r.status === "in-use"
          ? t("Ein anderes Programm nutzt diese Kombination, sie ist nicht aktiv")
          : r.status === "invalid"
            ? t("Nicht erkannt, bitte neu aufnehmen")
            : r.altGr
              ? t(isLinux ? "Strg+Alt ist auf vielen Tastaturen AltGr und tippt dann z. B. @ oder €; besser Umschalt oder Super dazunehmen" : "Strg+Alt ist auf vielen Tastaturen AltGr und tippt dann z. B. @ oder €; besser Umschalt oder Win dazunehmen")
              : fallback;
  const warn = !!r.error || !!r.clash || !!r.off || r.status === "in-use" || r.status === "invalid" || r.altGr;
  return <span className={warn ? "text-orange" : undefined}>{text}</span>;
}

/** The box that shows and records a combination, and the button that clears it. */
function ShortcutBox({ rec, value, name, onClear }: { rec: ReturnType<typeof useRecorder>; value: string; name: string; onClear: () => void }) {
  const caps = keycaps(value, t("Pfeiltasten")).map(keyText);
  return (
    <div className="flex shrink-0 items-center gap-1">
      <button
        ref={rec.box}
        data-no-drag
        aria-label={t("Tastenkürzel für „{name}“ aufnehmen", { name })}
        onClick={rec.start}
        onBlur={() => rec.recording && rec.stop()}
        onKeyDown={rec.onKeyDown}
        // Key combinations read left to right in any language.
        dir="ltr"
        className={`pressable flex h-7 min-w-24 items-center justify-center gap-1 rounded-[8px] px-2 text-caption outline-none focus-visible:ring-1 focus-visible:ring-label-3 ${
          rec.recording ? "bg-secondary-container text-on-secondary-container ring-1 ring-label-3" : "bg-fill-2 text-label-2"
        }`}
      >
        {rec.recording ? (
          t("Kombination drücken …")
        ) : caps.length ? (
          caps.map((k, i) => (
            <kbd key={i} className="rounded-[5px] bg-fill-2 px-1.5 py-0.5 font-sans text-caption material:rounded-[8px] material:bg-fill-3 material:border-b-2 material:border-separator material:font-semibold">
              {k}
            </kbd>
          ))
        ) : (
          <span className="text-label-3">{t("Nicht gesetzt")}</span>
        )}
      </button>
      {value && !rec.recording && (
        <button aria-label={t("Tastenkürzel entfernen")} title={t("Tastenkürzel entfernen")} className="pressable p-1 text-label-3 hover:text-label-2" onClick={onClear}>
          <X size={12} weight="bold" />
        </button>
      )}
    </div>
  );
}

/** One shortcut's state, shared by its row and its captioned field. */
function useHotkey(kind: HotkeyKind) {
  const s = settings.use();
  const status = hotkeyStatus.use()[kind];
  const value = s.behavior.hotkeys[kind];
  const save = (text: string) => updateBehavior((b) => ({ hotkeys: { ...b.hotkeys, [kind]: text } }));
  const rec = useRecorder(kind, save);
  const byDesktop = shortcutsByDesktop.use() && (kind === "open" || kind === "hide" || kind === "mic");
  const clash = conflicts(usableHotkeys(s), takenByLauncher(s))[kind];
  // AltGr is a Windows and Linux key; a Mac types its characters with Option alone.
  const altGr = !isMac && altGrRisk(kind, value);
  return { s, status, value, save, rec, byDesktop, clash, altGr };
}

/**
 * One shortcut as a captioned field for a shared row (the Translate settings): the name above the box, and
 * below it only what is wrong with this combination (AltGr risk, clash, taken) — each field keeps its own
 * warning, since it belongs to the combination, not the row.
 */
export function HotkeyField({ kind }: { kind: HotkeyKind }) {
  const { status, value, save, rec, clash, altGr } = useHotkey(kind);
  const warn = !!rec.error || !!clash || status === "in-use" || status === "invalid" || altGr;
  return (
    <div className="flex flex-col items-center gap-1">
      <span className="text-caption text-label-2">{t(hotkeyLabel[kind])}</span>
      <ShortcutBox rec={rec} value={value} name={t(hotkeyLabel[kind])} onClear={() => save("")} />
      {warn && <span className="max-w-56 text-center text-caption">{shortcutHint({ error: rec.error, clash, status, altGr }, "")}</span>}
    </div>
  );
}

function HotkeyRow({ kind, icon }: { kind: HotkeyKind; icon: RowSymbol }) {
  const { s, status, value, save, rec, byDesktop, clash, altGr } = useHotkey(kind);
  const off =
    kind === "todoDone" && value
      ? !s.taskbar.enabled
        ? t("Die Taskleiste ist aus; das Tastenkürzel wirkt, sobald du sie einschaltest")
        : !barWidgets(s.taskbar.zones).includes("todo")
          ? t("Das Widget „Nächstes To-do“ ist nicht auf der Leiste; das Tastenkürzel wirkt, sobald du es hinzufügst")
          : undefined
      : undefined;
  // The desktop's portal gives the keys (its own dialog and settings), so there is nothing to record here.
  if (byDesktop) return <Row icon={icon} label={t(hotkeyLabel[kind])} hint={t("Das Tastenkürzel legt der Desktop fest, in seinen Einstellungen unter Tastenkürzel")} />;
  return (
    <Row icon={icon} label={t(hotkeyLabel[kind])} hint={shortcutHint({ error: rec.error, clash, status, altGr, off }, t(hotkeyHint[kind]))}>
      <ShortcutBox rec={rec} value={value} name={t(hotkeyLabel[kind])} onClear={() => save("")} />
    </Row>
  );
}

/**
 * The tools' own shortcuts: one row per tool that has one, in dock order, and a menu that adds a tool. A tool picked there
 * gets its row at once, recording; pressed nothing (Esc, a click elsewhere), the row goes again.
 */
function ToolHotkeys() {
  const s = settings.use();
  const byDesktop = shortcutsByDesktop.use();
  const [adding, setAdding] = useState<string | null>(null);
  const saved = s.behavior.toolHotkeys;
  // Tools in the dock that exist here (a removed plugin's shortcut stays saved but has no row).
  const known = s.tools.filter((x) => findTab(x.id));
  const rows = known.filter((x) => saved[x.id] || x.id === adding).map((x) => x.id);
  const free = known.filter((x) => x.enabled && !saved[x.id] && x.id !== adding);
  return (
    <>
      {rows.map((id) => (
        <ToolHotkeyRow key={id} id={id} adding={id === adding} onStop={() => setAdding(null)} />
      ))}
      {/* With the desktop choosing the keys (linux/shortcuts.rs) a new tool shortcut has no key to record; the ones saved before stay. */}
      {free.length > 0 && !byDesktop && (
        <Row icon="keyboard" label={t("Tool direkt öffnen")} hint={t("Ein eigenes Tastenkürzel öffnet die Notch gleich auf einem Tool")}>
          <Select<string>
            value=""
            options={free.map((x) => ({ value: x.id, label: toolName(x.id) }))}
            onChange={setAdding}
            trigger={{
              label: t("Tool für ein Tastenkürzel wählen"),
              menuWidth: 200,
              className: "pressable pressable-fill flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-fill-2 px-3 text-footnote font-medium text-label",
              content: (
                <>
                  <Plus size={12} weight="bold" />
                  {t("Tool wählen")}
                </>
              ),
            }}
          />
        </Row>
      )}
    </>
  );
}

function ToolHotkeyRow({ id, adding, onStop }: { id: string; adding: boolean; onStop: () => void }) {
  const s = settings.use();
  const status = toolHotkeyStatus.use()[id];
  const value = s.behavior.toolHotkeys[id] ?? "";
  const save = (text: string) =>
    updateBehavior((b) => {
      const next = { ...b.toolHotkeys };
      if (text) next[id] = text;
      else delete next[id];
      return { toolHotkeys: next };
    });
  const rec = useRecorder("open", save, onStop);
  // Added from the menu: straight into recording.
  useEffect(() => {
    if (adding) rec.start();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const off = !s.tools.some((x) => x.id === id && x.enabled);
  const clash = off ? null : (toolConflicts(usableHotkeys(s), activeToolHotkeys(s), takenByLauncher(s))[id] ?? null);
  const altGr = !isMac && altGrRisk("open", value);
  const tab = findTab(id);
  const name = toolName(id);
  return (
    <Row icon="keyboard"
      label={
        <span className="flex items-center gap-1.5">
          {tab && <tab.icon size={13} weight="bold" className="shrink-0 text-label-2" />}
          {name}
        </span>
      }
      hint={shortcutHint({ error: rec.error, clash, status, altGr, off }, t("Öffnet die Notch auf diesem Tool; noch einmal gedrückt, schließt sie"))}
    >
      <ShortcutBox rec={rec} value={value} name={name} onClear={() => save("")} />
    </Row>
  );
}

function Panel() {
  const { behavior: b, tools } = settings.use();
  // The installed plugins' tools count too: those enabled and those with a saved size.
  const plugins = [...tools.map((x) => x.id), ...Object.keys(b.sizes)].filter((id) => id.startsWith("plugin:")).map(findTab);
  const all = [...new Map([...tabs, settingsTab, ...plugins].filter((x): x is NotchTab => !!x).map((x) => [x.id, x])).values()];
  const defs = Object.fromEntries(all.map((tab) => [tab.id, tab.size]));
  const quick = currentQuick(defs, b.sizes);
  return (
    <Group title={t("Offenes Panel")}>
      <Row icon="aspect_ratio" label={t("Größe")} hint={t("Pro Tool an den Rändern des offenen Panels ziehen; Doppelklick setzt zurück")}>
        <Segmented<QuickSize | "custom">
          id="panel-size"
          label={t("Größe")}
          size="sm"
          value={quick ?? "custom"}
          onChange={(q) => {
            if (q === "custom") return;
            updateBehavior({ sizes: q === "standard" ? {} : Object.fromEntries(all.map((tab) => [tab.id, quickSize(tab.size, q)])) });
          }}
          options={[
            { value: "compact", label: t("Kompakt") },
            { value: "standard", label: t("Standard") },
            { value: "spacious", label: t("Geräumig") },
          ]}
        />
      </Row>
      <Row icon="open_in_full" label={t("Größe an den Rändern ziehen")} hint={t("Aus ändert sich die Größe nur hier und mit dem Tastenkürzel dafür")}>
        <Switch label={t("Größe an den Rändern ziehen")} checked={b.resizeEdges} onChange={(resizeEdges) => updateBehavior({ resizeEdges })} />
      </Row>
      {/* #76: under the header or at the bottom, with or without the capsule behind its icons. */}
      <Row icon="dock_to_bottom" label={t("Werkzeugleiste")}>
        <Segmented<"bottom" | "top">
          id="panel-tool-bar"
          label={t("Werkzeugleiste")}
          size="sm"
          value={b.toolBar}
          onChange={(toolBar) => updateBehavior({ toolBar })}
          options={[
            { value: "bottom", label: t("Unten") },
            { value: "top", label: t("Oben") },
          ]}
        />
      </Row>
      <Row icon="format_color_fill" label={t("Hintergrund der Werkzeugleiste")}>
        <Switch label={t("Hintergrund der Werkzeugleiste")} checked={b.toolBarFill} onChange={(toolBarFill) => updateBehavior({ toolBarFill })} />
      </Row>
      <Row icon="label" label={t("Name des gewählten Tools")}>
        <Switch label={t("Name des gewählten Tools")} checked={b.toolNames} onChange={(toolNames) => updateBehavior({ toolNames })} />
      </Row>
      <Row icon="zoom_in" label={t("Skalierung")} hint={t("Zeichnet Crest größer, wie eine höhere Windows-Skalierung nur für Crest")}>
        {/* Steps instead of a slider: the scale redraws the whole page, so a dragged thumb would move under the pointer. */}
        <div id="panel-scale" className="flex shrink-0 items-center gap-2">
          <Button disabled={b.scale === PANEL_SCALES[0]} onClick={() => updateBehavior({ scale: stepScale(b.scale, -1) })}>
            −
          </Button>
          <span className="tabular w-12 text-center text-footnote text-label" aria-live="polite">
            {b.scale} %
          </span>
          <Button disabled={b.scale === PANEL_SCALES[PANEL_SCALES.length - 1]} onClick={() => updateBehavior({ scale: stepScale(b.scale, 1) })}>
            +
          </Button>
        </div>
      </Row>
    </Group>
  );
}

function Mouse() {
  const b = settings.use().behavior;
  return (
    <Group title={t("Maus")}>
      <Row icon="right_click" label={t("Rechtsklick öffnet die Einstellungen")}>
        <Switch label={t("Rechtsklick öffnet die Einstellungen")} checked={b.rightClickSettings} onChange={(rightClickSettings) => updateBehavior({ rightClickSettings })} />
      </Row>
      <Row icon="mouse" label={t("Mausrad wechselt das Tool")} hint={t("Über dem offenen Panel, wo nichts scrollt")}>
        <Switch label={t("Mausrad wechselt das Tool")} checked={b.wheelTools} onChange={(wheelTools) => updateBehavior({ wheelTools })} />
      </Row>
    </Group>
  );
}

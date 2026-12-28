import { useContext, useEffect, useState, type CSSProperties, type KeyboardEvent } from "react";
import { AnimatePresence } from "motion/react";
import { Check, Plus, X } from "../../ui/iconset";
import { t } from "../../i18n";
import { fontEpoch } from "../../notch/row/measure";
import { nav } from "../../notch/nav";
import { secrets } from "../../platform/services";
import type { PartId } from "../../notch/row/parts";
import { partInfo } from "../../notch/row/partInfo";
import { settings, type Settings } from "../../settings/store";
import type { RowSymbol } from "../../ui/materialNames";
import { Button, Group, Row, Segmented, Select, Switch } from "../../ui/controls";
import { localEvents } from "../calendar/store";
import { clocks } from "../clocks/store";
import { normalizeZones } from "../clocks/zones";
import { partNames } from "../notices/pluginParts";
import { plugins } from "../plugins/store";
import { SearchIndexContext } from "../settings/searchIndex";
import { liveSupport } from "../../notch/glass/live";
import { darkInk, useClosedInk } from "../themes/store";
import { barLook } from "./look";
import { RANGE_LABEL } from "./markets";
import { CRYPTO_COINS, MARKET_RANGES, PROGRESS_STYLES, SYS_IDS, variantOf, type ProgressStyle, type SysId, type Zone } from "./model";
import { SearchBoxFace, SYS_INFO } from "./window/SysItems";
import { SAMPLE_AT, SAMPLE_TIMER, sampleFeed } from "./sampleFeed";
import { statusPill } from "./statusModel";
import { setTaskbar } from "./store";
import { UnreadPicks } from "./UnreadPicks";
import { StockField, widgetNeeds } from "./WidgetRows";
import { addWidget, applyChoice, barWidgets, chosenChoice, offeredWidgets, pillWidget, previewInk, removeWidget, variantKey, widgetChoices, type Removable, type WidgetChoice } from "./widgets";
import { widgetBody } from "./window/Widget";

/*
 * Settings → Taskbar → Widgets: every widget with how it looks on the bar, the versions to choose from, and Add or Remove. It only
 * saves, as the other Taskbar pages: the bar redraws on the settings.
 */

/** The bar's zones, physical, as Items names them. */
const ZONES: { zone: Zone; label: string }[] = [
  { zone: "left", label: "Linke Seite" },
  { zone: "center", label: "Mitte" },
  { zone: "right", label: "Rechte Seite" },
];

/** A version's name; the digital clock's two by its date. */
const VARIANT_LABEL: Record<string, string> = {
  temp: "Temperatur",
  icon: "Nur Symbol",
  condition: "Symbol und Wetterlage",
  hours: "Nächste Stunden",
  analog: "Analog",
  zones: "Zwei Zeitzonen",
  dials: "Rundanzeigen",
  bars: "Balken",
  line: "CPU-Verlauf",
  countdown: "Countdown",
  ring: "Ring",
  system: "Systemlaufwerk",
  all: "Alle Laufwerke",
  fullest: "Vollstes Laufwerk",
  net: "Netzwerkverlauf",
  cpu: "Nach CPU",
  ram: "Nach Speicher",
  cells: "Zellen",
  gauge: "Zeiger",
  dots: "Punkte",
  classic: "Klassisch",
  coin: "Münze",
  stock: "Aktie",
  portfolio: "Depot",
  text: "Titelzeile",
  play: "Mit Wiedergabetaste",
  cover: "Cover und Tasten",
  disc: "Rund",
  track: "Mit Fortschritt",
  mic: "Nur Mikrofon",
  both: "Mikrofon und Ton",
  flip: "Klappzahlen",
  segment: "Segmentanzeige",
  weather: "Uhrzeit und Wetter",
  fulldate: "Wochentag und Datum",
  sheet: "Kalenderblatt",
  week: "Woche",
  world: "Andere Stadt",
  cities: "Weltuhren",
  // Today, not "Tag": that key is the daytime of the weather in several languages.
  day: "Heute",
  today: "Heute",
  overview: "Übersicht",
  month: "Monat",
  year: "Jahr",
  details: "Details",
  forecast: "Nächste Tage",
  sun: "Sonnenaufgang und Sonnenuntergang",
  history: "Letzte 10 Minuten",
  fans: "Lüfter",
  lowest: "Schwächster Akku",
  devices: "Alle Geräte",
  left: "Mit Restzeit",
  badge: "Symbol mit Zähler",
  // Unread's second version; `apps` is Screen Time's Top apps.
  each: "Jede App einzeln",
  total: "Gesamtzeit",
  apps: "Top-Apps",
  hourly: "Nach Stunden",
  fullday: "Ganzer Tag",
  ahead: "Nächste Stunden",
  thumb: "Vorschau",
  keys: "Vorschau und Tasten",
  mrr: "MRR",
  visits: "Besuche",
  traffic: "Datenverkehr",
  workers: "Workers",
};
/** Each widget's row symbol under Material: the Material name of its partInfo icon, as the Content and Items lists draw it; the brand logos have none and keep a symbol of their own. */
const SYMBOL: Record<PartId, RowSymbol> = {
  timer: "timer",
  discord: "record_voice_over",
  rings: "donut_large",
  title: "music_note",
  readings: "memory",
  equalizer: "graphic_eq",
  clock: "schedule",
  github: "trending_up",
  leetcode: "data_object",
  calendar: "calendar_today",
  script: "terminal",
  downloads: "download",
  weather: "partly_cloudy_day",
  disk: "storage",
  processes: "web_asset",
  battery: "battery_full",
  mic: "mic",
  stopwatch: "update",
  todo: "check_circle",
  note: "edit_square",
  progress: "speed",
  date: "looks_one",
  world: "public",
  currency: "swap_horiz",
  crypto: "show_chart",
  temps: "thermometer",
  bluetooth: "bluetooth",
  keepawake: "coffee",
  unread: "chat_bubble",
  screentime: "hourglass_top",
  timeline: "wb_twilight",
  wallpaper: "image",
  revenue: "attach_money",
  cloudflare: "cloud",
  plugin: "extension",
};
/** Each Windows button's row symbol under Material: the Material glyph of its own icon (SysItems.tsx SYS_INFO). */
const SYS_SYMBOL: Record<SysId, RowSymbol> = {
  search: "search",
  taskview: "content_copy",
  widgets: "grid_view",
  desktop: "desktop_windows",
  input: "translate",
  privacy: "mic",
  recycle: "delete",
  theme: "dark_mode",
  keyboard: "keyboard",
  notifications: "notifications",
  dnd: "notifications_off",
  recent: "file_copy",
  searchbox: "auto_awesome",
  deskicons: "apps",
  eject: "eject",
  hotspot: "wifi_tethering",
};
const choiceLabel = (c: WidgetChoice) => t(c.variant === "digital" ? (c.date ? "Uhrzeit und Datum" : "Nur Uhrzeit") : VARIANT_LABEL[c.variant ?? ""]);

export function WidgetsPage() {
  fontEpoch.use();
  const s = settings.use();
  const zones = normalizeZones(clocks.use());
  const pluginNames = plugins.use(partNames);
  // The settings search reads only the rows of its hidden copy: the versions, each drawn as on the bar, are most of this page's work.
  const indexed = useContext(SearchIndexContext);
  return (
    <>
      <Group id="settings-taskbar-widgets">
        <SearchBoxRow s={s} />
        {offeredWidgets(s.taskbar.zones, pluginNames !== "").map((id) => (
          <div key={id}>
            <WidgetRow id={id} s={s} zoned={zones.length > 0} pluginNames={pluginNames} />
            {!indexed && <Versions id={id} s={s} zones={zones} />}
            {id === "unread" && <UnreadPicks />}
          </div>
        ))}
      </Group>
      <WindowsButtons s={s} />
    </>
  );
}

/** After the widgets: Windows' own buttons, each added or removed as a widget is (Items adds them too, with Add Windows button). */
function WindowsButtons({ s }: { s: Settings }) {
  return (
    <Group id="settings-taskbar-windows-buttons" title={t("Windows-Schaltflächen")}>
      {SYS_IDS.filter((id) => id !== "searchbox").map((id) => (
        <SysRow key={id} id={id} s={s} />
      ))}
    </Group>
  );
}

/** A widget's name, what it shows nothing without (or for Plugins the plugins that use it), and its Remove button on the bar or its Add menu off it. */
function WidgetRow({ id, s, zoned, pluginNames }: { id: PartId; s: Settings; zoned: boolean; pluginNames: string }) {
  const on = barWidgets(s.taskbar.zones).includes(id);
  const hasLocalCalendar = localEvents.use((list) => list.length > 0);
  return (
    <Row icon={SYMBOL[id]} label={t(partInfo[id].label)} hint={(id === "plugin" ? pluginNames : widgetNeeds(s, zoned, hasLocalCalendar)[id]) || undefined}>
      <AddRemove id={id} on={on} />
    </Row>
  );
}

/** The search box, first among the widgets: a widget on the bar, though stored as Windows' `sys:searchbox`; its face as the bar draws it. */
function SearchBoxRow({ s }: { s: Settings }) {
  const on = Object.values(s.taskbar.zones).some((items) => items.includes("sys:searchbox"));
  const surface = usePreviewSurface(s);
  return (
    <div>
      <Row icon={SYS_SYMBOL.searchbox} label={t(SYS_INFO.searchbox.label)} hint={t("Apps, Dateien, Rechnungen und Einstellungen, mit KI auf Wunsch")}>
        <AddRemove id="sys:searchbox" on={on} />
      </Row>
      <div className="flex flex-wrap gap-3 px-3 pb-3">
        <span aria-hidden dir="ltr" className="flex h-11 items-center rounded-[10px] px-2 material:rounded-[12px]" style={surface}>
          <SearchBoxFace k={1} />
        </span>
      </div>
      <Row icon="auto_awesome" label={t("Farbige Pixel im Suchfeld")}>
        <Switch label={t("Farbige Pixel im Suchfeld")} checked={s.taskbar.searchGlow} onChange={(on) => setTaskbar({ searchGlow: on })} />
      </Row>
    </div>
  );
}

/** One of Windows' buttons (model.ts SYS_IDS), as Items adds them: its name and its Remove button on the bar or its Add menu off it. */
function SysRow({ id, s }: { id: SysId; s: Settings }) {
  const item = `sys:${id}` as const;
  return (
    <Row icon={SYS_SYMBOL[id]} label={t(SYS_INFO[id].label)}>
      <AddRemove id={item} on={Object.values(s.taskbar.zones).some((items) => items.includes(item))} />
    </Row>
  );
}

/** A row's Remove button while `id` is on the bar, its Add menu of the three zones otherwise. */
function AddRemove({ id, on }: { id: Removable; on: boolean }) {
  return on ? (
    <button
      aria-label={t("Entfernen")}
      title={t("Entfernen")}
      onClick={() => setTaskbar((cur) => ({ zones: removeWidget(cur.zones, id) }))}
      className="pressable flex size-6 shrink-0 items-center justify-center rounded-full text-label-3 hover:bg-fill-2 hover:text-label-2"
    >
      <X size={12} weight="bold" />
    </button>
  ) : (
    <Select<string>
      width="shrink-0"
      value=""
      options={ZONES.map((z) => ({ value: z.zone, label: t(z.label) }))}
      onChange={(to) => {
        const z = ZONES.find((x) => x.zone === to);
        if (z) setTaskbar((cur) => ({ zones: addWidget(cur.zones, id, z.zone) }));
      }}
      trigger={{
        label: t("Hinzufügen"),
        menuWidth: 160,
        className: "pressable pressable-fill flex h-7 items-center gap-1.5 rounded-full bg-fill-2 px-2.5 text-footnote font-medium text-label",
        content: (
          <>
            <Plus size={13} weight="bold" />
            <span>{t("Hinzufügen")}</span>
          </>
        ),
      }}
    />
  );
}

/**
 * A widget's previews: one alone, or its versions as a radio group, the saved one checked; the arrows move and pick. Downloads shows
 * itself during a download and with none, captioned (issue 72): between downloads the bar draws only its dimmed icon.
 */
function Versions({ id, s, zones }: { id: PartId; s: Settings; zones: readonly string[] }) {
  const choices = widgetChoices(id, zones.length > 0);
  const chosen = chosenChoice(id, s.taskbar.variants, s.taskbar.clock.date, zones.length > 0);
  if (choices.length === 1)
    return (
      <div className="flex flex-wrap gap-3 px-3 pb-3">
        {id === "downloads" ? (
          [false, true].map((idle) => (
            <div key={String(idle)} className="flex flex-col items-center gap-1">
              <Preview id={id} choice={choices[0]} s={s} zones={zones} idle={idle} />
              <span className="px-1.5 pb-1 text-caption text-label-2">{t(idle ? "Kein Download" : "Während eines Downloads")}</span>
            </div>
          ))
        ) : (
          <Preview id={id} choice={choices[0]} s={s} zones={zones} />
        )}
      </div>
    );
  // Decision 17: a pick that changes nothing saved writes nothing; the version shown may differ from the saved one (applyChoice).
  const pick = (i: number) => {
    const p = applyChoice(settings.get().taskbar, id, choices[i]);
    if (Object.keys(p).length) setTaskbar(p);
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const j = variantKey(e.key, i, choices.length, document.documentElement.dir === "rtl");
    if (j === undefined) return;
    e.preventDefault();
    (e.currentTarget.parentElement?.children[j] as HTMLElement | undefined)?.focus();
    pick(j);
  };
  const radios = (
    <div role="radiogroup" aria-label={t("Version")} className="flex flex-wrap gap-3 px-3 pb-3">
      {choices.map((c, i) => (
        <button
          key={i}
          role="radio"
          aria-checked={i === chosen}
          tabIndex={i === chosen ? 0 : -1}
          onClick={() => pick(i)}
          onKeyDown={(e) => onKey(e, i)}
          // The ring marks the version chosen, an outline outside it the focus, which lands on that same version. Under Material a
          // radio card as StyleCards draws it: the chosen one tonal with a primary ring, the others lit by a state layer on hover.
          className={`flex flex-col items-center gap-1 rounded-[10px] outline-offset-2 outline-label-2 focus-visible:outline-2 material:rounded-[16px] material:p-1 ${
            i === chosen ? "ring-2 ring-accent material:bg-secondary-container material:ring-primary" : "material:hover:bg-fill-2"
          }`}
        >
          <Preview id={id} choice={c} s={s} zones={zones} />
          <span className={`px-1.5 pb-1 text-caption ${i === chosen ? "text-label material:text-on-secondary-container" : "text-label-2"}`}>{choiceLabel(c)}</span>
        </button>
      ))}
    </div>
  );
  if (id === "revenue" || id === "cloudflare")
    return (
      <>
        {radios}
        <KeyGuide service={id === "revenue" ? "stripe" : "cloudflare"} />
      </>
    );
  if (id === "progress")
    return (
      <>
        {radios}
        <ProgressOptions s={s} />
      </>
    );
  return id === "crypto" ? (
    <>
      {radios}
      <MarketOptions s={s} />
    </>
  ) : (
    radios
  );
}

/** Each service's key: its name in Crest's store and the three steps, where to make it, what it may read, where it goes in Crest. */
const KEY_GUIDES = {
  stripe: {
    name: "Stripe",
    secret: "stripe.key",
    steps: [
      "Öffne im Stripe-Dashboard Entwickler → API-Schlüssel und erstelle einen eingeschränkten Schlüssel",
      "Gib ihm nur Leserechte für Balance und Subscriptions",
      "Füge ihn in Crest unter Einstellungen → Verbindungen → Stripe ein",
    ],
  },
  cloudflare: {
    name: "Cloudflare",
    secret: "cloudflare.token",
    steps: [
      "Öffne im Cloudflare-Dashboard Mein Profil → API-Tokens und erstelle einen eigenen Token",
      "Gib ihm nur Leserechte: Zone Read und Analytics Read, für Workers auch Account Analytics Read",
      "Füge ihn in Crest unter Einstellungen → Verbindungen → Cloudflare ein und wähle die Website",
    ],
  },
} as const;

/**
 * Under Revenue's and Cloudflare's versions: how to make the key the widget reads and where it goes in Crest, with the way there,
 * and once it is saved, that it is.
 */
function KeyGuide({ service }: { service: keyof typeof KEY_GUIDES }) {
  const guide = KEY_GUIDES[service];
  const [stored, setStored] = useState(false);
  useEffect(() => {
    let live = true;
    void secrets.has(guide.secret).then((has) => live && setStored(has), () => {});
    return () => {
      live = false;
    };
  }, [guide.secret]);
  return (
    <div className="mx-3 mb-3 flex flex-col gap-2 rounded-[10px] bg-fill-2 p-3">
      <p className="text-footnote font-medium text-label">{t("{name} verbinden", { name: guide.name })}</p>
      <ol className="flex list-decimal flex-col gap-1 ps-4 text-caption text-label-2">
        {guide.steps.map((step) => (
          <li key={step}>{t(step)}</li>
        ))}
      </ol>
      <div className="flex items-center gap-3">
        <Button onClick={() => nav.set({ tabId: "settings", section: service })}>{t("Zu den Verbindungen")}</Button>
        {stored && (
          <span className="flex items-center gap-1 text-caption text-label-2">
            <Check size={12} weight="bold" className="text-green" />
            {t("Schlüssel gespeichert")}
          </span>
        )}
      </div>
    </div>
  );
}

const PROGRESS_STYLE_LABEL: Record<ProgressStyle, string> = { bar: "Linie", dots: "Punkte" };

/** Under the Time progress widget's versions: solid bar or ten dots for the active span. */
function ProgressOptions({ s }: { s: Settings }) {
  return (
    <div className="flex flex-wrap items-center gap-3 px-3 pb-3">
      <Segmented
        id="progress-style"
        label={t("Stil")}
        size="sm"
        value={s.taskbar.progressStyle}
        onChange={(progressStyle) => setTaskbar({ progressStyle })}
        options={PROGRESS_STYLES.map((style) => ({ value: style, label: t(PROGRESS_STYLE_LABEL[style]) }))}
      />
    </div>
  );
}

/**
 * Under the crypto widget's versions: the coin of the Coin version or the stock of the Stock version (both also in its row in Items),
 * and the range every version's line and change span.
 */
function MarketOptions({ s }: { s: Settings }) {
  const v = variantOf(s.taskbar.variants, "crypto");
  return (
    <div className="flex flex-wrap items-center gap-3 px-3 pb-3">
      {v === "coin" && <Select value={s.taskbar.coin} options={CRYPTO_COINS.map((c) => ({ value: c, label: c }))} onChange={(coin) => setTaskbar({ coin })} width="w-24" />}
      {v === "stock" && <StockField value={s.taskbar.stock} />}
      <Segmented
        id="market-range"
        label={t("Zeitspanne")}
        size="sm"
        value={s.taskbar.marketRange}
        onChange={(marketRange) => setTaskbar({ marketRange })}
        options={MARKET_RANGES.map((r) => ({ value: r, label: t(RANGE_LABEL[r]) }))}
      />
    </div>
  );
}

/**
 * One version on the bar's surface, as the bar draws it (decision 16): the bar's ink (previewInk: Dark's under Liquid Glass +, the
 * closed notch's with Background Notch, the theme's otherwise) on the surface's colour; 44 px tall, at scale 1, on the pill where the bar has one. Sample data only: the equalizer rests (paused),
 * the timer is SAMPLE_TIMER and the clocks show SAMPLE_AT, so the page never starts the audio capture, reads the real timer or ticks.
 * `idle` takes the downloads out of the sample, so Downloads draws its dimmed icon as the bar does with none.
 */
/** A preview's ground: the bar's colour read through the ink's own tokens, Dark's surface under Liquid Glass +, so white text stays on dark. */
function usePreviewSurface({ taskbar }: Settings): CSSProperties {
  const closed = useClosedInk(undefined);
  const supported = liveSupport.use()?.supported === true;
  const ink = previewInk(barLook(taskbar, supported), taskbar.surface, closed, darkInk());
  return { ...ink, background: taskbar.surface === "notch" ? "var(--notch-closed)" : "var(--color-notch)" };
}

function Preview({ id, choice, s, zones, idle }: { id: PartId; choice: WidgetChoice; s: Settings; zones: readonly string[]; idle?: boolean }) {
  const { taskbar, units, music } = s;
  const surface = usePreviewSurface(s);
  // The network's line draws download and upload, so its sample has them with NET off for the notch too.
  const feed = sampleFeed(choice.variant === "net" ? { ...s.closed.readings, net: true } : s.closed.readings);
  const { node, width } = widgetBody(id, {
    feed: idle ? { ...feed, downloads: [] } : feed,
    paused: true,
    hovered: false,
    clock: { ...taskbar.clock, date: choice.date ?? taskbar.clock.date },
    h12: units.clock === "12",
    titleLoop: music.titleLoop,
    timerRunning: true,
    timerDuration: SAMPLE_TIMER.duration,
    variants: choice.variant ? { [id]: choice.variant } : {},
    progressStyle: taskbar.progressStyle,
    zones,
    at: SAMPLE_AT,
    sample: true,
  });
  const pill = pillWidget(id, taskbar.shape === "tiles") ? statusPill(44) : null;
  return (
    // Hidden from screen readers: a radio is named by its version, not by the sample's figures. Left to right, as the bar's ink is.
    <span aria-hidden dir="ltr" className="flex h-11 items-center rounded-[10px] px-2 material:rounded-[12px]" style={surface}>
      <span className={pill ? "flex items-center rounded-full bg-fill-2" : "flex"} style={pill ? { height: pill.height, paddingInline: pill.pad } : undefined}>
        <span className="grid h-[30px] overflow-clip" style={{ width }}>
          <AnimatePresence initial={false}>{node}</AnimatePresence>
        </span>
      </span>
    </span>
  );
}

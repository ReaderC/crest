import { useContext, useEffect, useState } from "react";
import { settings, updateSettings } from "../../settings/store";
import { Button, Group, Row, Segmented, Select } from "../../ui/controls";
import { capture } from "../../platform/services";
import { lang, locale, t } from "../../i18n";
import { SearchIndexContext } from "../settings/searchIndex";
import { createStore } from "../../lib/store";
import { CARD_MAXES, CARD_SPEEDS } from "./logic";
import { X } from "../../ui/iconset";
import type { ReactNode } from "react";

/**
 * Settings > Tools: which OCR reads a screen region, and how its card scrolls.
 * Always shown on Windows: the recognition shortcut (recorded in Settings > Window, with the
 * other shortcuts) uses the same engine with this tool itself off.
 */
export function OcrSettings() {
  const s = settings.use();
  const names = new Intl.DisplayNames([lang()], { type: "language" });
  const nameOf = (code: string) => {
    const name = names.of(code) ?? code;
    return name.charAt(0).toLocaleUpperCase(locale()) + name.slice(1);
  };
  const set = (patch: Partial<typeof s.ocr>) => updateSettings((cur) => ({ ocr: { ...cur.ocr, ...patch } }));
  return (
    <Group id="settings-ocr" title={t("Texterkennung")}>
      <OcrSection nameOf={nameOf} enabled={s.ocr.enhanced} onEnabled={(enhanced) => set({ enhanced })} model={s.ocr.model} onModel={(model) => set({ model })} />
      <Row icon="keyboard" label={t("Text in der geschlossenen Notch")} hint={t("Die meisten Zeichen und die Geschwindigkeit, mit denen der erkannte Text durch die geschlossene Notch läuft; der ganze Text steht im Werkzeug.")}>
        <div className="flex items-start gap-3">
          <Captioned caption={t("Zeichen")}>
            <Select value={String(s.ocr.cardMax)} options={CARD_MAXES.map((n) => ({ value: String(n), label: t("bis {n} Zeichen", { n }) }))} onChange={(v) => set({ cardMax: Number(v) })} />
          </Captioned>
          <Captioned caption={t("Geschwindigkeit")}>
            <Select value={String(s.ocr.cardSpeed)} options={CARD_SPEEDS.map((n) => ({ value: String(n), label: t(n === 16 ? "Langsam" : n === 40 ? "Schnell" : "Normal") }))} onChange={(v) => set({ cardSpeed: Number(v) })} />
          </Captioned>
        </div>
      </Row>
    </Group>
  );
}

/**
 * The OCR packs on offer: capability tag, the tags Windows reports once installed, the name to show, and the
 * pack's rough download size in MB (Windows reports no size for these, so these are known approximations).
 */
const OCR_PACKS: { tag: string; installed: string[]; name: string; mb: number }[] = [
  { tag: "en-US", installed: ["en"], name: "en", mb: 1 },
  { tag: "ja-JP", installed: ["ja"], name: "ja", mb: 2 },
  { tag: "ko-KR", installed: ["ko"], name: "ko", mb: 4 },
  { tag: "de-DE", installed: ["de"], name: "de", mb: 1 },
  { tag: "fr-FR", installed: ["fr"], name: "fr", mb: 1 },
  { tag: "es-ES", installed: ["es"], name: "es", mb: 1 },
  { tag: "ru-RU", installed: ["ru"], name: "ru", mb: 1 },
  { tag: "zh-CN", installed: ["zh-hans", "zh-cn", "zh-sg"], name: "zh-Hans", mb: 4 },
  { tag: "zh-TW", installed: ["zh-hant", "zh-tw", "zh-hk", "zh-mo"], name: "zh-Hant", mb: 4 },
];

/**
 * Which OCR reads the screen region: Windows' own, with its language packs, or the enhanced component.
 * One row picks, the row below it is whichever was picked; picking Windows turns the component off.
 */
function OcrSection({ nameOf, enabled, onEnabled, model, onModel }: { nameOf: (code: string) => string; enabled: boolean; onEnabled: (v: boolean) => void; model: "v5" | "v6"; onModel: (v: "v5" | "v6") => void }) {
  const [view, setView] = useState<"windows" | "enhanced">(enabled ? "enhanced" : "windows");
  const [explain, setExplain] = useState(false);
  // The setting can change elsewhere (another window, a restore): the switch follows it.
  useEffect(() => setView(enabled ? "enhanced" : "windows"), [enabled]);
  return (
    <>
      <Row icon="screen_search_desktop" label={t("Texterkennung")} hint={t("Die gewählte Texterkennung liest den Bildschirmbereich, den das Werkzeug oder sein Tastenkürzel aufnimmt.")}>
        {/* The difference explained is between the two ways of reading, so its button sits
            with this choice, not with the model below. It wraps under the switch rather
            than squeezing the label when a language's word for it runs long. */}
        <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
          <Button onClick={() => setExplain(true)}>{t("Unterschied")}</Button>
          <Segmented
            id="ocr-engine"
            label={t("Texterkennung")}
            value={view}
            options={[
              { value: "windows", label: "Windows" },
              { value: "enhanced", label: t("Erweitert") },
            ]}
            onChange={(v) => {
              setView(v);
              onEnabled(v === "enhanced");
            }}
          />
        </div>
      </Row>
      {explain && <OcrDifference onClose={() => setExplain(false)} />}
      {view === "windows" ? <OcrPacks nameOf={nameOf} /> : <EnhancedOcr model={model} onModel={onModel} />}
    </>
  );
}

/** Windows' OCR language packs: which of the common ones are installed, a download for the rest, and a removal. */
// The last known pack list, kept across mounts: switching back to Windows OCR shows it at once instead of
// an empty row that pops in when the query answers. A store, not a plain variable: a query
// outlives the row that sent it (Settings closed and reopened mid-install), and the row on
// screen must see the answer the unmounted row's change brought back.
const packsCache = createStore<string[] | null>(null);
// The pack query's generation, module-level like the cache it writes: a counter inside the
// component cannot retire a query another instance sent, so a slow answer from before an
// install could land after the install's own re-read and write the old list back.
let packsLoad = 0;
/**
 * A pack change or component change already running, across remounts of these rows: a store,
 * so a row that mounts again mid-change shows it busy and disabled instead of swallowing
 * the click. The value names the change and its target ("pack:install:ja-JP",
 * "component:download:v5"), so the busy label shows on that pack or model alone.
 */
const ocrChange = createStore<string | null>(null);

/**
 * The last failed change per target ("pack:ja-JP", "component:v5"), across remounts: a
 * download that fails while Settings is closed must still say why when it is opened again,
 * instead of leaving a plain download button and no trace of the failure. The code is kept,
 * not the sentence, so the text follows the interface language; a retry or a success clears it.
 */
const ocrErrors = createStore<Record<string, { code: string; remove: boolean }>>({});
const setOcrError = (key: string, error: { code: string; remove: boolean } | null) =>
  ocrErrors.set((all) => {
    if (error) return { ...all, [key]: error };
    const { [key]: _gone, ...rest } = all;
    return rest;
  });

function OcrPacks({ nameOf }: { nameOf: (code: string) => string }) {
  // The settings search renders every page hidden for its index: that copy must not query
  // Windows for the packs again (the visible page already does), or opening Settings pays twice.
  const inIndex = useContext(SearchIndexContext);
  const cached = packsCache.use();
  const installed = cached ?? (inIndex ? [] : null);
  const changeBusy = ocrChange.use();
  const busy = changeBusy?.startsWith("pack:") ? changeBusy.slice(5) : null;
  const errors = ocrErrors.use();
  const [picked, setPicked] = useState("");
  const load = () => {
    const mine = ++packsLoad;
    const settle = (list: string[]) => {
      if (mine === packsLoad) packsCache.set(list);
    };
    return capture.ocrLanguages().then(settle, () => settle([]));
  };
  useEffect(() => {
    if (!inIndex) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const has = (pack: (typeof OCR_PACKS)[number]) =>
    installed?.some((tag) => pack.installed.some((prefix) => tag.toLowerCase() === prefix || tag.toLowerCase().startsWith(`${prefix}-`))) ?? false;
  const change = (tag: string, remove: boolean) => {
    if (ocrChange.get()) return;
    ocrChange.set(`pack:${remove ? "remove" : "install"}:${tag}`);
    setOcrError(`pack:${tag}`, null);
    (remove ? capture.ocrRemove(tag) : capture.ocrInstall(tag))
      .then(load)
      .catch((e: unknown) => {
        setOcrError(`pack:${tag}`, { code: typeof e === "string" ? e : "failed", remove });
        // A failed or cancelled change may still have changed something (DISM running on
        // past its timeout): the list is read again either way.
        void load();
      })
      .finally(() => ocrChange.set(null));
  };
  const have = installed === null ? [] : OCR_PACKS.filter(has);
  const missing = installed === null ? [] : OCR_PACKS.filter((pack) => !has(pack));
  const choice = OCR_PACKS.some((pack) => pack.tag === picked) ? picked : (missing[0]?.tag ?? OCR_PACKS[0].tag);
  const choiceInstalled = have.some((pack) => pack.tag === choice);
  const failed = errors[`pack:${choice}`];
  const error = failed
    ? failed.code === "busy"
      ? t("Ein Sprachpaket wird bereits installiert oder entfernt")
      : failed.code === "cancelled"
        ? t(failed.remove ? "Deinstallation abgebrochen" : "Installation abgebrochen")
        : t(failed.remove ? "Das Sprachpaket wurde nicht entfernt" : "Das Sprachpaket wurde nicht installiert")
    : null;
  return (
    <>
      {installed !== null && (
        <Row
          icon="screen_search_desktop"
          hint={t("Ein fehlendes Paket lädt Windows herunter; dafür fragt es nach Administratorrechten. Jedes Paket bleibt unter wenigen zehn MB.")}
          label={
            <span className="text-label-2" title={have.length > 0 ? have.map((pack) => nameOf(pack.name)).join(", ") : undefined}>
              {t("Installiert: {count}", { count: `${have.length}/${OCR_PACKS.length}` })}
            </span>
          }
        >
          <div className="flex flex-col items-end gap-1">
            <span className="text-caption text-label-2">{t("ca. {mb} MB", { mb: OCR_PACKS.find((pack) => pack.tag === choice)?.mb ?? 0 })}</span>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {/* The choice stays switchable while a pack installs: only the buttons wait,
                  and the busy label sits on the pack actually changing. */}
              <Select
                value={choice}
                options={OCR_PACKS.map((pack) => ({ value: pack.tag, label: nameOf(pack.name) }))}
                onChange={setPicked}
              />
              <Button disabled={changeBusy !== null || choiceInstalled} onClick={() => change(choice, false)}>
                {busy === `install:${choice}` ? t("Wird geladen …") : t("Laden")}
              </Button>
              <Button disabled={changeBusy !== null || !choiceInstalled} onClick={() => change(choice, true)}>
                {busy === `remove:${choice}` ? t("Wird geladen …") : t("Entfernen")}
              </Button>
            </div>
          </div>
        </Row>
      )}
      {error && (
        <Row icon="warning" label="">
          <span className="text-orange">{error}</span>
        </Row>
      )}
    </>
  );
}

/**
 * The enhanced OCR component (PP-OCR, capture/ppocr.rs): an optional download that reads
 * mixed-script text in one pass. The Windows/Enhanced switch above is the choice; until the
 * component is downloaded, Windows' OCR reads instead.
 */
// The last known component state per model, across mounts: ppocr_status hashes the whole
// component (tens of MB), so reopening Settings must not pay for it again before showing.
// A store, not a plain map: a query outlives the row that sent it (Settings closed and
// reopened mid-download), and the row on screen must see the answer the unmounted row's
// change brought back instead of keeping the state from before the download.
type ComponentStatus = { state: "absent" | "ready"; bytes: number };
const statusCache = createStore<Partial<Record<"v5" | "v6", ComponentStatus>>>({});
// Each model's status query generation, module-level like the cache it writes: a counter
// inside the component cannot retire a query another instance sent, so a slow answer from
// before a download (ppocr_status hashes tens of MB) could land after the download's own
// re-read and write "absent" back over "ready".
const statusLoads: Record<string, number> = {};
/**
 * Download progress per model, whole percent from Rust (ocr://download-progress),
 * across remounts like the change itself: closing Settings mid-download and opening
 * it again shows where the download stands, not a plain busy label. Cleared when the
 * download ends, however it ends; a cancel is not a failure and leaves no error.
 */
const downloadProgress = createStore<Partial<Record<"v5" | "v6", number>>>({});
let progressListening = false;
const listenProgress = () => {
  if (progressListening) return;
  progressListening = true;
  capture.onPpocrProgress(({ model, percent }) => downloadProgress.set((all) => ({ ...all, [model]: percent })));
};
const clearProgress = (target: "v5" | "v6") =>
  downloadProgress.set((all) => {
    const { [target]: _gone, ...rest } = all;
    return rest;
  });

function EnhancedOcr({ model, onModel }: { model: "v5" | "v6"; onModel: (v: "v5" | "v6") => void }) {
  const inIndex = useContext(SearchIndexContext);
  const status = statusCache.use()[model] ?? null;
  const changeBusy = ocrChange.use();
  const busy = changeBusy !== null;
  // Only the model actually changing carries the busy label; the other keeps its plain
  // button, disabled until the change ends (one component change at a time).
  const ownBusy = changeBusy?.startsWith("component:") === true && changeBusy.endsWith(`:${model}`);
  const downloading = changeBusy === `component:download:${model}`;
  const percent = downloadProgress.use()[model];
  const failed = ocrErrors.use()[`component:${model}`];
  const error = failed
    ? failed.code === "in-use"
      ? t("Die Komponente ist noch geladen; nach einem Neustart von Crest lässt sie sich entfernen")
      : failed.code === "busy"
        ? t("Eine Komponente wird bereits heruntergeladen oder entfernt")
        : failed.code === "unavailable"
          ? t("Die Komponente konnte nicht heruntergeladen werden: Der Server ist nicht erreichbar. Bitte die Verbindung prüfen und es erneut versuchen.")
          : failed.code === "checksum"
            ? t("Die Komponente konnte nicht heruntergeladen werden: Die heruntergeladenen Daten sind beschädigt. Bitte es erneut versuchen.")
            : t(failed.remove ? "Die Komponente wurde nicht entfernt" : "Die Komponente wurde nicht heruntergeladen")
    : null;
  const [languages, setLanguages] = useState(false);
  // A load's result belongs to the model it read, whichever instance sent it and whatever
  // is on show when it lands: it writes that model's entry in the shared cache, and only
  // the newest query for the model may write at all (statusLoads above).
  const load = (target: "v5" | "v6") => {
    const mine = (statusLoads[target] = (statusLoads[target] ?? 0) + 1);
    const settle = (next: ComponentStatus) => {
      if (mine === statusLoads[target]) statusCache.set((all) => ({ ...all, [target]: next }));
    };
    return capture.ppocrStatus(target).then(settle, () => settle({ state: "absent", bytes: 0 }));
  };
  useEffect(() => {
    if (!inIndex) {
      listenProgress();
      void load(model);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [model]);
  const ready = status?.state === "ready";
  const change = (remove: boolean) => {
    if (ocrChange.get()) return;
    const target = model;
    ocrChange.set(`component:${remove ? "remove" : "download"}:${target}`);
    setOcrError(`component:${target}`, null);
    if (!remove) clearProgress(target);
    (remove ? capture.ppocrRemove(target) : capture.ppocrDownload(target))
      .then(() => {
        clearProgress(target);
        return load(target);
      })
      .catch((e: unknown) => {
        clearProgress(target);
        // A cancel is the user's own stop, not a failure: no error row, the button
        // simply offers the download again, and whole files placed stay for it.
        if (e !== "cancelled") setOcrError(`component:${target}`, { code: typeof e === "string" ? e : "failed", remove });
        void load(target);
      })
      .finally(() => ocrChange.set(null));
  };
  return (
    <>
      <Row
        icon="screen_search_desktop"
        label={t("Erweiterte Texterkennung")}
        hint={
          (model === "v6"
            ? t("Optionale Komponente, ca. 38 MB Download. PP-OCRv6 small (Apache-2.0) erkennt gemischten Text auf diesem PC, ohne Sprachpakete.")
            : t("Optionale Komponente, ca. 28 MB Download. PP-OCRv5 mobile (Apache-2.0) erkennt gemischten Text auf diesem PC, ohne Sprachpakete.")) +
          (status === null ? "" : ` ${ready ? t("Heruntergeladen ({mb} MB)", { mb: Math.round(status.bytes / 1e6) }) : t("Nicht heruntergeladen; bis dahin liest Windows OCR")}.`)
        }
      >
        <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
          {/* The model choice stays switchable while a download runs: looking at the other
              model changes nothing about the change in flight, whose state and error are
              kept per model above. Only the download/remove button waits. */}
          <Select
            value={model}
            options={[
              { value: "v5", label: "PP-OCRv5 mobile" },
              { value: "v6", label: "PP-OCRv6 small" },
            ]}
            onChange={(v) => onModel(v as "v5" | "v6")}
          />
          <Button onClick={() => setLanguages(true)}>{t("Sprachen")}</Button>
          {status !== null && !ready && (
            <Button
              // While this model downloads the one button is the progress and the stop
              // together: it stays enabled and a click cancels, instead of a second
              // button appearing beside it and shifting the row.
              disabled={busy && !downloading}
              onClick={() => (downloading ? void capture.ppocrCancelDownload() : change(false))}
              ariaLabel={
                downloading
                  ? `${t("Wird geladen … {n} %", { n: percent ?? 0 })} – ${t("Abbrechen")}`
                  : undefined
              }
              title={downloading ? t("Abbrechen") : undefined}
            >
              {downloading ? (
                // Only the percent and the stop mark show, at the width of "100 % ✕" from
                // the start: an invisible copy sizes the button and the live value sits
                // over it, so the row beside it does not move as the digits grow. The
                // full wording stays the aria-label.
                <span className="tabular relative inline-block text-center">
                  <span aria-hidden className="invisible inline-flex items-center gap-1">
                    100%
                    <X size={12} weight="bold" />
                  </span>
                  <span className="absolute inset-0 inline-flex items-center justify-center gap-1">
                    {percent ?? 0}%
                    <X size={12} weight="bold" />
                  </span>
                </span>
              ) : (
                t("Laden")
              )}
            </Button>
          )}
          {ready && (
            <Button disabled={busy} onClick={() => change(true)}>
              {ownBusy ? t("Wird geladen …") : t("Entfernen")}
            </Button>
          )}
        </div>
      </Row>
      {error && (
        <Row icon="warning" label="">
          <span className="text-orange">{error}</span>
        </Row>
      )}
      {languages && <OcrLanguages onClose={() => setLanguages(false)} />}
    </>
  );
}

/** Which languages each enhanced model reads, for the button beside the model choice. */
function OcrLanguages({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-label={t("Unterstützte Sprachen der Modelle")}
        className="max-h-full w-full max-w-md overflow-y-auto rounded-[16px] bg-elevated p-5 shadow-[0_6px_18px_rgb(0_0_0/0.45)] material:shadow-level3"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="mb-3 text-body font-semibold text-label">{t("Unterstützte Sprachen der Modelle")}</h3>
        <div className="space-y-3 text-body text-label-2">
          <p>{t("PP-OCRv5 mobile erkennt Chinesisch (vereinfacht und traditionell), Englisch und Japanisch sowie lateinische Schriftzeichen.")}</p>
          <p>{t("PP-OCRv6 small erkennt dieselben Sprachen und zusätzlich 46 Sprachen in lateinischer Schrift, darunter Französisch, Deutsch, Spanisch, Portugiesisch, Niederländisch, Polnisch, Tschechisch, Schwedisch, Norwegisch, Dänisch, Finnisch, Ungarisch, Türkisch, Vietnamesisch, Indonesisch und Malaiisch — insgesamt 50 Sprachen.")}</p>
          <p>{t("Koreanisch, Russisch und Arabisch erkennt keines der beiden Modelle; dafür ist Windows-OCR mit dem passenden Sprachpaket zuständig.")}</p>
        </div>
        <div className="mt-4 flex justify-end">
          <Button primary onClick={onClose}>
            {t("Schließen")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Windows OCR against the enhanced component, for the button beside that choice. */
function OcrDifference({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={() => onClose()}>
      <div
        role="dialog"
        aria-label={t("Der Unterschied zwischen Windows-OCR und erweiterter Texterkennung")}
        className="max-h-full w-full max-w-md overflow-y-auto rounded-[16px] bg-elevated p-5 shadow-[0_6px_18px_rgb(0_0_0/0.45)] material:shadow-level3"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="mb-3 text-body font-semibold text-label">{t("Der Unterschied zwischen Windows-OCR und erweiterter Texterkennung")}</h3>
        <div className="space-y-3 text-body text-label-2">
          <p>{t("Windows-OCR ist die in Windows eingebaute Texterkennung; die Engine selbst muss nicht heruntergeladen werden, sie erkennt schnell und liest gedruckten Text zuverlässig. Ihre Einschränkung: Ein Durchgang erkennt nur eine Sprache, sodass in gemischtem Text die Teile in anderen Sprachen fehlen oder falsch gelesen werden können. Eine weitere Sprache erfordert das Herunterladen und Installieren eines System-Sprachpakets, wofür Administratorrechte nötig sind.")}</p>
          <p>{t("Die erweiterte Texterkennung ist eine optionale Komponente. Ihr mehrsprachiges Modell erkennt gemischten Text aus Chinesisch, Englisch und Japanisch in einem Durchgang, ohne Sprachpakete oder Administratorrechte, und bleibt bei Text vor unruhigem Hintergrund stabiler. Der Preis dafür ist der Download und eine etwas langsamere Erkennung als bei Windows-OCR. Zwei Modelle stehen zur Wahl: PP-OCRv5 mobile (ca. 28 MB Download, 39 MB auf der Platte) ist kleiner und schneller; PP-OCRv6 small (ca. 38 MB Download, 49 MB auf der Platte) deckt zusätzlich 46 Sprachen mit lateinischer Schrift ab, darunter Französisch, Deutsch, Spanisch und Vietnamesisch, erkennt etwas genauer und braucht dafür etwas länger. Beide lassen sich herunterladen; ein Wechsel lädt nichts erneut. Koreanisch, Russisch und Arabisch deckt keines der beiden ab; dafür bleibt Windows-OCR mit dem passenden Sprachpaket zuständig.")}</p>
          <p>{t("Wer nur Text in einer Sprache erkennt, ist mit Windows-OCR ausreichend versorgt. Wer häufig gemischte Inhalte erkennt, sollte die erweiterte Texterkennung herunterladen. Die Komponente lässt sich hier wieder entfernen; ist sie schon geladen, geht das erst nach einem Neustart von Crest. Danach liest wieder Windows-OCR.")}</p>
        </div>
        <div className="mt-4 flex justify-end">
          <Button primary onClick={() => onClose()}>
            {t("Schließen")}
          </Button>
        </div>
      </div>
    </div>
    );
}

/** A control with its name above it, for rows that hold two controls side by side. */
function Captioned({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-end gap-1">
      <span className="text-caption text-label-2">{caption}</span>
      {children}
    </div>
  );
}

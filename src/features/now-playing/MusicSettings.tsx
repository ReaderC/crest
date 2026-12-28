import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { CaretUp } from "../../ui/iconset";
import { settings } from "../../settings/store";
import { isMac, isNative } from "../../platform/native";
import { Button, Group, Row, Segmented, Select, SubSwitch, Switch } from "../../ui/controls";
import { across } from "../../notch/edge";
import { closedLyricsActive } from "../../notch/row/parts";
import { sourceName } from "./sources";
import { LYRIC_SOURCES } from "./lyricSources";
import { setMusic } from "./music";
import { OFFLINE_SOURCES, OFFLINE_TARGETS, pairsFor, targetOf } from "./offline";
import { downloadPairs, hasPair, offlineStatus, refreshOfflineStatus, removePair } from "./offlineEngine";
import { lang, locale, t } from "../../i18n";

const TERMS: Record<string, string> = {
  lrclib: "Offene Community-Datenbank, freie API ohne Schlüssel",
  kugou: "Inoffizielle API ohne Konto; Wort-Timing, Übersetzungen und Lautschrift",
  netease: "Inoffizielle API ohne Konto; Übersetzungen und Lautschrift",
};

/** Settings > Display > Music: lyrics in the closed notch, the equalizer and progress bar looks, undoing a pinned player, and the lyrics sources and extras. */
export function MusicSettings() {
  const s = settings.use();
  const music = s.music;
  const sources = music.lyricSources;
  const lyricsInClosed = closedLyricsActive(s.closed, music);
  const lyricsAny = lyricsInClosed || music.titleLyrics;
  const sideEdge = s.display.idleStyle !== "capsule" && across(s.dock.edge);
  const lineOnly = s.display.idleStyle === "line" && (s.display.linePeek === "line" || s.dock.edge !== "top");
  const notchLyricsHint = sideEdge
    ? t("Auf dem linken und rechten Bildschirmrand nicht verfügbar")
    : lineOnly
      ? t("Bei der dünnen Linie als geschlossenem Stil nicht sichtbar")
      : t("Zeigt beim Abspielen nur Cover und die aktuelle Zeile, die Notch passt sich jeder Zeile an");
  const moveUp = (i: number) => setMusic({ lyricSources: [...sources.slice(0, i - 1), sources[i], sources[i - 1], ...sources.slice(i + 1)] });
  return (
    <>
      <Group title={t("Musik")} id="settings-music">
        <Row icon="wallpaper" label={t("Cover als Hintergrund")} hint={t("Zeigt das Albumcover verschwommen hinter dem ganzen Musik-Fenster")}>
          <Switch label={t("Cover als Hintergrund")} checked={music.coverBackground} onChange={(coverBackground) => setMusic({ coverBackground })} />
        </Row>
        {!isMac && (
          <Row icon="tune" label={t("Lautstärkemixer im Leerlauf anzeigen")} hint={t("Zeigt den Lautstärkemixer im Musik-Tool auch dann, wenn gerade nichts läuft")}>
            <Switch label={t("Lautstärkemixer im Leerlauf anzeigen")} checked={music.mixerWhenIdle} onChange={(mixerWhenIdle) => setMusic({ mixerWhenIdle })} />
          </Row>
        )}
        <Row icon="lyrics" label={t("Songtext in der geschlossenen Notch")} hint={notchLyricsHint}>
          <Switch label={t("Songtext in der geschlossenen Notch")} checked={music.notchLyrics} onChange={(notchLyrics) => setMusic({ notchLyrics })} />
        </Row>
        {lyricsAny && (
          <Row icon="translate" label={t("Übersetzung in der geschlossenen Notch")} hint={t("Songs mit Übersetzung zeigen dort die übersetzte Zeile statt des Originals")}>
            <Switch label={t("Übersetzung in der geschlossenen Notch")} checked={music.closedTranslation} onChange={(closedTranslation) => setMusic({ closedTranslation })} />
          </Row>
        )}
        {lyricsInClosed && music.closedTranslation && (
          <Row icon="translate" label={t("Original unter der Übersetzung")} hint={t("Zeigt die übersetzte Zeile normal und das Original kleiner direkt darunter in der geschlossenen Notch")}>
            <Switch label={t("Original unter der Übersetzung")} checked={music.closedTranslationOriginal} onChange={(closedTranslationOriginal) => setMusic({ closedTranslationOriginal })} />
          </Row>
        )}
        {lyricsAny && (
          <Row icon="record_voice_over" label={t("Lautschrift in der geschlossenen Notch")} hint={t("Japanisch, Chinesisch und Koreanisch in lateinischen Buchstaben statt der Zeile")}>
            <Switch label={t("Lautschrift in der geschlossenen Notch")} checked={music.closedRoman} onChange={(closedRoman) => setMusic({ closedRoman })} />
          </Row>
        )}
        {lyricsInClosed && (
          <Row icon="mic" label={t("Mit der Songtext-Taste")} hint={t("Die geschlossene Notch zeigt Songtext nur, solange die Songtext-Taste in Musik an ist")}>
            <Switch label={t("Mit der Songtext-Taste")} checked={music.closedFollowsButton} onChange={(closedFollowsButton) => setMusic({ closedFollowsButton })} />
          </Row>
        )}
        {lyricsInClosed && (
          <Row icon="visibility_off" label={t("Beim Abspielen nur Cover und Songtext")} hint={t("Lässt die übrige Zeile auch vor der ersten Zeile, in langen Pausen und bei Songs ohne Text ausgeblendet")}>
            <Switch label={t("Beim Abspielen nur Cover und Songtext")} checked={music.closedMusicOnly === true} onChange={(closedMusicOnly) => setMusic({ closedMusicOnly })} />
          </Row>
        )}
        <Row icon="visibility_off" label={t("Bei Pause ausblenden")} hint={t("Ausgewählte Musik-Details werden in der geschlossenen Notch bei Pause ausgeblendet")}>
          <div className="flex flex-wrap justify-end gap-1.5">
            <SubSwitch label={t("Cover")} checked={music.hideWhenPaused.cover} onChange={(cover) => setMusic({ hideWhenPaused: { ...music.hideWhenPaused, cover } })} />
            {s.closed.parts.title && (
              <SubSwitch label={t("Titel")} checked={music.hideWhenPaused.title} onChange={(title) => setMusic({ hideWhenPaused: { ...music.hideWhenPaused, title } })} />
            )}
            {lyricsInClosed && (
              <SubSwitch label={t("Songtext")} checked={music.hideWhenPaused.lyrics} onChange={(lyrics) => setMusic({ hideWhenPaused: { ...music.hideWhenPaused, lyrics } })} />
            )}
          </div>
        </Row>
        {/* The Mac sends no audio levels, so the looks would only move on their own. */}
        {!isMac && (
          <Row icon="equalizer" label={t("Equalizer-Stil")} hint={t("Im Musik-Tool; die geschlossene Notch behält ihre vier Balken")}>
            <Segmented
              id="music-eq-style"
              label={t("Equalizer-Stil")}
              value={music.eqStyle}
              options={[
                { value: "bars", label: t("Balken") },
                { value: "spectrum", label: t("Spektrum") },
                { value: "wave", label: t("Welle") },
              ]}
              onChange={(eqStyle) => setMusic({ eqStyle })}
            />
          </Row>
        )}
        <Row icon="linear_scale" label={t("Fortschrittsbalken")} hint={t("Wellig schwingt beim Abspielen und wird bei Pause flach")}>
          <Segmented
            id="music-progress-style"
            label={t("Fortschrittsbalken")}
            value={music.progressStyle}
            options={[
              { value: "line", label: t("Linie") },
              { value: "wavy", label: t("Wellig") },
            ]}
            onChange={(progressStyle) => setMusic({ progressStyle })}
          />
        </Row>
        {music.pinned && (
          <Row icon="keep" label={t("Angehefteter Player")} hint={t("{app} bleibt in der Notch, auch wenn eine andere App spielt", { app: sourceName(music.pinned) })}>
            <Button onClick={() => setMusic({ pinned: null })}>{t("Lösen")}</Button>
          </Row>
        )}
      </Group>
      <Group title={t("Songtexte")} id="settings-lyrics">
        <Row icon="library_music" label={t("Quellen")} hint={t("Werden von oben nach unten gefragt, bis eine den Song hat. Gesendet werden nur Titel, Interpret und Länge, und nur wenn Songtexte an sind.")} />
        {sources.map((src, i) => {
          const info = LYRIC_SOURCES.find((x) => x.id === src.id)!;
          return (
            <Row icon="library_music" key={src.id} label={`${i + 1}. ${info.name}`} hint={`${info.host} · ${t(TERMS[src.id])}`}>
              <div className="flex items-center gap-1.5">
                <button
                  aria-label={t("Nach oben")}
                  title={t("Nach oben")}
                  disabled={i === 0}
                  onClick={() => moveUp(i)}
                  className="pressable flex size-6 items-center justify-center rounded-full text-label-3 hover:bg-fill-2 hover:text-label-2 disabled:opacity-30"
                >
                  <CaretUp size={12} weight="bold" />
                </button>
                <Switch label={info.name} checked={src.on} onChange={(on) => setMusic({ lyricSources: sources.map((x) => (x.id === src.id ? { ...x, on } : x)) })} />
              </div>
            </Row>
          );
        })}
        <Row icon="format_ink_highlighter" label={t("Wort für Wort")} hint={t("Hebt die gesungenen Wörter hervor, wenn die Quelle jedes Wort timt (meist Kugou)")}>
          <Switch label={t("Wort für Wort")} checked={music.lyricWords} onChange={(lyricWords) => setMusic({ lyricWords })} />
        </Row>
        <Row icon="translate" label={t("Übersetzung")} hint={t("Eine Zeile unter jeder Zeile, wenn die Quelle eine Übersetzung hat")}>
          <Switch label={t("Übersetzung")} checked={music.lyricTranslation} onChange={(lyricTranslation) => setMusic({ lyricTranslation })} />
        </Row>
        {music.lyricTranslation && (
          <Row icon="download_for_offline" label={t("Offline übersetzen")} hint={t("Übersetzt Songs auf diesem Gerät in die Sprache von Crest, mit den Modellen von Mozilla, die auch Firefox nutzt. Nichts verlässt den PC.")}>
            <Switch label={t("Offline übersetzen")} checked={music.offlineTranslation} onChange={(offlineTranslation) => setMusic({ offlineTranslation })} />
          </Row>
        )}
        {music.lyricTranslation && music.offlineTranslation && <OfflineLanguages />}
        <Row icon="record_voice_over" label={t("Lautschrift")} hint={t("Japanisch, Chinesisch und Koreanisch in lateinischen Buchstaben, offline; von der Quelle, wenn sie eine hat. Chinesisch wird Zeichen für Zeichen gelesen, manche Wörter klingen anders.")}>
          <Switch label={t("Lautschrift")} checked={music.lyricRoman} onChange={(lyricRoman) => setMusic({ lyricRoman })} />
        </Row>
        {music.lyricRoman && <KanjiDictionary />}
      </Group>
    </>
  );
}

/**
 * The languages songs can be translated from: each downloads its model to English and, once, the one from English to
 * Crest's language (src-tauri/src/translate.rs). Removing a language keeps the shared one.
 */
function OfflineLanguages() {
  const status = offlineStatus.use();
  // The notch's Translate tool downloads them too, and this window outlives its close.
  useEffect(refreshOfflineStatus, []);
  const picked = settings.use().music.offlineTarget;
  const target = targetOf(picked, lang());
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const names = new Intl.DisplayNames([lang()], { type: "language" });
  const mb = (bytes: number) => Math.round(bytes / 1024 / 1024);
  const sizeOf = (pairs: [string, string][]) => pairs.reduce((sum, [f, to]) => sum + (status.pairs.find(([p]) => p === `${f}-${to}`)?.[1] ?? 0), 0);
  const nameOf = (code: string) => {
    const name = names.of(code) ?? code;
    return name.charAt(0).toUpperCase() + name.slice(1);
  };
  return (
    <>
      <Row icon="language" label={t("Übersetzen in")} hint={t("Die Sprachen unten werden in diese übersetzt")}>
        <Select
          value={(OFFLINE_TARGETS as readonly string[]).includes(picked) ? picked : ""}
          options={[{ value: "", label: t("Sprache von Crest ({name})", { name: nameOf(targetOf("", lang())) }) }, ...OFFLINE_TARGETS.map((code) => ({ value: code, label: nameOf(code) }))]}
          onChange={(offlineTarget) => setMusic({ offlineTarget })}
        />
      </Row>
      {OFFLINE_SOURCES.filter((code) => code !== target).map((code) => {
        const pairs = pairsFor(code, target);
        const own = pairs[0];
        const ready = pairs.every((p) => hasPair(status, p)) && status.engine;
        const run = (job: Promise<void>) => {
          setBusy(code);
          setFailed(null);
          job.catch(() => setFailed(code)).finally(() => setBusy(null));
        };
        const hint = failed === code
          ? t("Download fehlgeschlagen, später noch einmal versuchen")
          : busy === code
            ? t("Wird geladen …")
            : ready
              ? t("Installiert, {mb} MB", { mb: mb(sizeOf(pairs)) })
              : t("Download von 40 bis 70 MB");
        return (
          <Row icon="language" key={code} label={nameOf(code)} hint={hint}>
            {isNative && (
              <Button disabled={busy !== null} onClick={() => run(ready ? removePair(own) : downloadPairs(pairs))}>
                {ready ? t("Entfernen") : t("Laden")}
              </Button>
            )}
          </Row>
        );
      })}
    </>
  );
}

/** Download and removal of the kanji reading dictionary (src-tauri/src/romanize.rs). */
function KanjiDictionary() {
  const [size, setSize] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"download" | "remove" | null>(null);
  useEffect(() => {
    if (isNative) void invoke<number>("lyrics_dict_status").then(setSize).catch(() => setSize(0));
  }, []);
  const run = (cmd: "lyrics_dict_download" | "lyrics_dict_remove") => {
    setBusy(true);
    setError(null);
    invoke<number | null>(cmd)
      .then((n) => setSize(n ?? 0))
      .catch(() => setError(cmd === "lyrics_dict_remove" ? "remove" : "download"))
      .finally(() => setBusy(false));
  };
  const mb = (n: number) => (n / 1024 / 1024).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const hint = error
    ? error === "remove" ? t("Löschen fehlgeschlagen") : t("Download fehlgeschlagen, später noch einmal versuchen")
    : size
      ? t("Installiert, {mb} MB im App-Datenordner. Lesungen nach Wörterbuch, nicht immer wie gesungen.", { mb: mb(size) })
      : t("Ohne Wörterbuch bekommen nur Kana Lautschrift. JMdict (EDRDG, CC BY-SA 4.0): 1,4 MB Download von GitHub, etwa 0,7 MB auf der Festplatte.");
  return (
    <Row icon="dictionary" label={t("Kanji-Wörterbuch")} hint={hint}>
      {isNative && size !== null && (
        <Button disabled={busy} onClick={() => run(size ? "lyrics_dict_remove" : "lyrics_dict_download")}>
          {size ? t("Entfernen") : t("Laden")}
        </Button>
      )}
    </Row>
  );
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { fold, foldEntry, searchSettings as search, type SearchEntry } from "./search.ts";

/** The entries are folded once, as SettingsView does when it reads the rows. */
const searchSettings = (entries: SearchEntry[], query: string) => search(entries.map(foldEntry), query);

const entry = (label: string, hint = "", group = "", en: Partial<SearchEntry["en"]> = {}): SearchEntry => ({
  label,
  hint,
  group,
  en: { label: "", hint: "", group: "", ...en },
});

test("fold drops case and accents, keeps other scripts", () => {
  assert.equal(fold("Schließen-Verzögerung"), "schliessen-verzogerung");
  assert.equal(fold("Thème"), "theme");
  assert.equal(fold("सेटिंग"), "सेटिंग".normalize("NFD"));
});

test("empty query finds nothing", () => {
  assert.deepEqual(searchSettings([entry("Sprache")], "  "), []);
});

test("every word must appear in label, hint or group", () => {
  const rows = [entry("Lautstärke", "Wie laut der Alarm klingt", "Alarm"), entry("Dauer", "Wie lange der Alarm klingelt")];
  assert.deepEqual(searchSettings(rows, "alarm laut").map((r) => r.label), ["Lautstärke"]);
  assert.deepEqual(searchSettings(rows, "ALARM").length, 2);
  assert.deepEqual(searchSettings(rows, "alarm mute"), []);
});

test("accent and case insensitive both ways", () => {
  const rows = [entry("Schließen-Verzögerung")];
  assert.equal(searchSettings(rows, "verzogerung").length, 1);
  assert.equal(searchSettings(rows, "SCHLIESSEN").length, 1);
});

test("English text matches when the interface is in another language", () => {
  const rows = [entry("Themen", "", "", { label: "Themes" }), entry("Sprache", "", "", { label: "Language" })];
  assert.deepEqual(searchSettings(rows, "theme").map((r) => r.label), ["Themen"]);
});

test("label matches rank above hint and group matches, ties keep order", () => {
  const rows = [
    entry("Dauer", "Wie lange der Alarm klingelt"),
    entry("Statusmeldungen", "", "Alarm"),
    entry("Alarm-Ton"),
    entry("Alarm aus", "Alarm"),
  ];
  assert.deepEqual(searchSettings(rows, "alarm").map((r) => r.label), ["Alarm-Ton", "Alarm aus", "Dauer", "Statusmeldungen"]);
});

test("more query words in the label rank higher", () => {
  const rows = [entry("Fokus", "Darstellung der Notch"), entry("Fokus-Darstellung")];
  assert.deepEqual(searchSettings(rows, "fokus darstellung").map((r) => r.label), ["Fokus-Darstellung", "Fokus"]);
});

test("folded once, the same hits in the same order as folding on every search", () => {
  // The matching before the texts were folded once: every entry folded again for each query.
  const before = (entries: SearchEntry[], query: string) => {
    const words = fold(query).split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return entries
      .map((e) => {
        const label = fold(`${e.label} ${e.en.label}`);
        const all = `${label} ${fold(`${e.hint} ${e.group} ${e.en.hint} ${e.en.group}`)}`;
        return { e, ok: words.every((w) => all.includes(w)), score: words.filter((w) => label.includes(w)).length };
      })
      .filter((x) => x.ok)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.e);
  };
  const rows = [
    entry("Helligkeit", "Der Regler stellt jeden Bildschirm ein", "Darstellung", { label: "Brightness", hint: "The slider sets every screen", group: "Display" }),
    entry("Luminosità", "Dimensione della notch", "Aspetto", { label: "Brightness", hint: "Size of the notch", group: "Appearance" }),
    entry("WLAN", "Wi-Fi in der Leiste", "Taskleiste", { label: "Wi-Fi", hint: "Wi-Fi in the bar", group: "Taskbar" }),
    entry("Dunkel", "", "Themen", { label: "Dark", group: "Themes" }),
    entry("Sprache", "Schließen-Verzögerung", "Allgemein", { label: "Language", hint: "Close delay", group: "General" }),
    entry("Größe der Notch", "Breite und Höhe", "Darstellung", { label: "Notch size", hint: "Width and height", group: "Display" }),
    entry("Fenster", "Dimensionen", "Fenster", { label: "Window", group: "Window" }),
    entry("सेटिंग", "भाषा"),
  ];
  for (const q of ["dimens", "wifi", "wi fi", "dark", "helligkeit", "luminosita", "LUMINOSITÀ", "grosse", "notch size", "e", "a", "s", "fenster window", "भाषा", "", "  ", "x"])
    assert.deepEqual(searchSettings(rows, q).map((r) => r.label), before(rows, q).map((r) => r.label), q);
});

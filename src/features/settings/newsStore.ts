import { useMemo } from "react";
import { firstRun, settings } from "../../settings/store";
import { createStore } from "../../lib/store";
import { isNative, noWinApis } from "../../platform/native";
import { NEWS, seenAfter, shownNews, unseenNews } from "./news";
import type { PageId } from "./SettingsView";

/** What was seen of NEWS (news.ts); null until a page of it was left. */
const seen = createStore<string[] | null>(null, { persist: "settings-news" });

/** A fresh install has nothing new. The main window's: it alone reads the settings before the first ones are saved. */
export function startSettingsNews() {
  if (firstRun && seen.get() === null) seen.set(seenAfter(NEWS, null));
}

/** The connection to Antigravity is Windows' alone (UsageSettings.tsx). */
const antigravity = (usage: { gemini: boolean }) => isNative && !noWinApis && usage.gemini;

/** What is still new, by page. */
export function useSettingsNews() {
  const saved = seen.use();
  const live = settings.use((s) => s.notices.enabled);
  const gemini = settings.use((s) => antigravity(s.usage));
  return useMemo(() => unseenNews(shownNews(live, gemini), saved), [saved, live, gemini]);
}

export function leaveNews(page: PageId) {
  if (!NEWS[page]) return;
  const { notices, usage } = settings.get();
  seen.set((s) => seenAfter(NEWS, s, { [page]: shownNews(notices.enabled, antigravity(usage))[page] }));
}

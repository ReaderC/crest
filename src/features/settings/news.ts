import type { PageId } from "./SettingsView";

/** Page → what is new on it, by the text of the row, of a small switch in one or of the group's title. */
type News = Readonly<Partial<Record<PageId, readonly string[]>>>;

/**
 * What the last releases added to the settings: a red dot marks the page in the navigation and the row on it. An entry added here is
 * new by itself, so a release adds its own and drops the old ones. One of a page's entries always shows, or the page's dot would lead to
 * nothing: a page where a switch can hide them all is in `shownNews` too.
 */
export const NEWS: News = {
  display: ["Abstand zum Bildschirmrand", "Augen in der Notch", "Sprechende"],
  tools: ["Akku-Restzeit", "Exportieren", "Importieren", "Ton"],
  timer: ["Ton"],
  notices: ["Apps"],
  accounts: ["AI-Nutzung"],
  taskbar: ["Maustasten steuern die Musik"],
  "taskbar-widgets": ["Zeitfortschritt"],
};

/** NEWS with nothing on the pages where it is switched off: the notices' apps show with live notices on, Antigravity with its usage on. */
export const shownNews = (live: boolean, antigravity: boolean): News => ({ ...NEWS, notices: live ? NEWS.notices : [], accounts: antigravity ? NEWS.accounts : [] });

const entry = (page: string, label: string) => `${page}/${label}`;
const entries = (news: News) => Object.entries(news).flatMap(([page, labels = []]) => labels.map((label) => entry(page, label)));

/** The part of `news` that is not in `seen` (null: nothing was seen yet). */
export const unseenNews = (news: News, seen: readonly string[] | null): News =>
  Object.fromEntries(
    Object.entries(news)
      .map(([page, labels = []]) => [page, labels.filter((label) => !seen?.includes(entry(page, label)))] as const)
      .filter(([, labels]) => labels.length > 0),
  );

/** `seen` once the page that showed `left` has been left; every page without one. What `news` no longer lists goes. */
export const seenAfter = (news: News, seen: readonly string[] | null, left = news): string[] => {
  const now = entries(left);
  return entries(news).filter((id) => seen?.includes(id) || now.includes(id));
};

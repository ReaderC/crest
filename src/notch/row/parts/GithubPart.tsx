import { useEffect, useState } from "react";
import { shade, todayCount } from "../../../features/github/contributions";
import { github } from "../../../features/github/store";
import { localDate } from "../../../platform/services";
import { measureTabular } from "../measure";
import { t } from "../../../i18n";
import { compactCount } from "../../../features/github/overview";
import { Star } from "../../../ui/iconset";

/** Today's count and shade once the calendar has loaded (the GitHub store polls while the part is on screen). */
export function useGithubToday(): { count: number; level: number } | null {
  const data = github.use((g) => g.data);
  const [today, setToday] = useState(() => localDate(new Date()));
  // The poll is hourly and the row stays up: moves on at local midnight, not an hour later.
  useEffect(() => {
    const next = new Date();
    next.setHours(24, 0, 1, 0);
    const id = window.setTimeout(() => setToday(localDate(new Date())), next.getTime() - Date.now());
    return () => window.clearTimeout(id);
  }, [today]);
  if (!data) return null;
  return { count: todayCount(data.days, today), level: data.days.find((d) => d.date === today)?.level ?? 0 };
}

const SQUARE = 10, GAP = 5;

/** Room for the square and the count. */
export const githubWidth = (count: number) => SQUARE + GAP + measureTabular("8".repeat(String(count).length));

/** Today's GitHub contributions: a square in today's shade and the count. */
export function GithubPart({ count, level }: { count: number; level: number }) {
  return (
    <span className="flex items-center whitespace-nowrap text-footnote font-medium text-label" style={{ gap: GAP }} title={t("GitHub-Beiträge heute")}>
      <span className="shrink-0 rounded-[2.5px]" style={{ width: SQUARE, height: SQUARE, background: count || level ? shade(Math.max(1, level)) : shade(0) }} />
      <span className="tabular">{count}</span>
    </span>
  );
}

const GLYPH = 12, INNER = 3, BETWEEN = 8;

/** An open pull request as GitHub draws it: the branch on the left, the merge arrow coming over from the right. */
const PullGlyph = () => (
  <svg width={GLYPH} height={GLYPH} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={1.25} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="3" cy="2.5" r="1.5" />
    <circle cx="3" cy="9.5" r="1.5" />
    <path d="M3 4V8" />
    <circle cx="9" cy="9.5" r="1.5" />
    <path d="M9 8V5.5A2 2 0 0 0 7 3.5H5.5M6.75 2.25L5.5 3.5L6.75 4.75" />
  </svg>
);

/** An open issue as GitHub draws it: a ring with a dot. */
const IssueGlyph = () => (
  <svg width={GLYPH} height={GLYPH} viewBox="0 0 12 12" aria-hidden>
    <circle cx="6" cy="6" r="4.9" fill="none" stroke="currentColor" strokeWidth={1.25} />
    <circle cx="6" cy="6" r="1.4" fill="currentColor" />
  </svg>
);

const OVERVIEW_PARTS = (o: { stars: number; prs: number; issues: number }) => [compactCount(o.stars), compactCount(o.prs), compactCount(o.issues)];

/** Room for the three glyphs and their counts. */
export const githubOverviewWidth = (o: { stars: number; prs: number; issues: number }) =>
  OVERVIEW_PARTS(o).reduce((w, text, i) => w + (i ? BETWEEN : 0) + GLYPH + INNER + measureTabular(text), 0);

/** The GitHub widget's Overview: the stars, open pull requests and open issues of the repo picked or all the user's own. */
export function GithubOverviewPart(o: { stars: number; prs: number; issues: number }) {
  const [stars, prs, issues] = OVERVIEW_PARTS(o);
  const glyphs = [<Star key="s" size={GLYPH} weight="fill" />, <PullGlyph key="p" />, <IssueGlyph key="i" />];
  return (
    <span
      className="flex items-center whitespace-nowrap text-footnote font-medium text-label"
      style={{ gap: BETWEEN }}
      title={t("{stars} Sterne, {prs} offene Pull Requests, {issues} offene Issues", { stars: o.stars, prs: o.prs, issues: o.issues })}
    >
      {[stars, prs, issues].map((text, i) => (
        <span key={i} className="flex items-center" style={{ gap: INNER }}>
          <span className="flex shrink-0">{glyphs[i]}</span>
          <span className="tabular">{text}</span>
        </span>
      ))}
    </span>
  );
}

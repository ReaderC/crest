import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { ArrowClockwise, CalendarBlank, CaretLeft, CaretRight, Clock, MapPin, PencilSimple, Plus, SlidersHorizontal, TextAlignLeft, Trash, VideoCamera, WarningCircle } from "../../ui/iconset";
import { content, spin } from "../../design/motion";
import { formatAgo, formatTime } from "../../lib/format";
import { isNotchWindow } from "../../lib/windowKind";
import { HeaderActions, HeaderButton } from "../../notch/header";
import { navigate } from "../../notch/nav";
import type { CalendarEvent } from "../../platform/services";
import { settings } from "../../settings/store";
import { Button, Empty, Skeleton, Switch } from "../../ui/controls";
import { locale, t } from "../../i18n";
import { activeTheme } from "../themes/store";
import {
  LOCAL_CALENDAR_COLOR,
  LOCAL_CALENDAR_ID,
  addDays,
  agenda,
  buildEventTimes,
  cycleEventColor,
  dayLabel,
  defaultTimeSlot,
  eventsOn,
  fetchedSpan,
  firstWeekday,
  formatDateInput,
  meetingLink,
  mergeCalendarEvents,
  monthGrid,
  monthRead,
  monthStart,
  parseLocalDate,
  shiftEndTime,
  spanDaysBetween,
  startOfDay,
  timeStringOf,
} from "./model";
import {
  addLocalEvent,
  calendar,
  eventDraft,
  joinMeeting,
  localEvents,
  refreshCalendar,
  removeLocalEvent,
  updateLocalEvent,
  useCalendarViewer,
  useLocalCalendarEvents,
  type EventDraft,
} from "./store";

const DAYS = 7;

/** Error codes from Rust (src-tauri/src/calendar.rs) and local calendar writes. */
export const calendarError: Record<string, string> = {
  "calendar-limit": "Zu viele lokale Termine",
  "event-deleted": "Dieser Termin wurde bereits gelöscht",
  "save-failed": "Speichern fehlgeschlagen",
  "no-key": "Link oder Passwort fehlt",
  "bad-url": "Adresse ungültig",
  auth: "Anmeldung abgelehnt",
  "not-found": "Kalender nicht gefunden",
  // reqwest reports a refused certificate as a failed connection too, so the text names both.
  offline: "Server nicht erreichbar oder Zertifikat ungültig",
  "too-large": "Kalender zu groß",
  parse: "Kalender nicht lesbar",
  "no-calendars": "Keine Kalender im Konto",
  failed: "Abruf fehlgeschlagen",
};

/** "09:30 - 10:00", or the start alone for an event without length; all-day events say so. */
export function eventTime(e: CalendarEvent): string {
  if (e.allDay) return t("Ganztägig");
  return e.end > e.start ? `${formatTime(e.start)} - ${formatTime(e.end)}` : formatTime(e.start);
}

/*
 *   TODAY · SUN 1 NOV
 *   ▍ 09:30 - 09:45   Standup
 *   ▍ 12:30 - 13:30   Lunch with Sam · Café Central
 *   TOMORROW · MON 2 NOV
 *   ▍ All day         Mum's birthday
 */
export function CalendarView() {
  useCalendarViewer();
  const sources = settings.use().calendar.sources;
  const { data, error, loading } = calendar.use();
  const local = useLocalCalendarEvents();
  const draft = eventDraft.use();
  // The day the list starts from, picked in the month; null is today (so it moves on at midnight). A date, so another time zone keeps it.
  const [picked, setPicked] = useState<string | null>(null);
  // The first day of the month in the grid, whose arrows go on from the picked day's.
  const [month, setMonth] = useState<number | null>(null);
  // Past events fade, the footer age and "today" follow the clock while the view stays open.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const from = (picked ? parseLocalDate(picked) : null) ?? startOfDay(now);
  const pick = (d: number) => setPicked(d === startOfDay(now) ? null : formatDateInput(d));
  const openCreate = () => {
    // Do nothing while a form is already open so typed input is never discarded.
    if (draft) return;
    const slot = defaultTimeSlot(now);
    eventDraft.set({
      mode: "create",
      day: formatDateInput(from),
      title: "",
      location: "",
      note: "",
      color: "",
      startTime: slot.start,
      endTime: slot.end,
      allDay: false,
    });
  };
  const openEdit = (e: CalendarEvent) => {
    const day = startOfDay(e.start);
    pick(day);
    const slot = defaultTimeSlot(now);
    const stored = localEvents.get().find((x) => x.id === e.id);
    const days = stored?.allDay ? stored.days : e.allDay ? Math.max(1, spanDaysBetween(e.start, e.end)) : undefined;
    eventDraft.set({
      mode: "edit",
      eventId: e.id,
      original: { start: e.start, end: e.end, allDay: e.allDay, days },
      day: formatDateInput(day),
      title: e.title,
      location: e.location,
      note: e.description,
      color: e.color ?? "",
      startTime: e.allDay ? slot.start : timeStringOf(e.start),
      endTime: e.allDay ? slot.end : timeStringOf(e.end),
      allDay: e.allDay,
    });
  };
  const merged = mergeCalendarEvents(data?.events ?? [], local);
  const colors = new Map<string, string>([[LOCAL_CALENDAR_ID, LOCAL_CALENDAR_COLOR], ...(data?.calendars.map((c): [string, string] => [c.id, c.color]) ?? [])]);
  const names = new Map<string, string>([[LOCAL_CALENDAR_ID, t("Lokal (Crest)")], ...(data?.calendars.map((c): [string, string] => [c.id, c.name]) ?? [])]);

  const actions = (
    <HeaderActions>
      <HeaderButton label={t("Neuer Termin")} disabled={!!draft} onClick={openCreate}>
        <Plus size={14} weight="bold" />
      </HeaderButton>
      <HeaderButton label={t("Aktualisieren")} disabled={!sources.length} onClick={() => void refreshCalendar(true)}>
        <motion.span className="flex" animate={{ rotate: loading ? 360 : 0 }} transition={loading ? spin : { duration: 0 }}>
          <ArrowClockwise size={14} weight="bold" />
        </motion.span>
      </HeaderButton>
      <HeaderButton label={t("Kalender-Einstellungen")} onClick={() => navigate("settings", "calendar")}>
        <SlidersHorizontal size={14} weight="bold" />
      </HeaderButton>
    </HeaderActions>
  );

  if (draft) {
    const draftDay = parseLocalDate(draft.day) ?? from;
    const pickDraftDay = (d: number) => {
      pick(d);
      eventDraft.set((cur) => (cur ? { ...cur, day: formatDateInput(d) } : cur));
    };
    return (
      <div className="flex h-full gap-4 px-4 pt-1 pb-2 @max-[500px]:gap-3 @max-[500px]:px-3">
        {actions}
        <Month events={merged} colors={colors} now={now} picked={draftDay} onPick={pickDraftDay} />
        <EventForm
          draft={draft}
          day={draftDay}
          onPickDay={pickDraftDay}
          hasRemoteOrBar={!isNotchWindow || sources.length > 0}
          onDone={() => {
            // The view may have opened again since the day was picked: the list goes to the event's.
            pick(draftDay);
            eventDraft.set(null);
          }}
        />
      </div>
    );
  }

  // The month shows without a calendar too: the clock on Crest's bar opens here, and people look there for the date. The row adds no
  // margins to those Empty has, or its two buttons would not fit at Compact size.
  if (!sources.length && !local.length) {
    return (
      <div className="flex h-full ps-5 pt-1 pb-2">
        {actions}
        <Month events={[]} colors={colors} now={now} picked={from} onPick={pick} />
        <div className="min-w-0 flex-1 overflow-y-auto [scrollbar-width:none]">
          <Empty
            icon={CalendarBlank}
            title={t("Kein Kalender verbunden")}
            text={t("Erstelle lokale Termine oder füge einen ICS-Link (Google, Outlook, iCloud) oder ein CalDAV-Konto hinzu.")}
            action={
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button primary onClick={openCreate}>{t("Neuer Termin")}</Button>
                <Button onClick={() => navigate("settings", "calendar")}>{t("Kalender hinzufügen")}</Button>
              </div>
            }
          />
        </div>
      </div>
    );
  }
  if (sources.length > 0 && !data && !local.length) {
    return (
      <>
        {actions}
        {error ? (
          <Empty icon={WarningCircle} title={t(calendarError[error] ?? "Abruf fehlgeschlagen")} action={<Button onClick={() => void refreshCalendar(true)}>{t("Erneut versuchen")}</Button>} />
        ) : (
          <div className="flex h-full flex-col gap-3 px-5 pt-2">
            <Skeleton className="h-4 w-1/3" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        )}
      </>
    );
  }

  // The picked day always shows; later days only when something is on.
  const days = agenda(merged, from, DAYS).filter((d, i) => i === 0 || d.events.length);
  const failing = data?.sources.filter((s) => s.error) ?? [];
  // An empty day is called free only where every connected calendar was asked; one that failed is named at the bottom.
  const span = fetchedSpan(sources, data);
  const known = (day: number) => !sources.length || (!!span && day >= span[0] && day < span[1]);
  const label = (day: number) => {
    const date = new Date(day).toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" });
    const word = dayLabel(day, now, { today: t("Heute"), tomorrow: t("Morgen") }, () => "");
    return word ? `${word} · ${date}` : date;
  };
  const failText = failing
    .map((f) => {
      const name = settings.get().calendar.sources.find((s) => s.id === f.id)?.name || t("Kalender");
      return `${name}: ${t(calendarError[f.error!] ?? "Abruf fehlgeschlagen")}`;
    })
    .join(" · ");
  const dateOf = (day: number) => new Date(day).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });
  // What the line at the bottom says before the data's age; in its tooltip too, since the line can be cut.
  const note =
    failText ||
    (span && !(known(from) && known(addDays(from, DAYS - 1)) && (month === null || monthRead(span, month)))
      ? t("Crest liest verbundene Kalender nur vom {from} bis {to}", { from: dateOf(span[0]), to: dateOf(addDays(span[1], -1)) })
      : "");

  return (
    <motion.div
      className="flex h-full flex-col px-5 pt-1 pb-2"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: content.enter }}
    >
      {actions}
      <div className="flex min-h-0 flex-1 gap-5">
        <Month events={merged} colors={colors} now={now} picked={from} onPick={pick} onMonth={setMonth} />
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 [scrollbar-width:none]" style={{ maskImage: "linear-gradient(180deg, #000 calc(100% - 20px), transparent)" }}>
          {days.map((d) => (
            <section key={d.day} className="pb-2">
              <h3 className="py-1 text-caption font-medium tracking-wide text-label-3 uppercase">{label(d.day)}</h3>
              {d.events.length === 0 && known(d.day) && <div className="py-1 text-footnote text-label-4">{t("Keine Termine")}</div>}
              {d.events.map((e, i) => {
                const past = e.end <= now && !(e.end === e.start && e.start > now);
                const link = past ? null : meetingLink(e);
                const isLocal = e.calendar === LOCAL_CALENDAR_ID;
                return (
                  // Two events of a feed without UIDs can share an id.
                  <div key={`${d.day}:${e.id}:${i}`} className="group flex items-center gap-2.5 py-[3px]" title={names.get(e.calendar)}>
                    <span className={`h-4 w-[3px] shrink-0 rounded-full ${past ? "opacity-45" : ""}`} style={{ background: e.color || colors.get(e.calendar) || "var(--color-link)" }} />
                    <span className="tabular min-w-[104px] shrink-0 whitespace-nowrap text-footnote text-label-3">{eventTime(e)}</span>
                    <span dir="auto" className={`min-w-0 flex-1 truncate text-footnote ${past ? "text-label-2" : "text-label"}`}>
                      {e.title || t("(Ohne Titel)")}
                      {e.location && <span className="text-label-3"> · {e.location}</span>}
                    </span>
                    {link && (
                      <button aria-label={t("Beitreten")} className="pressable pressable-fill flex size-6 shrink-0 items-center justify-center rounded-full bg-fill-2 text-label" title={`${t("Beitreten")} · ${new URL(link).hostname}`} onClick={() => joinMeeting(e.id, link, e.start)}>
                        <VideoCamera size={13} weight="fill" />
                      </button>
                    )}
                    {isLocal && (
                      <button
                        aria-label={t("Bearbeiten")}
                        title={t("Bearbeiten")}
                        onClick={() => openEdit(e)}
                        className="pressable flex size-5 shrink-0 items-center justify-center rounded-full text-label-3 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 hover:bg-fill-2 hover:text-label"
                      >
                        <PencilSimple size={11} weight="bold" />
                      </button>
                    )}
                  </div>
                );
              })}
            </section>
          ))}
        </div>
      </div>
      <div className="truncate pt-1 text-caption text-label-4" title={note || undefined}>
        {note || (!sources.length ? t("Lokal (Crest)") : data && span ? formatAgo(now - data.fetchedAt) : t(error ? (calendarError[error] ?? "Abruf fehlgeschlagen") : "Wird geladen …"))}
      </div>
    </motion.div>
  );
}

function EventForm(p: {
  draft: EventDraft;
  day: number;
  onPickDay: (d: number) => void;
  hasRemoteOrBar: boolean;
  onDone: () => void;
}) {
  const { draft } = p;
  const isEdit = draft.mode === "edit" && !!draft.eventId;
  const dark = activeTheme.use().dark;
  const calendarToolOn = settings.use((s) => s.tools.some((tool) => tool.id === "calendar" && tool.enabled));
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const patch = (next: Partial<EventDraft>) => eventDraft.set((cur) => (cur ? { ...cur, ...next } : cur));

  useEffect(() => {
    if (!confirmDelete) return;
    const id = window.setTimeout(() => setConfirmDelete(false), 4000);
    return () => window.clearTimeout(id);
  }, [confirmDelete]);

  // Escape closes the form first and stops there before reaching window's notch-close listener.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.stopPropagation();
      // The one that cancels an IME conversion (keyCode 229 in Safari) leaves the form open; read in the code, not tried on a Mac.
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      p.onDone();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [p.onDone]);

  const times = buildEventTimes(draft.day, draft.startTime, draft.endTime, draft.allDay, draft.original);
  const valid = draft.title.trim().length > 0 && times !== null;
  const dateChip = new Date(p.day).toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" });
  const eventColor = draft.color || LOCAL_CALENDAR_COLOR;

  const onStartChange = (next: string) => {
    patch({ startTime: next, endTime: shiftEndTime(draft.startTime, draft.endTime, next) });
  };

  const submit = () => {
    if (!valid || !times || saving) return;
    setSaving(true);
    setErr(null);
    try {
      const common = {
        title: draft.title.trim(),
        location: draft.location.trim(),
        description: draft.note.trim(),
        color: draft.color,
      };
      const payload = draft.allDay
        ? { ...common, allDay: true as const, date: times.date, days: times.days }
        : { ...common, allDay: false as const, start: times.start, end: times.end };
      if (isEdit && draft.eventId) {
        updateLocalEvent(draft.eventId, payload);
      } else {
        addLocalEvent(payload);
      }
      p.onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  // Enter that confirms an IME conversion (keyCode 229 in Safari) is not a save; read in the code, not tried on a Mac.
  const onEnter = (e: React.KeyboardEvent) => e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229 && submit();

  const onRemove = () => {
    if (!isEdit || !draft.eventId || saving) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setSaving(true);
    setConfirmDelete(false);
    setErr(null);
    try {
      removeLocalEvent(draft.eventId);
      p.onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-1.5 pt-0.5">
      <div className="flex shrink-0 items-center justify-between gap-2">
        <h3 className="truncate text-caption font-medium tracking-wide text-label-3 uppercase">{isEdit ? t("Termin bearbeiten") : t("Neuer Termin")}</h3>
        <div className="flex shrink-0 items-center gap-0.5 rounded-full border border-separator bg-fill-1 px-1 py-0.5">
          <button
            type="button"
            aria-label={t("Zurück")}
            onClick={() => p.onPickDay(addDays(p.day, -1))}
            className="pressable flex size-5 items-center justify-center rounded-full text-label-3 hover:bg-fill-2 hover:text-label"
          >
            <CaretLeft size={10} weight="bold" className="rtl:-scale-x-100" />
          </button>
          <span className="flex items-center gap-1 px-1 text-caption font-medium text-label-2 whitespace-nowrap">
            <CalendarBlank size={11} weight="bold" className="text-label-3" />
            {dateChip}
          </span>
          <button
            type="button"
            aria-label={t("Weiter")}
            onClick={() => p.onPickDay(addDays(p.day, 1))}
            className="pressable flex size-5 items-center justify-center rounded-full text-label-3 hover:bg-fill-2 hover:text-label"
          >
            <CaretRight size={10} weight="bold" className="rtl:-scale-x-100" />
          </button>
        </div>
      </div>

      {/* Scrollable form fields; the notes and the action buttons stay fixed below so they remain in view at Compact size. The fade is
          shorter than the agenda's, so it clears the fields where they fit. */}
      <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto scroll-pb-2.5 pb-2.5 [scrollbar-width:none]" style={{ maskImage: "linear-gradient(180deg, #000 calc(100% - 10px), transparent)" }}>
        <div className="shrink-0 overflow-hidden rounded-[10px] border border-separator bg-fill-1">
          <div className="flex items-center gap-1.5 px-2.5 py-1.5">
            <button
              type="button"
              aria-label={t("Farbe")}
              title={t("Farbe")}
              onClick={() => patch({ color: cycleEventColor(draft.color || LOCAL_CALENDAR_COLOR) })}
              className="pressable -ms-1 flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-fill-2"
            >
              <span className="size-2.5 rounded-full ring-1 ring-white/20" style={{ background: eventColor }} />
            </button>
            <input
              autoFocus
              type="text"
              value={draft.title}
              onChange={(e) => patch({ title: e.target.value })}
              onKeyDown={onEnter}
              placeholder={t("Titel")}
              maxLength={500}
              className="min-w-0 flex-1 bg-transparent text-body font-medium text-label outline-none placeholder:text-label-4"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-t border-separator px-2.5 py-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              <Clock size={13} weight="bold" className="shrink-0 text-label-3" />
              {draft.allDay ? (
                <span className="text-footnote text-label-2">{t("Ganztägig")}</span>
              ) : (
                <>
                  <input
                    type="time"
                    value={draft.startTime}
                    onChange={(e) => e.target.value && onStartChange(e.target.value)}
                    aria-label={t("Startzeit")}
                    style={{ colorScheme: dark ? "dark" : "light" }}
                    className="tabular h-6 rounded-[6px] bg-fill-2 px-1.5 text-caption font-medium text-label outline-none [&::-webkit-calendar-picker-indicator]:hidden"
                  />
                  <span className="text-caption text-label-3">-</span>
                  <input
                    type="time"
                    value={draft.endTime}
                    onChange={(e) => e.target.value && patch({ endTime: e.target.value })}
                    aria-label={t("Endzeit")}
                    style={{ colorScheme: dark ? "dark" : "light" }}
                    className="tabular h-6 rounded-[6px] bg-fill-2 px-1.5 text-caption font-medium text-label outline-none [&::-webkit-calendar-picker-indicator]:hidden"
                  />
                </>
              )}
            </div>
            <label className="flex shrink-0 items-center gap-1.5 text-caption text-label-2">
              <span>{t("Ganztägig")}</span>
              <Switch label={t("Ganztägig")} checked={draft.allDay} onChange={(allDay) => patch({ allDay })} />
            </label>
          </div>

          <div className="flex items-center gap-2 border-t border-separator px-2.5 py-1.5">
            <MapPin size={13} weight="bold" className="shrink-0 text-label-3" />
            <input
              type="text"
              value={draft.location}
              onChange={(e) => patch({ location: e.target.value })}
              onKeyDown={onEnter}
              placeholder={t("Ort (optional)")}
              maxLength={500}
              className="min-w-0 flex-1 bg-transparent text-footnote text-label outline-none placeholder:text-label-4"
            />
          </div>

          <div className="flex items-start gap-2 border-t border-separator px-2.5 py-1.5">
            <TextAlignLeft size={13} weight="bold" className="mt-0.5 shrink-0 text-label-3" />
            <textarea
              rows={2}
              value={draft.note}
              onChange={(e) => patch({ note: e.target.value })}
              placeholder={t("Notiz (optional)")}
              maxLength={4000}
              className="min-w-0 flex-1 resize-none bg-transparent text-footnote text-label outline-none placeholder:text-label-4 [scrollbar-width:none]"
            />
          </div>
        </div>
      </div>

      {err ? (
        <p className="shrink-0 px-0.5 text-caption text-orange">
          {t(calendarError[err] ?? "Speichern fehlgeschlagen")}
        </p>
      ) : !isEdit && p.hasRemoteOrBar ? (
        <p className="shrink-0 px-0.5 text-caption text-label-3">{t("Neue Termine bleiben lokal in Crest")}</p>
      ) : isEdit ? (
        <div className="flex shrink-0 items-center gap-1.5 px-0.5 text-caption text-label-3">
          <span className="size-1.5 shrink-0 rounded-full" style={{ background: LOCAL_CALENDAR_COLOR }} />
          <span className="truncate">{t("Lokal (Crest)")}</span>
        </div>
      ) : null}

      {!err && !calendarToolOn && (
        <p className="shrink-0 px-0.5 text-caption text-label-3">{t("Erinnerungen laufen nur, wenn das Kalender-Tool aktiv ist.")}</p>
      )}

      <div className="flex shrink-0 items-center justify-between gap-2 pt-0.5">
        <div>
          {isEdit && (
            <button
              type="button"
              disabled={saving}
              // The second press of a double-click confirms nothing.
              onClick={(e) => e.detail < 2 && onRemove()}
              aria-label={confirmDelete ? undefined : t("Entfernen")}
              title={t("Entfernen")}
              className={`pressable flex items-center gap-1 rounded-full px-2 py-1 text-caption font-medium text-red disabled:opacity-40 ${
                confirmDelete ? "bg-red/15" : "hover:bg-fill-1"
              }`}
            >
              <Trash size={12} weight="bold" />
              {confirmDelete && t("Bestätigen")}
            </button>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {/* At Compact the question takes Cancel's room; it goes by itself after four seconds, and Save stays where it was. */}
          {!confirmDelete && <Button onClick={p.onDone} disabled={saving}>{t("Abbrechen")}</Button>}
          <Button primary disabled={!valid || saving} onClick={submit}>
            {saving ? t("Speichern …") : isEdit ? t("Speichern") : t("Erstellen")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/*
 *   ‹  November 2026  ›
 *   M  T  W  T  F  S  S
 *   26 27 28 29 30 31  1
 *    2  3  4 ...           a dot per calendar with events that day
 */
function Month(p: {
  events: CalendarEvent[];
  colors: Map<string, string>;
  now: number;
  picked: number;
  onPick: (day: number) => void;
  /** Told the first day of the month shown, as the grid opens and at each change. */
  onMonth?: (first: number) => void;
}) {
  const today = startOfDay(p.now);
  const [first, setFirst] = useState(() => monthStart(p.picked));

  // Follow the picked day when it moves into another month (e.g. via the form's day arrows),
  // without pulling the grid back while the user browses months with the arrows below.
  useEffect(() => setFirst(monthStart(p.picked)), [p.picked]);
  useEffect(() => p.onMonth?.(first), [first]);

  const title = new Date(first).toLocaleDateString(locale(), { month: "long", year: "numeric" });
  const cells = monthGrid(p.events, first, firstWeekday(locale()));
  const step = (by: number) => setFirst((f) => monthStart(f, by));
  const arrow = "pressable rounded-full p-1 text-label-3 hover:text-label-2";
  return (
    <div className="flex w-[212px] shrink-0 flex-col">
      <div className="flex items-center justify-between pb-1">
        <button className={arrow} aria-label={t("Zurück")} onClick={() => step(-1)}>
          <CaretLeft size={12} weight="bold" className="rtl:-scale-x-100" />
        </button>
        <button
          className="pressable text-footnote font-semibold text-label"
          title={t("Heute")}
          onClick={() => {
            setFirst(monthStart(today));
            p.onPick(today);
          }}
        >
          {title.charAt(0).toLocaleUpperCase(locale()) + title.slice(1)}
        </button>
        <button className={arrow} aria-label={t("Weiter")} onClick={() => step(1)}>
          <CaretRight size={12} weight="bold" className="rtl:-scale-x-100" />
        </button>
      </div>
      <div className="grid grid-cols-7 text-center text-caption text-label-4">
        {cells.slice(0, 7).map((c) => (
          <span key={c.day} className="pb-0.5">
            {new Date(c.day).toLocaleDateString(locale(), { weekday: "narrow" })}
          </span>
        ))}
      </div>
      {/* The rows give way when the panel is low, or the last one would run into the line below. */}
      <div className="grid min-h-0 grid-cols-7 grid-rows-[repeat(6,minmax(0,26px))]">
        {cells.map((c) => {
          const isToday = c.day === today;
          const isPicked = c.day === p.picked;
          const dotColors = [...new Set(eventsOn(p.events, c.day).map((e) => e.color || p.colors.get(e.calendar) || "var(--color-link)"))];
          return (
            <button
              key={c.day}
              onClick={() => p.onPick(c.day)}
              aria-label={new Date(c.day).toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" })}
              aria-pressed={isPicked}
              className={`pressable flex flex-col items-center justify-center rounded-[8px] ${isPicked ? "bg-secondary-container" : "hover:bg-fill-1"}`}
            >
              <span
                className={`tabular flex size-[17px] items-center justify-center rounded-full text-caption leading-none ${
                  isToday ? "bg-primary font-semibold text-on-primary" : c.inMonth ? "text-label" : "text-label-4"
                }`}
              >
                {new Date(c.day).getDate()}
              </span>
              <span className="flex h-[5px] items-center gap-[2px]">
                {dotColors.slice(0, 3).map((bg) => (
                  <span key={bg} className="size-[4px] rounded-full" style={{ background: bg, opacity: c.inMonth ? 1 : 0.4 }} />
                ))}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

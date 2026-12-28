// Pure display helpers for the Discord part in the closed notch and taskbar widget.

import type { DiscordCall, DiscordMember } from "../../platform/services.ts";

type Slot = { member: DiscordMember; until: number | null } | null;
export type ExtraHold = { id: string; until: number | null };

export interface SpeakerView {
  slots: Slot[];
  extra: number;
  extras: ExtraHold[];
  next: number | null;
}

/** Server icon (or one speaker face), 4 px gap, and a 16 px box for the state. Used when Speakers is off and on side edges. */
export const DISCORD_WIDTH = 20 + 4 + 16;
/** Room for two speaker faces (44 px), an 8 px breathing gap, and the 16 px equalizer box. */
export const DISCORD_SPEAKERS_WIDTH = 20 + 4 + 20 + 8 + 16;

/** Horizontal width with room always reserved for two faces, adding only the held "+N" badge (measured on eights) when present. */
export function discordPartWidth(
  showSpeakers: boolean,
  view: Pick<SpeakerView, "slots" | "extra"> | null,
  measureBadge: (text: string) => number,
): number {
  if (!showSpeakers) return DISCORD_WIDTH;
  const hasFaces = Boolean(view?.slots.some(Boolean));
  const badge = hasFaces && view && view.extra > 0 ? 4 + measureBadge(`+${"8".repeat(String(view.extra).length)}`) + 8 : 0;
  return DISCORD_SPEAKERS_WIDTH + badge;
}

/** A pause belongs to one member. Only fill empty places, even when a new SPEAKING_START changes the order. */
export function speakerView(
  previous: Slot[],
  members: DiscordMember[],
  now: number,
  hold: number,
  side: boolean,
  previousExtras: ExtraHold[] = [],
): SpeakerView {
  const slots: Slot[] = Array(side ? 1 : 2).fill(null);
  let next: number | null = null;
  for (let i = 0; i < slots.length; i++) {
    const old = previous[i];
    if (!old) continue;
    const member = members.find((m) => m.id === old.member.id);
    if (!member || member.muted) continue;
    const until = member.speaking ? null : old.until ?? now + hold;
    if (until !== null) {
      if (until <= now) continue;
      next = Math.min(next ?? until, until);
    }
    slots[i] = { member, until };
  }

  const waiting = members.filter((m) => m.speaking && !m.muted && !slots.some((slot) => slot?.member.id === m.id));
  if (slots.includes(null)) {
    waiting.sort((a, b) => (b.speakingAt ?? 0) - (a.speakingAt ?? 0));
    for (let i = 0; i < slots.length && waiting.length; i++) {
      if (!slots[i]) slots[i] = { member: waiting.shift()!, until: null };
    }
  }

  const extras: ExtraHold[] = [];
  if (!side && slots.every(Boolean)) {
    for (const m of waiting) {
      extras.push({ id: m.id, until: null });
    }
    for (const old of previousExtras) {
      if (slots.some((slot) => slot?.member.id === old.id)) continue;
      if (extras.some((e) => e.id === old.id)) continue;
      const member = members.find((m) => m.id === old.id);
      if (!member || member.muted) continue;
      const until = old.until ?? now + hold;
      if (until <= now) continue;
      next = Math.min(next ?? until, until);
      extras.push({ id: old.id, until });
    }
  }
  return { slots, extra: extras.length, extras, next };
}

/**
 * Equalizer state and tint for the closed Discord indicator:
 * - Voice activity (default): green bars, animated while anyone speaks.
 * - Push-to-talk: gray bars while your mic is closed, turning green while you speak.
 */
export function discordEqualizer(
  call: Pick<DiscordCall, "speaking" | "pushToTalk" | "members">,
  paused: boolean,
  showSpeakers: boolean,
): { playing: boolean; tint: "bg-green" | "bg-label-3" } {
  const anyone = call.speaking || call.members.some((m) => m.speaking);
  return {
    playing: !paused && anyone,
    tint: showSpeakers && call.pushToTalk && !call.speaking ? "bg-label-3" : "bg-green",
  };
}

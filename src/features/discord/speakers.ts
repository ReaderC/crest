// Pure display helpers for the Discord part in the closed notch and taskbar widget.

import type { DiscordCall, DiscordMember } from "../../platform/services.ts";

type Slot = { member: DiscordMember; until: number | null } | null;

export interface SpeakerView {
  slots: Slot[];
  extra: number;
  next: number | null;
}

/** A pause belongs to one member. Only fill empty places, even when a new SPEAKING_START changes the order. */
export function speakerView(previous: Slot[], members: DiscordMember[], now: number, hold: number, side: boolean): SpeakerView {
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
  return { slots, extra: side ? 0 : waiting.length, next };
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

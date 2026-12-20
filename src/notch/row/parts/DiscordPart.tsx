import { useLayoutEffect, useRef, useState } from "react";
import { MicrophoneSlash, SpeakerSimpleSlash } from "../../../ui/iconset";
import type { DiscordCall } from "../../../platform/services";
import { Equalizer, RELEASE_CAPTURE_MS } from "../../../features/now-playing/Equalizer";
import { GuildIcon } from "../../../features/discord/DiscordView";
import { discordEqualizer, speakerView, type SpeakerView } from "../../../features/discord/speakers";
import { CAPTION_FONT, measureText } from "../measure";

/** Server icon, gap, and a 16 px box for the state. Also the side edge's width with Speakers on. */
export const DISCORD_WIDTH = 20 + 4 + 16;

/** Reserve both faces and a two-digit badge for the whole call, including the gaps and badge padding. */
export function discordWidth(showSpeakers: boolean): number {
  return showSpeakers ? DISCORD_WIDTH + 24 + 4 + measureText("+99", CAPTION_FONT) + 8 : DISCORD_WIDTH;
}

function SpeakerFaces({ call, side }: { call: DiscordCall; side: boolean }) {
  const { members } = call;
  const slots = useRef<SpeakerView["slots"]>([]);
  const [view, setView] = useState<SpeakerView>({ slots: [], extra: 0, next: null });
  useLayoutEffect(() => {
    let timer: number | undefined;
    function update() {
      const now = Date.now();
      const current = speakerView(slots.current, members, now, RELEASE_CAPTURE_MS, side);
      slots.current = current.slots;
      setView(current);
      if (current.next !== null) timer = window.setTimeout(update, current.next - now);
    }
    update();
    return () => window.clearTimeout(timer);
  }, [members, side]);

  if (!view.slots.some(Boolean)) return <GuildIcon call={call} size={20} />;
  return (
    <span className="flex min-w-0 items-center gap-1">
      {view.slots.map((slot, i) => (
        <span key={i} className="flex h-5 w-5 shrink-0 items-center justify-center">
          {slot && <img src={slot.member.avatar} alt="" draggable={false} className="h-[18px] w-[18px] rounded-full object-cover ring-[1.5px] ring-green" />}
        </span>
      ))}
      {view.extra > 0 && (
        <span className="truncate rounded-full bg-green/20 px-1 text-caption font-medium leading-4 text-green" title={`+${view.extra}`}>
          +{view.extra}
        </span>
      )}
    </span>
  );
}

export function DiscordPart({ call, paused, showSpeakers = false, side = false }: { call: DiscordCall; paused: boolean; showSpeakers?: boolean; side?: boolean }) {
  const eq = discordEqualizer(call, paused, showSpeakers);
  return (
    <span className={showSpeakers && !side ? "flex w-full shrink-0 items-center justify-between gap-1" : "flex shrink-0 items-center gap-1"}>
      {showSpeakers ? <SpeakerFaces key={call.channelId} call={call} side={side} /> : <GuildIcon call={call} size={20} />}
      <span className="flex w-4 shrink-0 items-center justify-center">
        {call.deaf ? (
          <SpeakerSimpleSlash size={15} weight="fill" className="text-red" />
        ) : call.mute ? (
          <MicrophoneSlash size={15} weight="fill" className="text-red" />
        ) : (
          <Equalizer playing={eq.playing} tint={eq.tint} levels={false} />
        )}
      </span>
    </span>
  );
}

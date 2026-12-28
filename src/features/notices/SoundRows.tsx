import { settings } from "../../settings/store";
import { Button, Row, Select } from "../../ui/controls";
import { t } from "../../i18n";
import { noticeSounds } from "../../lib/sound";
import { noWinApis } from "../../platform/native";
import { MusicNote } from "../../ui/iconset";
import type { NoticeSoundSetting } from "./rules";
import { pickSoundFile, playNoticeSound, setAppSound, soundFileError } from "./store";

/** Off, Crest's sounds and, with `file`, the user's own; the picker for that one is Windows' (notice_sound.rs). */
const choices = (file: boolean): { value: NoticeSoundSetting; label: string }[] => [
  { value: "off", label: t("Aus") },
  ...noticeSounds.map((s) => ({ value: s.value, label: t(s.label) })),
  ...(file && !noWinApis ? [{ value: "file" as const, label: t("Eigene Datei") }] : []),
];
/** The own file, in a backup from Windows, plays as Ding where its picker does not exist. */
const here = (saved: NoticeSoundSetting) => (noWinApis && saved === "file" ? "ding" : saved);

/**
 * The sound of notices, breaks or water reminders: off, one of Crest's, or the user's own file, which is one for all three. `appFile`:
 * an app plays that file, so its row stays while this sound is another one.
 */
export function SoundRows({ hint, sound: saved, set, appFile = false }: { hint: string; sound: NoticeSoundSetting; set: (sound: NoticeSoundSetting) => void; appFile?: boolean }) {
  const sound = here(saved);
  const file = settings.use().notices.soundFile;
  const fileError = soundFileError.use();
  return (
    <>
      <Row icon="music_note" label={t("Ton")} hint={hint}>
        <div className="flex items-center gap-2">
          {sound !== "off" && <Button onClick={() => playNoticeSound(sound)}>{t("Probehören")}</Button>}
          <Select<NoticeSoundSetting>
            width="w-36"
            value={sound}
            // The first time, "own file" opens the picker; cancelled, the sound stays as it was.
            onChange={(next) => {
              soundFileError.set(null);
              if (next === "file" && !file) void pickSoundFile(set);
              else set(next);
            }}
            options={choices(true)}
          />
        </div>
      </Row>
      {/* Also after a refused first pick, which leaves the sound as it was, so the reason shows. */}
      {(sound === "file" || appFile || fileError !== null) && (
        <Row icon="audio_file"
          label={t("Tondatei")}
          hint={
            fileError === "format" ? t("Diese Datei kann Crest nicht abspielen: MP3, WAV, OGG, M4A oder FLAC")
            : fileError === "size" ? t("Die Datei ist größer als 5 MB")
            : fileError ? t("Die Datei konnte nicht kopiert werden")
            : file || t("Keine Datei gewählt")
          }
        >
          {/* Where only an app plays it, another file leaves this sound as it is. */}
          <Button onClick={() => void pickSoundFile(appFile && sound !== "file" ? () => {} : set)}>{t("Datei wählen …")}</Button>
        </Row>
      )}
    </>
  );
}

/**
 * An app's own sound, behind a note beside its rule: dim while the app has the one for every app, and the one picked plays once. The
 * own file is offered once there is one: its picker and why it refused a file are SoundRows'.
 */
export function AppSound({ id, name }: { id: string; name: string }) {
  const n = settings.use().notices;
  const own = n.sounds[id], value = own ? here(own) : "all";
  const options = [{ value: "all" as const, label: t("Wie die anderen Apps") }, ...choices(n.soundFile !== "" || own === "file")];
  return (
    <Select<NoticeSoundSetting | "all">
      width="shrink-0"
      value={value}
      options={options}
      onChange={(next) => {
        setAppSound(id, next === "all" ? null : next);
        playNoticeSound(next === "all" ? n.sound : next);
      }}
      trigger={{
        label: `${name}, ${t("Ton")}: ${options.find((o) => o.value === value)?.label}`,
        menuWidth: 200,
        className: `pressable pressable-fill flex size-7 items-center justify-center rounded-full transition-colors duration-150 ${own ? "bg-fill-2 text-label" : "text-label-3 hover:text-label-2"}`,
        content: <MusicNote size={14} weight="bold" />,
      }}
    />
  );
}

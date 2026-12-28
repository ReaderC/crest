import { useContext, useEffect, useRef, useState } from "react";
import { Reorder } from "motion/react";
import { Check, DotsSixVertical, PencilSimple } from "../../ui/iconset";
import { springs } from "../../design/motion";
import { antigravityConnection, type AntigravityStatus, type SecretName, type UsageId } from "../../platform/services";
import { isNative } from "../../platform/native";
import { settings, updateSettings } from "../../settings/store";
import { BrandLogo, brandName } from "../../ui/brands";
import { Button, Group, Row, Switch, TextField } from "../../ui/controls";
import { t } from "../../i18n";
import { SearchedContext } from "../settings/searchIndex";
import { SecretRow } from "../settings/SettingsView";
import { NAME_MAX } from "./cards";
import { ForecastSettings } from "./ForecastSettings";
import { refreshUsage } from "./store";

const WINGET_AGY = "winget install --id Google.AntigravityCLI -e";

const hints: Record<UsageId, string> = {
  claude: "Über Claude Code oder den Sitzungsschlüssel von claude.ai",
  codex: "Über die Anmeldung der Codex CLI",
  gemini: "Über die Antigravity-App oder die agy-CLI",
  cursor: "Über die Anmeldung der Cursor-App",
  openrouter: "Guthaben und Ausgaben, mit API-Schlüssel",
  deepseek: "Kontostand, mit API-Schlüssel",
  zai: "Limits des Coding-Plans, mit API-Schlüssel",
};

export function AntigravityConnection() {
  const enabled = settings.use().usage.gemini;
  const searched = useContext(SearchedContext);
  const [status, setStatus] = useState<AntigravityStatus | "busy">("busy");
  const [copied, setCopied] = useState(false);
  const acting = useRef(false);
  const checking = useRef(0);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => { if (copyTimer.current) clearTimeout(copyTimer.current); }, []);

  // Starts the `agy` CLI, so the settings search's hidden copy asks only once something is typed.
  useEffect(() => {
    if (!isNative || !enabled || !searched) return;
    let active = true;
    checking.current += 1;
    void antigravityConnection("status")
      .then(
        (s) => { if (active) setStatus(s); },
        () => { if (active) setStatus("failed"); },
      )
      .finally(() => { checking.current -= 1; });
    return () => { active = false; };
  }, [enabled, searched]);

  // After installing via winget in a terminal, returning to Settings finds `agy` without a restart.
  useEffect(() => {
    if (!isNative || !enabled || !searched || status !== "missing") return;
    let active = true;
    const onFocus = () => {
      if (acting.current || checking.current > 0) return;
      checking.current += 1;
      void antigravityConnection("status")
        .then((s) => { if (active) setStatus(s); }, () => {})
        .finally(() => { checking.current -= 1; });
    };
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [enabled, searched, status]);

  if (!isNative || !enabled) return null;

  const missing = status === "missing";
  const refreshOnly = status === "connected" || status === "legacy";

  const copyCommand = () => {
    void navigator.clipboard.writeText(WINGET_AGY).then(() => {
      setCopied(true);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 1500);
    }, () => {});
  };

  const act = async () => {
    if (acting.current || status === "busy") return;
    acting.current = true;
    setStatus("busy");
    try {
      const next = await antigravityConnection(refreshOnly ? "refresh" : "connect");
      setStatus(next);
      if (next === "connected" || refreshOnly) void refreshUsage();
    } catch {
      setStatus("failed");
    } finally {
      acting.current = false;
    }
  };

  const hint = missing ? <code className="select-text font-mono">{WINGET_AGY}</code>
    : status === "failed" ? t("Verbindung fehlgeschlagen")
    : status === "connected" ? t("Verbunden")
    : status === "ready" ? t("Nicht angemeldet")
    : status === "legacy" ? t("Über die Antigravity-App oder die agy-CLI")
    : "";

  return (
    <Group title={brandName.gemini} id="settings-antigravity">
      <Row icon="cloud" label={t("AI-Nutzung")} hint={<span role="status">{hint}</span>}>
        {missing ? (
          <Button onClick={copyCommand}>{copied ? t("Kopiert") : t("Kopieren")}</Button>
        ) : (
          <Button disabled={status === "busy"} onClick={() => void act()}>
            {status === "busy" ? t("Wird geladen …") : refreshOnly ? t("Aktualisieren") : t("Verbinden")}
          </Button>
        )}
      </Row>
    </Group>
  );
}

/**
 * Key sources and their Credential Manager entry; OpenRouter shares the AI chat's key. Claude's is optional: the
 * claude.ai session key, for people with only the desktop app (usage.rs `fetch_claude_web`).
 */
const keys: Partial<Record<UsageId, SecretName>> = { claude: "usage.claude-web", openrouter: "ai.openrouter", deepseek: "usage.deepseek", zai: "usage.zai" };

const keyHints: Partial<Record<UsageId, string>> = {
  claude: "Ohne Claude Code, oder solange dessen Anmeldung zu viele Anfragen meldet: der Cookie sessionKey von claude.ai. Er gibt Zugriff auf dein Konto und bleibt auf diesem Gerät",
  openrouter: "Derselbe Schlüssel wie im AI-Chat",
};

/** The AI usage cards: drag (or Alt+arrows) to reorder, switch to add or remove, pencil to rename. Keys for the API-key sources below. */
export function UsageSettings() {
  const s = settings.use();
  const { order, names } = s.aiUsage;
  const [dragging, setDragging] = useState<UsageId | null>(null);
  const [renaming, setRenaming] = useState<UsageId | null>(null);
  const [draft, setDraft] = useState("");
  // While dragging, the order lives here and is saved once on drop, not on every step.
  const [moving, setMovingState] = useState<UsageId[] | null>(null);
  const movingRef = useRef<UsageId[] | null>(null);
  const setMoving = (next: UsageId[] | null) => setMovingState((movingRef.current = next));
  const shown = moving ?? order;
  const keyed = order.filter((id) => keys[id] && s.usage[id]);

  const saveOrder = (next: UsageId[]) => updateSettings((cur) => ({ aiUsage: { ...cur.aiUsage, order: next } }));
  /** One place up (-1) or down (1). */
  const move = (id: UsageId, by: number) => {
    const i = order.indexOf(id), j = i + by;
    if (i < 0 || j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    saveOrder(next);
  };

  const commit = () => {
    if (!renaming) return;
    const name = draft.trim().slice(0, NAME_MAX);
    updateSettings((cur) => {
      const next = { ...cur.aiUsage.names };
      if (name && name !== brandName[renaming]) next[renaming] = name;
      else delete next[renaming];
      return { aiUsage: { ...cur.aiUsage, names: next } };
    });
    setRenaming(null);
  };

  return (
    <>
      <Group title={t("AI-Nutzung")} id="settings-usage">
        <Reorder.Group as="div" axis="y" values={shown} onReorder={(next: UsageId[]) => setMoving(next)} className="divide-y divide-separator">
          {shown.map((id) => {
            const on = s.usage[id];
            return (
              <Reorder.Item
                key={id}
                value={id}
                as="div"
                transition={springs.snappy}
                onDragStart={() => setDragging(id)}
                onDragEnd={() => {
                  setDragging(null);
                  if (movingRef.current) saveOrder(movingRef.current);
                  setMoving(null);
                }}
                whileDrag={{ scale: 1.02 }}
                // Alt+Up / Alt+Down on the row, or on any control in it, moves the card one place.
                tabIndex={0}
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                onKeyDown={(e) => {
                  if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
                  e.preventDefault();
                  move(id, e.key === "ArrowUp" ? -1 : 1);
                }}
                className={`group relative flex min-h-11 cursor-grab items-center gap-2.5 px-3 py-1.5 outline-none focus-visible:bg-fill-2 active:cursor-grabbing ${
                  dragging === id ? "z-10 rounded-[10px] bg-elevated shadow-[0_6px_18px_rgb(0_0_0/0.45)] material:shadow-level4 m3-dragged" : ""
                }`}
              >
                <span title={t("Ziehen oder Alt+Pfeil hoch/runter zum Verschieben")} className="-ms-1 shrink-0">
                  <DotsSixVertical size={13} weight="bold" className="text-label-4 transition-colors group-hover:text-label-3" />
                </span>
                <BrandLogo id={id} size={14} className={`shrink-0 ${on ? "text-label-2" : "text-label-4"}`} />
                <div className="min-w-0 flex-1 select-none">
                  {renaming === id ? (
                    <div
                      onPointerDown={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        // Inside the field: Escape keeps the old name, Alt+arrows do not move the card.
                        e.stopPropagation();
                        if (e.key === "Escape") setRenaming(null);
                      }}
                    >
                      <TextField autoFocus value={draft} onChange={setDraft} onSubmit={commit} placeholder={brandName[id]} width="w-40" />
                    </div>
                  ) : (
                    <div className={`truncate text-body ${on ? "text-label" : "text-label-3"}`}>{names[id] || brandName[id]}</div>
                  )}
                  <div className="truncate text-caption text-label-3">{[names[id] && brandName[id], t(hints[id])].filter(Boolean).join(" · ")}</div>
                </div>
                <div className="flex items-center gap-2" onPointerDown={(e) => e.stopPropagation()}>
                  <button
                    aria-label={renaming === id ? t("Sichern") : t("Umbenennen")}
                    title={renaming === id ? t("Sichern") : t("Umbenennen")}
                    onClick={() => {
                      if (renaming === id) return commit();
                      setDraft(names[id] ?? "");
                      setRenaming(id);
                    }}
                    className={`pressable flex size-6 items-center justify-center rounded-full text-label-3 hover:text-label-2 ${renaming === id ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
                  >
                    {renaming === id ? <Check size={12} weight="bold" /> : <PencilSimple size={12} weight="bold" />}
                  </button>
                  <Switch label={names[id] || brandName[id]} checked={on} onChange={(v) => updateSettings((cur) => ({ usage: { ...cur.usage, [id]: v } }))} />
                </div>
              </Reorder.Item>
            );
          })}
        </Reorder.Group>
        <Row icon="cloud"
          label={
            <span className="flex items-center gap-2 text-label-3">
              <BrandLogo id="grok" size={14} /> {brandName.grok}
            </span>
          }
          hint={t("xAI bietet keinen Abruf der Abo-Limits")}
        >
          <span className="text-caption text-label-4">{t("Nicht verfügbar")}</span>
        </Row>
      </Group>
      {keyed.length > 0 && (
        <Group title={t("Schlüssel für die AI-Nutzung")}>
          {keyed.map((id) => (
            // Saving a key asks the source again at once, so an old "no key" or "key rejected" does not linger.
            <SecretRow key={id} name={keys[id]!} icon="key" label={names[id] || brandName[id]} hint={keyHints[id] && t(keyHints[id])} onSaved={() => void refreshUsage()} />
          ))}
        </Group>
      )}
      <ForecastSettings />
    </>
  );
}

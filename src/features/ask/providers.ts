import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isNative } from "../../platform/native";
import type { AskEffort, AskProvider, AskProviderConfig } from "../../settings/store";
import { demo, showcase, showcaseAnswer } from "../../dev/showcase-data";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/** `label`s are ids for t(), like `modelHint`. */
export const providerInfo: Record<AskProvider, { label: string; modelHint: string }> = {
  openrouter: { label: "OpenRouter", modelHint: "z. B. anthropic/claude-opus-5-5" },
  openai: { label: "ChatGPT", modelHint: "Modell-ID von OpenAI" },
  anthropic: { label: "Claude", modelHint: "claude-opus-5-5" },
  gemini: { label: "Gemini", modelHint: "Modell-ID von Google AI Studio" },
  custom: { label: "Eigene", modelHint: "z. B. grok-4.7" },
};

export const effortLevels: { value: AskEffort; label: string }[] = [
  { value: "off", label: "Aus" },
  { value: "low", label: "Niedrig" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "Hoch" },
  { value: "xhigh", label: "Sehr hoch" },
];

/**
 * Streams a reply. In the app via Rust (`ai_chat`, src-tauri/src/ai.rs), so the key
 * stays there. In the browser a local demo, so the UI can be designed without
 * the app.
 * Error code "no-key" = no key stored for this provider.
 */
export async function streamChat(
  provider: AskProvider,
  config: AskProviderConfig,
  messages: ChatMessage[],
  onDelta: (text: string) => void,
  signal: AbortSignal,
  /** A system prompt in place of Ask's own (ai.rs `ChatConfig.system`): the bar's search sends one. */
  system?: string,
): Promise<void> {
  if (!isNative) return demoStream(messages, onDelta, signal);

  const id = crypto.randomUUID();
  const off = await listen<{ id: string; text: string }>("ai://delta", (e) => {
    if (e.payload.id === id && !signal.aborted) onDelta(e.payload.text);
  });
  const onAbort = () => void invoke("ai_cancel", { id });
  signal.addEventListener("abort", onAbort);
  // Stop pressed while the listener was being set up: the text is not sent at all.
  if (signal.aborted) {
    signal.removeEventListener("abort", onAbort);
    off();
    return;
  }
  try {
    await invoke("ai_chat", { id, config: { provider, ...config, system }, messages });
  } catch (e) {
    throw new Error(String(e));
  } finally {
    signal.removeEventListener("abort", onAbort);
    off();
  }
}

async function demoStream(messages: ChatMessage[], onDelta: (text: string) => void, signal: AbortSignal) {
  const last = messages.at(-1)?.content ?? "";
  const reply = demo ? (await import("../../dev/demo-data")).demoAnswer(last) : showcase ? showcaseAnswer : `Browser-Vorschau: In der App antwortet hier das eingestellte Modell auf „${last.slice(0, 120)}“.`;
  if (showcase || demo) await new Promise((r) => setTimeout(r, 380));
  for (const chunk of reply.match(/\S+\s*/g) ?? []) {
    if (signal.aborted) return;
    await new Promise((r) => setTimeout(r, showcase || demo ? 34 : 25 + Math.random() * 35));
    onDelta(chunk);
  }
}

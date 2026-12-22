import { PAGE_MAX_ROWS, type QuickPage } from "./panelModel.ts";

/*
 * What the quick panel keeps from one open to the next, and the rules that let it draw that in its first frame: the bar's quick panel
 * mounts afresh on each open, and its reads answer from 20 ms to a second or two later.
 */

/** The rows each quick page asked for the last time it showed (sizeQuickPage). */
export const lastRows: Partial<Record<QuickPage, number>> = {};

/**
 * The rows a quick page opens at: Wi-Fi at its one size, whatever it finds; the others at what they found the last time (one row the
 * first time), so the panel heads once for the size the page then asks.
 */
export const openRows = (page: QuickPage): number => (page === "wifi" ? PAGE_MAX_ROWS : (lastRows[page] ?? 1));

type Radios = { wifi: boolean | null; bluetooth: boolean | null };

/**
 * The radios a quick page goes by: the ones this open has read (`fresh`). Until then the last open's if Bluetooth was on, so its page
 * lists in its first frame; if not, null, not known yet: with an adapter plugged in or switched on since, the page must neither close nor
 * say Bluetooth is off.
 */
export const pageRadios = (quick: Radios | null, fresh: boolean): Radios | null => (fresh || quick?.bluetooth ? quick : null);

/** Whether two answers of a read are alike, field by field (plain data, as IPC gives it): a poll that finds nothing new renders nothing. */
export function sameAnswer(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => sameAnswer((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * A read that more than one caller starts (useQuick's poll, a switch's reload), its answers applied in the order they were asked for: one
 * older than the last applied is dropped, one overtaken only by a request still out is not, so a switch's reload is in before the switch
 * drops its target (runSwitch). `drop` leaves out the answers still to come: the view is gone.
 */
export function inOrder<T>(read: () => Promise<T>, apply: (answer: T) => void): { load: () => Promise<void>; drop: () => void } {
  let asked = 0;
  let applied = 0;
  return {
    async load() {
      const id = ++asked;
      const answer = await read();
      if (id <= applied) return;
      applied = id;
      apply(answer);
    },
    drop() {
      applied = asked;
    },
  };
}

/** The state a switch's command under way asks for, by the switch's kind ("wifi", "bluetooth", "airplane"…). */
export type SwitchTarget = { kind: string; on: boolean };

/** A switch's state as drawn: the one its command under way asks for, else the one read. */
export const drawn = (target: SwitchTarget | null, kind: string, on: boolean): boolean => (target?.kind === kind ? target.on : on);

/**
 * Runs a switch's command (useSwitchJob): `set` marks it under way with the state it asks for, drawn at the click. After it (a failure
 * goes to `fail`) `reload` reads the real state, and only then does the target go: a switch Windows refused flips back with its note,
 * one that worked never flashes back before the read lands.
 */
export function runSwitch(
  job: Promise<void>,
  target: SwitchTarget | null,
  reload: () => Promise<void>,
  fail: (e: unknown) => void,
  set: (busy: boolean, target: SwitchTarget | null) => void,
): Promise<void> {
  set(true, target);
  return job.catch(fail).then(reload).catch(fail).finally(() => set(false, null));
}

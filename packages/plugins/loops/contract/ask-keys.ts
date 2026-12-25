/**
 * THE RAISE KEYS OF LOOPS' OWNER ITEMS (one grammar, read by the daemon that raises them and by the renderer that draws them).
 *
 *  - `loops.watch:<task>:<digest>[:<n>]`: a watch waits for the owner's approval. `<digest>` is the 64-hex binding digest the card must
 *    send to `/approve` (anything new, such as another command, lead or folder, is a new key and so a new item). `:<n>` (2 and up)
 *    is the n-th time the SAME digest is asked about, after an item for it was closed because it stopped being true (the folder
 *    went to another place and came back): a closed item is never reopened, so the question gets a new key.
 *  - `loops.held:<task>:g<generation>:<round>`: the rounds of a task stopped and the task is held for the owner. The hold itself
 *    keeps its own key, `loops.trip:<task>:g<generation>:<round>` ({@link tripKeyOfHeld}), which is what the Board's hold route
 *    compares with.
 *
 * A key is DATA to the renderer: it picks the card from it and then reads the live state from the daemon, never from the item's words.
 */
import { TASK_ID_BODY } from '@ferretry/plugin-board/contract';

const WATCH_KEY = new RegExp(`^loops\\.watch:(${TASK_ID_BODY}):([0-9a-f]{64})(?::([2-9]|[1-9][0-9]+))?$`, 'u');
const HELD_KEY = new RegExp(`^loops\\.held:(${TASK_ID_BODY}):g([1-9][0-9]*):(0|[1-9][0-9]*)$`, 'u');

export const WATCH_ASK_PREFIX = 'loops.watch:';
export const HELD_ASK_PREFIX = 'loops.held:';
/** The key the stopped-loop item had before the owner's buttons moved onto it; closed (superseded) and never raised again. */
export const OLD_TRIP_ASK_PREFIX = 'loops.trip:';
export const MONEY_ASK_PREFIX = 'loops.money:';
/** `loops.leadgone:<task>:g<generation>`: the rounds ended because the ferret that led the task no longer exists; asks nothing. */
export const LEAD_GONE_ASK_PREFIX = 'loops.leadgone:';
export const leadGoneAskKey = (task: string, generation: number): string =>
  `${LEAD_GONE_ASK_PREFIX}${task}:g${String(generation)}`;
/** The task and generation a lead-gone key was made from; undefined for any other key. */
export const parseLeadGoneKey = (key: string): { task: string; generation: number } | undefined => {
  const m = /^loops\.leadgone:(.+):g(\d+)$/u.exec(key);
  return m === null ? undefined : { task: m[1] as string, generation: Number(m[2]) };
};

export const watchAskKey = (task: string, digest: string, time = 1): string =>
  `${WATCH_ASK_PREFIX}${task}:${digest}${time > 1 ? `:${String(time)}` : ''}`;
export const heldAskKey = (task: string, generation: number, round: number): string =>
  `${HELD_ASK_PREFIX}${task}:g${String(generation)}:${String(round)}`;
/** The Board hold's own key of a stopped loop (what the `hold` route is told). */
export const tripKeyOfHeld = (held: {
  readonly task: string;
  readonly generation: number;
  readonly round: number;
}): string => `${OLD_TRIP_ASK_PREFIX}${held.task}:g${String(held.generation)}:${String(held.round)}`;

export type LoopsAskCard =
  | { readonly kind: 'money'; readonly key: string }
  | { readonly kind: 'watch'; readonly task: string; readonly digest: string; readonly time: number }
  | {
      readonly kind: 'held';
      readonly task: string;
      readonly generation: number;
      readonly round: number;
      /** The Board hold's key (`loops.trip:…`) this item stands for. */
      readonly hold: string;
    };

/** Which card a raise key stands for, or `undefined` for any other key (an old `loops.trip:` item keeps its plain buttons). */
export const loopsAskCardOf = (raiseKey: string | undefined): LoopsAskCard | undefined => {
  if (raiseKey === undefined) return undefined;
  if (raiseKey.startsWith(MONEY_ASK_PREFIX)) {
    const key = raiseKey.slice(MONEY_ASK_PREFIX.length);
    return /^[A-Za-z0-9_.:-]{1,1024}$/u.test(key) ? { kind: 'money', key } : undefined;
  }
  const watch = WATCH_KEY.exec(raiseKey);
  if (watch !== null)
    return { kind: 'watch', task: watch[1] as string, digest: watch[2] as string, time: Number(watch[3] ?? 1) };
  const held = HELD_KEY.exec(raiseKey);
  if (held === null) return undefined;
  const parts = { task: held[1] as string, generation: Number(held[2]), round: Number(held[3]) };
  return { kind: 'held', ...parts, hold: tripKeyOfHeld(parts) };
};

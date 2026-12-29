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
 *  - `loops.alone:<task>:g<generation>`: a watch its ferret started for itself and began at once (point 176). One quiet line, no question: what it
 *    looks at, how often, until when, and Stop. Raised once per start of the watch.
 *
 * A key is DATA to the renderer: it picks the card from it and then reads the live state from the daemon, never from the item's words.
 */
import { TASK_ID_BODY } from '@ferretry/plugin-board/contract';

const WATCH_KEY = new RegExp(`^loops\\.watch:(${TASK_ID_BODY}):([0-9a-f]{64})(?::([2-9]|[1-9][0-9]+))?$`, 'u');
const HELD_KEY = new RegExp(`^loops\\.held:(${TASK_ID_BODY}):g([1-9][0-9]*):(0|[1-9][0-9]*)$`, 'u');

const ALONE_KEY = new RegExp(`^loops\\.alone:(${TASK_ID_BODY}):g([1-9][0-9]*)$`, 'u');

export const WATCH_ASK_PREFIX = 'loops.watch:';
export const ALONE_ASK_PREFIX = 'loops.alone:';
/** What the title of a watch's item starts with; the task's title follows. */
export const WATCH_ITEM_HEAD = 'Approve a watch: ';
export const HELD_ASK_PREFIX = 'loops.held:';
/** The key the stopped-loop item had before the owner's buttons moved onto it; closed (superseded) and never raised again. */
export const OLD_TRIP_ASK_PREFIX = 'loops.trip:';

export const watchAskKey = (task: string, digest: string, time = 1): string =>
  `${WATCH_ASK_PREFIX}${task}:${digest}${time > 1 ? `:${String(time)}` : ''}`;
export const aloneAskKey = (task: string, generation: number): string =>
  `${ALONE_ASK_PREFIX}${task}:g${String(generation)}`;
export const heldAskKey = (task: string, generation: number, round: number): string =>
  `${HELD_ASK_PREFIX}${task}:g${String(generation)}:${String(round)}`;
/** The Board hold's own key of a stopped loop (what the `hold` route is told). */
export const tripKeyOfHeld = (held: {
  readonly task: string;
  readonly generation: number;
  readonly round: number;
}): string => `${OLD_TRIP_ASK_PREFIX}${held.task}:g${String(held.generation)}:${String(held.round)}`;

export type LoopsAskCard =
  | { readonly kind: 'watch'; readonly task: string; readonly digest: string; readonly time: number }
  | { readonly kind: 'alone'; readonly task: string; readonly generation: number }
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
  const watch = WATCH_KEY.exec(raiseKey);
  if (watch !== null)
    return { kind: 'watch', task: watch[1] as string, digest: watch[2] as string, time: Number(watch[3] ?? 1) };
  const alone = ALONE_KEY.exec(raiseKey);
  if (alone !== null) return { kind: 'alone', task: alone[1] as string, generation: Number(alone[2]) };
  const held = HELD_KEY.exec(raiseKey);
  if (held === null) return undefined;
  const parts = { task: held[1] as string, generation: Number(held[2]), round: Number(held[3]) };
  return { kind: 'held', ...parts, hold: tripKeyOfHeld(parts) };
};

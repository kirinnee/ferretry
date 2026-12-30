/**
 * THE RAISE KEYS OF LOOPS' OWNER ITEMS (one grammar, read by the daemon that raises them and by the renderer that draws them).
 *
 *  - `loops.watch:<task>:<digest>[:<n>]`: a watch waits for the owner's approval. `<digest>` is the 64-hex binding digest the card must
 *    send to `/approve` (anything new, such as another command, lead or folder, is a new key and so a new item). `:<n>` (2 and up)
 *    is the n-th time the SAME digest is asked about, after an item for it was closed because it stopped being true (the folder
 *    went to another place and came back): a closed item is never reopened, so the question gets a new key.
 *  - `loops.alone:<task>:g<generation>`: a watch its ferret started for itself and began at once (point 176). One quiet line, no question: what it
 *    looks at, how often, until when, and Stop. Raised once per start of the watch.
 *
 * A key is DATA to the renderer: it picks the card from it and then reads the live state from the daemon, never from the item's words.
 */
import { TASK_ID_BODY } from '@ferretry/plugin-board/contract';

const WATCH_KEY = new RegExp(`^loops\\.watch:(${TASK_ID_BODY}):([0-9a-f]{64})(?::([2-9]|[1-9][0-9]+))?$`, 'u');
const ALONE_KEY = new RegExp(`^loops\\.alone:(${TASK_ID_BODY}):g([1-9][0-9]*)$`, 'u');

export const WATCH_ASK_PREFIX = 'loops.watch:';
export const ALONE_ASK_PREFIX = 'loops.alone:';
/** What the title of a watch's item starts with; the task's title follows. */
export const WATCH_ITEM_HEAD = 'Approve a watch: ';
/** The questions an earlier build asked about a stopped loop: closed, and never asked again. The lead hears of a stop from the loop. */
export const OLD_STOP_ASK_PREFIXES = ['loops.trip:', 'loops.held:'] as const;

export const watchAskKey = (task: string, digest: string, time = 1): string =>
  `${WATCH_ASK_PREFIX}${task}:${digest}${time > 1 ? `:${String(time)}` : ''}`;
export const aloneAskKey = (task: string, generation: number): string =>
  `${ALONE_ASK_PREFIX}${task}:g${String(generation)}`;
export type LoopsAskCard =
  | { readonly kind: 'watch'; readonly task: string; readonly digest: string; readonly time: number }
  | { readonly kind: 'alone'; readonly task: string; readonly generation: number };

/** Which card a raise key stands for, or `undefined` for any other key. */
export const loopsAskCardOf = (raiseKey: string | undefined): LoopsAskCard | undefined => {
  if (raiseKey === undefined) return undefined;
  const watch = WATCH_KEY.exec(raiseKey);
  if (watch !== null)
    return { kind: 'watch', task: watch[1] as string, digest: watch[2] as string, time: Number(watch[3] ?? 1) };
  const alone = ALONE_KEY.exec(raiseKey);
  if (alone !== null) return { kind: 'alone', task: alone[1] as string, generation: Number(alone[2]) };
  return undefined;
};

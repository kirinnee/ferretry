/**
 * WHAT A MERGE CAME TO, read from the task's own story (docs/board.md "A merge wakes the lead"): the note of the merge, and the moves after it. It is read again at every
 * look, so nothing hangs on having seen the moment. Pure.
 */
import { livePrs, type PrLink, type Task, type TaskEvent } from '../../../contract/index.ts';
import { DONE_REASON } from './lead-done.ts';

/** How the note of a merge begins in a task's story. */
export const mergeNote = (prs: readonly Pick<PrLink, 'number'>[], then: string): string =>
  `PR ${prs.map(pr => `#${String(pr.number)}`).join(', ')} merged: ${then}`;
const MERGE_NOTE = /^PR #\d+(?:, #\d+)* merged: /u;
const CLOSED_NOTE = /^PR #\d+ was closed without merging$/u;

const MOVED = 'its pull request is merged, and its lead said before that it moves then';
/** What the story says of a move that was meant and not made. */
const NOT_MOVED = 'Not moved on the merge: ';

export const movedReason = MOVED;
export const notMovedNote = (why: string): string => `${NOT_MOVED}${why}`;

const isDaemonNote = (event: TaskEvent, form: RegExp): boolean =>
  event.type === 'note' && event.actor.kind === 'daemon' && form.test(event.text);

/** What the story says since the last note of `form`; `undefined`: there is none in it. */
const since = (task: Task, form: RegExp): { readonly at: string; readonly after: readonly TaskEvent[] } | undefined => {
  const at = task.history.findLastIndex(event => isDaemonNote(event, form));
  const note = task.history[at];
  return note === undefined ? undefined : { at: note.at, after: task.history.slice(at + 1) };
};

type Staged = Extract<TaskEvent, { type: 'staged' }>;
const movesOf = (events: readonly TaskEvent[]): readonly Staged[] =>
  events.filter((event): event is Staged => event.type === 'staged');
/** A move its lead had said before: by its word for the merge, or by a done that was kept. */
const wasSaid = (move: Staged): boolean =>
  move.reason === MOVED || (move.reason === DONE_REASON && move.actor.kind === 'daemon');
/** A move by somebody's own hand. What the machine moves by itself is none: its lead has not heard of it, so it ends nothing. */
const byHand = (move: Staged): boolean => move.actor.kind !== 'daemon' && !wasSaid(move);

/** What a merge or a close came to, as the story tells it. */
export type Aftermath =
  /** It stands where it stood: somebody has to say where it goes. `why`: a move that was meant and not made. */
  | { readonly kind: 'stands'; readonly at: string; readonly why?: string }
  /** The Board moved it, as its lead had said. */
  | { readonly kind: 'moved'; readonly at: string; readonly from: string; readonly to: string };

/** `undefined`: the story has no word of a merge, or the task went on since by somebody's own hand. */
export const afterMerge = (task: Task): Aftermath | undefined => {
  const told = since(task, MERGE_NOTE);
  if (told === undefined) return undefined;
  const moves = movesOf(told.after);
  if (moves.some(byHand)) return undefined;
  const said = moves.filter(wasSaid);
  const [first] = said;
  const last = said.at(-1);
  if (first !== undefined && last !== undefined)
    return { kind: 'moved', at: told.at, from: first.from ?? 'triage', to: last.to };
  const why = told.after.findLast(event => event.type === 'note' && event.text.startsWith(NOT_MOVED));
  return {
    kind: 'stands',
    at: told.at,
    ...(why?.type === 'note' ? { why: why.text.slice(NOT_MOVED.length) } : {}),
  };
};

/** When its last pull request was closed without a merge and nobody went on; `undefined`: not so. */
export const afterClose = (task: Task): string | undefined => {
  const prs = livePrs(task);
  if (prs.length === 0 || prs.some(pr => pr.state !== 'closed')) return undefined;
  const told = since(task, CLOSED_NOTE);
  return told === undefined || movesOf(told.after).some(byHand) ? undefined : told.at;
};

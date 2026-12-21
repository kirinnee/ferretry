import { clipText } from '@ferretry/core-asks/contract/v2';
import { formatTaskRef } from './refs.ts';
import { type BoardMergeWait, type BoardRepoWait, prUrlParts } from './wire.ts';

/**
 * How much of a hold one sentence carries. A valid board can hold a PR for any number of waits, and the sentence is shown by
 * two routes with their own limits (a ferret's refusal and the owner's merge state both allow 1000 characters, and the owner's
 * list 20 entries), so what is said is bounded here, once: the first `MAX_MERGE_HOLD_LISTED` waits of each kind by name, then
 * `and K more`, then the whole sentence cut to `MAX_MERGE_HOLD_WORDS`. The REFUSAL never depends on this: it is decided from the
 * complete gate, and `fy task merge-gate <pr-url>` lists every wait.
 */
export const MAX_MERGE_HOLD_LISTED = 10;
export const MAX_MERGE_HOLD_WORDS = 1000;

/** Where the whole gate can be read when a sentence names only some of it. */
const SEE_ALL = ' `fy task merge-gate <pull request address>` lists every wait.';

const taskEntry = (wait: Pick<BoardMergeWait, 'card' | 'on' | 'until'>): string =>
  `${formatTaskRef(wait.card)} waits on ${formatTaskRef(wait.on)} (${wait.until})`;

/** `a, b, c` for up to the listed count of entries, then ` and K more` with the omitted count. */
const listed = (entries: readonly string[]): string =>
  entries.length <= MAX_MERGE_HOLD_LISTED
    ? entries.join(', ')
    : `${entries.slice(0, MAX_MERGE_HOLD_LISTED).join(', ')} and ${String(entries.length - MAX_MERGE_HOLD_LISTED)} more`;

/** `owner/name#12` for a PR URL; the URL itself when it is not a GitHub PR one. */
const shortPr = (url: string): string => {
  const pr = prUrlParts(url);
  return pr === null ? url : `${pr.repo}#${String(pr.number)}`;
};

/**
 * What a merge says when the project's repo order holds it back: one sentence that names each earlier PR it waits on
 * (`merge AtomiCloud/argon#12 first`), so a ferret or the owner knows what to do. `undefined` when nothing is held.
 * One place, so the ferret's `gh` and the owner's Merge bar say it the same way.
 */
export function repoWaitWords(waits: readonly Pick<BoardRepoWait, 'first'>[]): string | undefined {
  const first = [...new Set(waits.map(wait => shortPr(wait.first)))];
  if (first.length === 0) return undefined;
  return `Not yet: this pull request ships after ${listed(first)} (the project's repo order). Merge ${first.length === 1 ? 'that one' : 'those'} first.`;
}

/**
 * What a merge says when the Board's task waits hold it back (a `stack-after` on the task below it in a stack, a
 * dependency outside its unit, a clash that claimed first): one sentence that names each held task, the task it waits on and
 * the kind of wait. `undefined` when nothing is held.
 */
export function taskWaitWords(waits: readonly Pick<BoardMergeWait, 'card' | 'on' | 'until'>[]): string | undefined {
  const unique = [...new Map(waits.map(wait => [taskEntry(wait), wait] as const)).values()];
  if (unique.length === 0) return undefined;
  // One clause per held task (`&F2 waits on &F10 (build-after), &F11 (build-after)`), so a task with many waits says its name once.
  const byTask = new Map<string, string[]>();
  for (const wait of unique.slice(0, MAX_MERGE_HOLD_LISTED)) {
    const task = formatTaskRef(wait.card);
    byTask.set(task, [...(byTask.get(task) ?? []), `${formatTaskRef(wait.on)} (${wait.until})`]);
  }
  const clauses = [...byTask].map(([task, on]) => `${task} waits on ${on.join(', ')}`).join('; ');
  const omitted = unique.length - MAX_MERGE_HOLD_LISTED;
  return `Not yet: the board holds this pull request: ${clauses}${omitted > 0 ? ` and ${String(omitted)} more` : ''}. It merges once ${unique.length === 1 ? 'that wait is' : 'those waits are'} freed.`;
}

/**
 * Everything the board's merge gate holds a PR for: its task waits AND its repo waits, said once and bounded (see
 * `MAX_MERGE_HOLD_LISTED`). One reader of the gate's two lists, so a merge path cannot read one and miss the other.
 * `undefined` when nothing holds it.
 */
export function mergeHoldWords(gate: {
  readonly waits: readonly BoardMergeWait[];
  readonly repoWaits: readonly BoardRepoWait[];
}): string | undefined {
  const words = [taskWaitWords(gate.waits), repoWaitWords(gate.repoWaits)].filter(each => each !== undefined);
  if (words.length === 0) return undefined;
  const sentence = words.join(' ');
  const omitted =
    new Set(gate.waits.map(taskEntry)).size > MAX_MERGE_HOLD_LISTED ||
    new Set(gate.repoWaits.map(wait => shortPr(wait.first))).size > MAX_MERGE_HOLD_LISTED;
  const pointer = omitted ? SEE_ALL : '';
  // The pointer is kept whole: it is the way to see what the sentence leaves out.
  const room = MAX_MERGE_HOLD_WORDS - pointer.length;
  return `${sentence.length <= room ? sentence : `${clipText(sentence, room - 1)}…`}${pointer}`;
}

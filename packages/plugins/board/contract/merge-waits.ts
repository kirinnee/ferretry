import { clipText } from '@ferretry/core-asks/contract/v2';
import { formatTaskRef } from './refs.ts';
import { type BoardMergeWait, type BoardRepoWait, prUrlParts } from './wire.ts';

/**
 * How much of a hold one sentence carries. A valid board can hold a PR for any number of waits, and the sentence is shown by
 * two routes with their own limits (a ferret's refusal and the owner's merge state both allow 1000 characters, and the owner's
 * list 20 entries), so what is said is bounded here, once: at most `MAX_MERGE_HOLD_LISTED` waits IN TOTAL (task waits first,
 * then repo waits, one count across both kinds) by name, then `and K more` with K counting both, and the whole sentence held to
 * `MAX_MERGE_HOLD_WORDS`. The omitted count and the pointer below are reserved BEFORE the names are fitted, so a long name is
 * shortened and the count never is. The REFUSAL never depends on this: it is decided from the complete gate, and
 * `fy task merge-gate <pr-url>` lists every wait.
 */
export const MAX_MERGE_HOLD_LISTED = 10;
export const MAX_MERGE_HOLD_WORDS = 1000;

/** Where the whole gate can be read when a sentence names only some of it. */
const SEE_ALL = ' `fy task merge-gate <pull request address>` lists every wait.';

type TaskWait = Pick<BoardMergeWait, 'card' | 'on' | 'until'>;

const taskEntry = (wait: TaskWait): string =>
  `${formatTaskRef(wait.card)} waits on ${formatTaskRef(wait.on)} (${wait.until})`;

const uniqueTaskWaits = (waits: readonly TaskWait[]): TaskWait[] => [
  ...new Map(waits.map(wait => [taskEntry(wait), wait] as const)).values(),
];

const uniqueRepoFirst = (waits: readonly Pick<BoardRepoWait, 'first'>[]): string[] => [
  ...new Set(waits.map(wait => shortPr(wait.first))),
];

const andMore = (more: number): string => (more > 0 ? ` and ${String(more)} more` : '');

/** `owner/name#12` for a PR URL; the URL itself when it is not a GitHub PR one. */
const shortPr = (url: string): string => {
  const pr = prUrlParts(url);
  return pr === null ? url : `${pr.repo}#${String(pr.number)}`;
};

/** One clause per held task (`&F2 waits on &F10 (build-after), &F11 (build-after)`), so a task with many waits says its name once. */
const clausesOf = (listed: readonly TaskWait[]): string => {
  const byTask = new Map<string, string[]>();
  for (const wait of listed) {
    const task = formatTaskRef(wait.card);
    byTask.set(task, [...(byTask.get(task) ?? []), `${formatTaskRef(wait.on)} (${wait.until})`]);
  }
  return [...byTask].map(([task, on]) => `${task} waits on ${on.join(', ')}`).join('; ');
};

/** The sentence for the task waits it names, with the count of ALL task waits (what `those waits are freed` is about) and the omitted count it carries. */
function taskSentence(listed: readonly TaskWait[], total: number, more: number): string {
  return `Not yet: the board holds this pull request: ${clausesOf(listed)}${andMore(more)}. It merges once ${total === 1 ? 'that wait is' : 'those waits are'} freed.`;
}

/** The sentence for the earlier PRs it names, with the count of ALL of them and the omitted count it carries. */
function repoSentence(listed: readonly string[], total: number, more: number): string {
  return `Not yet: this pull request ships after ${listed.join(', ')}${andMore(more)} (the project's repo order). Merge ${total === 1 ? 'that one' : 'those'} first.`;
}

/**
 * What a merge says when the project's repo order holds it back: one sentence that names each earlier PR it waits on
 * (`merge AcmeHarbor/argon#12 first`), so a ferret or the owner knows what to do. `undefined` when nothing is held.
 * One place, so the ferret's `gh` and the owner's Merge bar say it the same way.
 */
export function repoWaitWords(waits: readonly Pick<BoardRepoWait, 'first'>[]): string | undefined {
  const first = uniqueRepoFirst(waits);
  if (first.length === 0) return undefined;
  return repoSentence(first.slice(0, MAX_MERGE_HOLD_LISTED), first.length, first.length - MAX_MERGE_HOLD_LISTED);
}

/**
 * What a merge says when the Board's task waits hold it back (a `stack-after` on the task below it in a stack, a
 * dependency outside its unit, a clash that claimed first): one sentence that names each held task, the task it waits on and
 * the kind of wait. `undefined` when nothing is held.
 */
export function taskWaitWords(waits: readonly TaskWait[]): string | undefined {
  const unique = uniqueTaskWaits(waits);
  if (unique.length === 0) return undefined;
  return taskSentence(unique.slice(0, MAX_MERGE_HOLD_LISTED), unique.length, unique.length - MAX_MERGE_HOLD_LISTED);
}

/**
 * Everything the board's merge gate holds a PR for: its task waits AND its repo waits, said once and bounded (see
 * `MAX_MERGE_HOLD_LISTED`): at most ten waits named across BOTH kinds, `and K more` counting both, the count and the pointer
 * reserved before any name is fitted. One reader of the gate's two lists, so a merge path cannot read one and miss the other.
 * `undefined` when nothing holds it.
 */
export function mergeHoldWords(gate: {
  readonly waits: readonly BoardMergeWait[];
  readonly repoWaits: readonly BoardRepoWait[];
}): string | undefined {
  const tasks = uniqueTaskWaits(gate.waits);
  const repos = uniqueRepoFirst(gate.repoWaits);
  const total = tasks.length + repos.length;
  if (total === 0) return undefined;
  const listedTasks = tasks.slice(0, MAX_MERGE_HOLD_LISTED);
  const listedRepos = repos.slice(0, MAX_MERGE_HOLD_LISTED - listedTasks.length);
  const omitted = total - listedTasks.length - listedRepos.length;
  // The omitted count rides on the last sentence that names anything, the repo one when it names a PR.
  const render = (cut: number): string => {
    const names = listedRepos.map(name => (name.length <= cut ? name : `${clipText(name, cut - 1)}…`));
    return [
      listedTasks.length === 0 ? undefined : taskSentence(listedTasks, tasks.length, names.length === 0 ? omitted : 0),
      names.length === 0 ? undefined : repoSentence(names, repos.length, omitted),
    ]
      .filter(each => each !== undefined)
      .join(' ');
  };
  const whole = render(Number.POSITIVE_INFINITY);
  if (omitted === 0 && whole.length <= MAX_MERGE_HOLD_WORDS) return whole;
  // Something is left out or cut: the pointer is kept whole (it is the way to see the rest) and every name is shortened until
  // the sentence, count included, fits what remains.
  const room = MAX_MERGE_HOLD_WORDS - SEE_ALL.length;
  for (let cut = Math.max(...listedRepos.map(name => name.length), 1); cut >= 1; cut -= 1) {
    const said = render(cut);
    if (said.length <= room) return `${said}${SEE_ALL}`;
  }
  // Not even bare ellipses fit (an absurdly long task id): the count is still said, the rest is cut.
  const tail = `${andMore(omitted)}…`;
  return `${clipText(render(1), room - tail.length)}${tail}${SEE_ALL}`;
}

/**
 * What a ferret that merged reads beside its merge: the same waits as {@link mergeHoldWords}, as a plain fact, for they held nothing back. At most
 * `MAX_MERGE_HOLD_LISTED` names in all. `undefined` when nothing waits.
 */
export function mergeOrderNote(gate: {
  readonly waits: readonly BoardMergeWait[];
  readonly repoWaits: readonly BoardRepoWait[];
}): string | undefined {
  const tasks = uniqueTaskWaits(gate.waits);
  const repos = uniqueRepoFirst(gate.repoWaits);
  const listed = tasks.slice(0, MAX_MERGE_HOLD_LISTED);
  const first = repos.slice(0, MAX_MERGE_HOLD_LISTED - listed.length);
  const more = tasks.length + repos.length - listed.length - first.length;
  const parts = [
    ...(listed.length === 0 ? [] : [clausesOf(listed)]),
    ...(first.length === 0 ? [] : [`the project's repo order has ${first.join(', ')} before this pull request`]),
  ];
  return parts.length === 0
    ? undefined
    : clipText(`on the board ${parts.join('; ')}${andMore(more)}.`, MAX_MERGE_HOLD_WORDS);
}

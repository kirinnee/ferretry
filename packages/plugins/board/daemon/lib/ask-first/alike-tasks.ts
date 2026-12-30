/**
 * AN OPEN TASK FOR THE SAME THING (pure): what `fy task triage --new` says before it makes a second one. The judge is `alikeTo` of
 * `@ferretry/std`, the one a new item and a new topic are told by too; the candidates come from the board's own search index and from the
 * tasks the ferret holds. Nothing here reads a store, a clock or a network.
 */
import { ALIKE_SCORE, alikeTo } from '@ferretry/std';
import { formatTaskRef, type Task } from '../../../contract/index.ts';

/** An open task as it is compared: what it is called, the words it was made from and the ferret that has it. */
export interface OpenTask {
  readonly id: string;
  readonly title: string;
  readonly ask: string;
  readonly owner: string;
  readonly assignee: string | null;
}

/** The most tasks one refusal names. */
const NAMED = 3;
const LINE_LENGTH = 100;

const has = (task: OpenTask, ferret: string): boolean => task.owner === ferret || task.assignee === ferret;

/** A stored task as it is compared. A part of another task is none: a wish is a task of its own. */
export const openTaskOf = (task: Task): readonly OpenTask[] =>
  task.parent === null
    ? [{ id: task.id, title: task.title, ask: task.ask.text, owner: task.owner, assignee: task.assignee }]
    : [];

/** The likely three at most, the best first; of those three the ferret's own stand first, for those it can add to. */
export function alikeTasks(
  made: { readonly title: string; readonly ask: string },
  open: readonly OpenTask[],
  ferret: string,
): readonly OpenTask[] {
  const scoreOf = alikeTo(made);
  const ownFirst = (one: OpenTask, other: OpenTask): number => Number(has(other, ferret)) - Number(has(one, ferret));
  const once = new Map(open.map(task => [task.id, task] as const));
  return [...once.values()]
    .map(task => ({ task, score: scoreOf(task) }))
    .filter(({ score }) => score >= ALIKE_SCORE)
    .sort((one, other) => other.score - one.score || ownFirst(one.task, other.task))
    .slice(0, NAMED)
    .map(({ task }) => task)
    .sort(ownFirst);
}

/** The first line of the words it was made from, cut; nothing when they only say its title again. */
const lineOf = ({ ask, title }: OpenTask): string => {
  const line = (ask.trim().split('\n')[0] ?? '').trim();
  if (line === '' || line === title.trim()) return '';
  return `: ${line.length <= LINE_LENGTH ? line : `${line.slice(0, LINE_LENGTH - 1).trimEnd()}…`}`;
};

/**
 * What the ferret reads instead of a second task: each one with its number, title, first line and the one command that puts the wish there.
 * A task of another ferret is told to that ferret, never a command the board would refuse.
 */
export function alikeTasksRefusal(alike: readonly OpenTask[], ferret: string, binary = 'fy'): string {
  const rows = alike.map((task, at) => {
    const mine = has(task, ferret);
    const holder = task.assignee ?? task.owner;
    const way = mine
      ? `put it there: ${binary} task clarify ${task.id} "<the new words>" --source "the owner's message"`
      : `it is theirs, tell them: ${binary} send ${holder} "…"`;
    const ref = formatTaskRef({ id: task.id } as Parameters<typeof formatTaskRef>[0]);
    return `${String(at + 1)}. ${ref} «${task.title}» (${mine ? 'yours' : `${holder}'s`}, open)${lineOf(task)}\n   ${way}`;
  });
  return [
    'Nothing was made yet: this looks like a task that is there already.',
    ...rows,
    'If yours is another thing: the same command again with --another "<why it is another>".',
  ].join('\n');
}

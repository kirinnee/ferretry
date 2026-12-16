/**
 * WHAT A MERGED PULL REQUEST DOES TO A WORK TASK (Work wiring E2). The legacy watcher moves a task through its lanes on
 * `pr.merged`; a Work task has no such lane move, so this is the stage move the same fact makes: a `make` task at `work`
 * whose spec says its built check is "merged green" is built once every pull request it still has is merged and green.
 *
 * It is called from the watcher's one write (`BoardService.recordPullRequests`) with the task as that write read it, and
 * returns the same outcome with the task one stage on. The move itself is `stagedWork`, part A's table: a refusal there
 * (the task is not where this expects it) leaves the outcome as it was.
 */
import { type Task, workLaneOfTask } from '../../../contract/index.ts';
import type { PrUpdateOutcome } from '../board/pr-cache.ts';
import { type TaskContext, withEvent } from '../board/task-actions.ts';
import { stagedWork } from './stage-rules.ts';

/** The phrase a spec's `Built check` says when a green merge is all it asks. */
const MERGED_GREEN = 'merged green';

/**
 * The words under a spec's `## Built check` heading, comments left out. A plain line scan: the spec parser (E3) owns what
 * a well-formed spec is, and this reads one section's words for one phrase.
 */
const builtCheckWords = (markdown: string): string => {
  const lines = markdown.replace(/<!--[\s\S]*?-->/gu, '').split(/\r?\n/u);
  const start = lines.findIndex(line => /^ {0,3}##[ \t]+built check[ \t]*#*[ \t]*$/iu.test(line));
  if (start === -1) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(line => /^ {0,3}#{1,2}(?:[ \t]|$)/u.test(line));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n');
};

/** Whether the spec's built check asks for nothing but a green merge. */
export const asksMergedGreen = (markdown: string | undefined): boolean =>
  markdown !== undefined && builtCheckWords(markdown).toLowerCase().includes(MERGED_GREEN);

/** Every PR the task still has (a PR closed without merging is let go) is merged with its checks passing, and there is one. */
const mergedGreen = (task: Task): boolean => {
  const open = task.links.prs.filter(pr => pr.state !== 'closed');
  return open.length > 0 && open.every(pr => pr.state === 'merged' && pr.checks === 'passing');
};

/**
 * The watcher's outcome with the stage move a green merge makes. `task` is the task as the write read it, `applied` what the
 * watcher already decided for it (its task is `null` when the poll changed nothing). Total: anything that is not a make task
 * at `work` whose spec asks for it comes back unchanged.
 */
export const githubMoved = (
  task: Task,
  applied: PrUpdateOutcome,
  context: Pick<TaskContext, 'now' | 'actor'>,
): PrUpdateOutcome => {
  const current = applied.task ?? task;
  const work = current.work;
  if (work === undefined || work.kind !== 'make' || work.stage !== 'work') return applied;
  if (!asksMergedGreen(work.spec?.markdown) || !mergedGreen(current)) return applied;
  const reason = 'every pull request is merged with green checks, and the spec asks for no more';
  const change = stagedWork(current, { stage: 'built', reason }, context.now);
  if (!change.ok) return applied;
  const moved = { ...current, work: change.value.work };
  const lane = workLaneOfTask(moved) ?? 'doing';
  const built = withEvent(
    { ...moved, laneId: lane },
    { type: 'staged', from: change.value.from, to: change.value.to, reason, lane },
    context,
  );
  return { ...applied, task: built };
};

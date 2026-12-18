/**
 * WHAT A MERGED PULL REQUEST DOES TO A WORK TASK (Work wiring E2). The legacy watcher moves a task through its lanes on
 * `pr.merged`; a Work task has no such lane move, so this is the stage move the same fact makes: a `make` task at `work`
 * whose spec's `Built check` is exactly "merged green" is built once every pull request it still has is merged and green.
 *
 * It is called from the watcher's one write (`BoardService.recordPullRequests`) with the task as that write read it, and
 * returns the same outcome with the task one stage on. The move itself is `stagedWork`, part A's table, with the SAME
 * dependency rule the stage service applies (`waitingOn`, asked here of the task the write holds): a refusal there (the
 * task is not where this expects it, or it still waits on something) leaves the outcome as it was.
 */
import { specSection, type Task, workLaneOfTask } from '../../../contract/index.ts';
import { applyPrUpdate, type PrUpdate, type PrUpdateOutcome } from '../board/pr-cache.ts';
import { type TaskContext, withEvent } from '../board/task-actions.ts';
import { type DependencyPorts, type Waiting, waitingOn } from './dependencies.ts';
import { stagedWork } from './stage-rules.ts';

/** The one criterion a spec's `Built check` may state for the automatic move: a green merge and nothing else (case-blind, a final full stop allowed, at column 0). */
const MERGED_GREEN = /^merged green\.?[ \t]*$/i;

/** A line that starts a fence, an HTML block or comment, a blockquote, or a setext underline (at most three spaces in): markup the raw-line reader cannot follow. */
const MARKUP = /^ {0,3}(?:```|~~~|<|>|(?:=+|-+)[ \t]*$)/;

/** The text a line names as a heading, whichever way Markdown could read it (ATX at any level, or a setext title): no leading spaces or `#`, no trailing `#` or spaces. */
const titleOf = (line: string): string =>
  line
    .replace(/^[ \t#]+/, '')
    .replace(/[ \t#]+$/, '')
    .toLowerCase();

/**
 * The automatic move is a convenience; the safe default is a human move. So it asks for a PLAIN spec that TWO readers agree on:
 *
 * 1. no line anywhere opens a fence, an HTML block or comment, a blockquote, or is a setext underline or thematic line: the raw-line
 *    reader below does not parse Markdown, so a spec that uses any of it is left to a person;
 * 2. exactly one line in the whole spec names a `Built check` (ATX at any level, or a setext title), and it is `## Built check` at column 0;
 * 3. the lines up to the next CommonMark heading boundary at column 0 hold exactly one non-blank line, and it is "merged green" at column 0;
 * 4. the shared spec reader (`specSection`, what the spec contract and the page read) finds the same one line.
 */
export const asksMergedGreen = (markdown: string | undefined): boolean => {
  if (markdown === undefined || markdown.includes('<!--')) return false;
  const text = markdown.replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  if (lines.some(line => MARKUP.test(line))) return false;
  const headings = lines.flatMap((line, index) => (titleOf(line) === 'built check' ? [index] : []));
  if (headings.length !== 1) return false;
  const start = headings[0]!;
  if (!/^## Built check *$/.test(lines[start]!)) return false;
  const after = lines.slice(start + 1);
  const boundary = after.findIndex(line => /^#{1,6}([ \t]|$)/.test(line));
  const content = (boundary === -1 ? after : after.slice(0, boundary)).filter(line => line.trim() !== '');
  if (content.length !== 1 || !MERGED_GREEN.test(content[0]!)) return false;
  return MERGED_GREEN.test(specSection(text, 'Built check')?.trim() ?? '');
};

/**
 * Every PR the task still has (a PR closed without merging is let go) is merged with its checks passing ON ITS HEAD, and there
 * is one. Green is read only with the head commit it was read for (`checksRevision`): a link that carries none (an older
 * one, or a rollup of another commit) is not green.
 */
const mergedGreen = (task: Task): boolean => {
  const open = task.links.prs.filter(pr => pr.state !== 'closed');
  return (
    open.length > 0 &&
    open.every(pr => pr.state === 'merged' && pr.checks === 'passing' && pr.checksRevision !== undefined)
  );
};

/**
 * Whether the task stands where a green merge could build it: a `make` task at `work` whose pull requests are all merged
 * and green. It says nothing of the spec (a summary carries no text), so the watcher asks it of a task it holds without one
 * and leaves the rest to the write.
 */
export const mayBeBuiltByMerge = (task: Task): boolean =>
  task.work?.kind === 'make' && task.work.stage === 'work' && mergedGreen(task);

/**
 * The watcher's outcome with the stage move a green merge makes. `task` is the task as the write read it, `applied` what the
 * watcher already decided for it (its task is `null` when the poll changed nothing), `waiting` asks what the task waits on.
 * Total: anything that is not a make task at `work` whose spec asks for it comes back unchanged.
 */
export const githubMoved = async (
  task: Task,
  applied: PrUpdateOutcome,
  context: Pick<TaskContext, 'now' | 'actor'>,
  waiting: (held: Task) => Promise<readonly Waiting[]>,
): Promise<PrUpdateOutcome> => {
  const current = applied.task ?? task;
  if (!mayBeBuiltByMerge(current) || !asksMergedGreen(current.work?.spec?.markdown)) return applied;
  const reason = 'every pull request is merged with green checks, and the spec asks for no more';
  const change = stagedWork(current, { stage: 'built', reason }, context.now, await waiting(current));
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

/**
 * What the watcher's poll does to a task: the PR cache and its lane moves (`applyPrUpdate`), then the stage move a green merge
 * makes ({@link githubMoved}), asking what the task waits on of the task as the write holds it.
 */
export const githubUpdated = async (
  task: Task,
  update: PrUpdate,
  context: TaskContext,
  ports: DependencyPorts,
): Promise<PrUpdateOutcome> =>
  await githubMoved(task, applyPrUpdate(task, update, context), context, held => waitingOn(held, ports));

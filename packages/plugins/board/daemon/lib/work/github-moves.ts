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
import { fromMarkdown } from 'mdast-util-from-markdown';
import { toString as textOf } from 'mdast-util-to-string';
import { specSection, type Task, workLaneOfTask } from '../../../contract/index.ts';
import { applyPrUpdate, type PrUpdate, type PrUpdateOutcome } from '../board/pr-cache.ts';
import { type TaskContext, withEvent } from '../board/task-actions.ts';
import { type DependencyPorts, type Waiting, waitingOn } from './dependencies.ts';
import { stagedWork } from './stage-rules.ts';

/** The one criterion a spec's `Built check` may state for the automatic move: a green merge and nothing else (case-blind, a final full stop allowed). */
const MERGED_GREEN = /^merged green\.?$/i;

/** One HTML comment and nothing after its first `-->`: a hint no reader sees, so it hides no text a reader would. */
const COMMENT = /^<!--(?:(?!-->)[\s\S])*-->$/;

/** The CommonMark tree a spec reads as: the same tree a reader of the rendered page sees. */
type Tree = ReturnType<typeof fromMarkdown>;
type Node = Tree['children'][number];

/** What a text reads as once spelling is folded away: NFKC, lowercase, whitespace collapsed. */
const spelled = (text: string): string => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** The same text with letters a-z only (so emphasis, spacing and markers all fold to the same word). */
const folded = (text: string): string => spelled(text).replace(/[^a-z]/g, '');

/** Whether a node is a block whose text names a built check: a heading, a paragraph, code, or HTML that is not one pure comment. */
const mentionsBuiltCheck = (node: Tree | Node): boolean => {
  if (node.type === 'heading' || node.type === 'paragraph') return folded(textOf(node)).includes('builtcheck');
  if (node.type === 'code') return folded(node.value).includes('builtcheck');
  return node.type === 'html' && !COMMENT.test(node.value.trim()) && folded(node.value).includes('builtcheck');
};

/** Whether this block is the `Built check` heading itself. */
const isBuiltCheckHeading = (node: Tree | Node): boolean =>
  node.type === 'heading' && spelled(textOf(node)) === 'built check';

/** The blocks that carry text: a heading or a paragraph is read whole and not descended into (its words may span lines, emphasis and entities). */
const textBlocks = (node: Tree | Node): readonly (Tree | Node)[] =>
  node.type === 'heading' || node.type === 'paragraph'
    ? [node]
    : [node, ...('children' in node ? (node.children as readonly Node[]).flatMap(textBlocks) : [])];

/**
 * The automatic move is a convenience; the safe default is a human move. So it asks for a spec that TWO readers agree on, and
 * the first reader is the CommonMark TREE (`mdast-util-from-markdown`), the one a reader of the rendered page sees, not a
 * hand-written line reader (it was fooled seven times). All of these must hold:
 *
 * 1. exactly ONE heading in the whole tree, at any depth and in any nesting (a list item, a blockquote), reads "built check"
 *    (NFKC, lowercase, whitespace collapsed; emphasis and entities are already resolved by the tree), and no other block (heading,
 *    paragraph, code, HTML that is not one pure comment) has text whose letters-only fold contains "builtcheck";
 * 2. that heading is a child of the root and of depth 2;
 * 3. the root nodes after it, up to the next root heading of depth 2 or less, are exactly ONE paragraph reading
 *    "merged green" (an optional final full stop), plus any number of HTML nodes that are pure comments;
 * 4. the shared spec reader (`specSection`, what the spec contract and the page read) finds the same words.
 */
export const asksMergedGreen = (markdown: string | undefined): boolean => {
  if (markdown === undefined) return false;
  const source = markdown.replace(/\r\n?/g, '\n');
  const tree = fromMarkdown(source);
  const blocks = textBlocks(tree);
  const heading = blocks.filter(isBuiltCheckHeading);
  if (heading.length !== 1 || blocks.filter(mentionsBuiltCheck).length !== 1) return false;
  const start = tree.children.indexOf(heading[0] as Node);
  const title = tree.children[start];
  if (title?.type !== 'heading' || title.depth !== 2) return false;
  const rest = tree.children.slice(start + 1);
  const end = rest.findIndex(node => node.type === 'heading' && node.depth <= 2);
  const content = (end === -1 ? rest : rest.slice(0, end)).filter(
    node => node.type !== 'html' || !COMMENT.test(node.value.trim()),
  );
  const only = content[0];
  if (content.length !== 1 || only?.type !== 'paragraph' || !MERGED_GREEN.test(textOf(only))) return false;
  return MERGED_GREEN.test(specSection(source, 'Built check')?.trim() ?? '');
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

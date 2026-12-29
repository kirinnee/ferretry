/**
 * WHAT A MERGED PULL REQUEST DOES TO A WORK TASK (Work wiring E2). The legacy watcher moves a task through its lanes on
 * `pr.merged`; a Work task has no such lane move, so this is the stage move the same fact makes: a `make` task at `work`
 * whose spec's `Built check` is exactly "merged green", or that names no check at all, is built once every pull request it still has is
 * merged and green, INTO THE BRANCH THE TASK IS FOR ({@link intoItsBranch}). Where the plan names a check of its own the task stays at
 * work: a merge does not say that check passed. Its ferret is told once for each version of the plan, and the task's history says so.
 *
 * It is called from the watcher's one write (`BoardService.recordPullRequests`) with the task as that write read it, and
 * returns the same outcome with the task one stage on. The move itself is `stagedWork`, part A's table, with the SAME
 * dependency rule the stage service applies (`waitingOn`, asked here of the task the write holds): a refusal there (the
 * task is not where this expects it, or it still waits on something) leaves the outcome as it was.
 */
import { createHash } from 'node:crypto';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { toString as textOf } from 'mdast-util-to-string';
import {
  formatTaskRef,
  livePrs,
  parseRepos,
  prHistory,
  specSection,
  type Task,
  workLaneOfTask,
} from '../../../contract/index.ts';
import { applyPrUpdate, type PrUpdate, type PrUpdateOutcome } from '../board/pr-cache.ts';
import { type TaskContext, withEvent } from '../board/task-actions.ts';
import { type DependencyPorts, type Waiting, waitingOn } from './dependencies.ts';
import type { ReviewMarks } from './review-marks.ts';
import { isQuick, quickDoneOwed, quickFinish } from './quick-path.ts';
import { backAtWork } from './slot-wait.ts';
import { stagedWork } from './stage-rules.ts';
import { sinceStepBack } from './step-back.ts';

/** The one criterion a spec's `Built check` may state for the automatic move: a green merge and nothing else (case-blind, a final full stop allowed). */
const MERGED_GREEN = /^merged green\.?$/i;

/** One HTML comment and nothing after its first `-->`: a hint no reader sees, so it hides no text a reader would. */
const COMMENT = /^<!--(?:(?!-->)[\s\S])*-->$/;

/** The CommonMark tree a spec reads as: the same tree a reader of the rendered page sees. */
type Tree = ReturnType<typeof fromMarkdown>;
/** What turns Markdown into that tree: the real parser, or (in a test) one that fails. */
type Parser = (markdown: string) => Tree;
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

/**
 * The blocks that carry text: a heading or a paragraph is read whole and not descended into (its words may span lines, emphasis
 * and entities). The walk keeps its own stack, so a spec nested a thousand quotes deep costs a loop, never a call stack.
 */
const textBlocks = (tree: Tree): readonly (Tree | Node)[] | undefined => {
  const blocks: (Tree | Node)[] = [];
  const pending: { readonly node: Tree | Node; readonly depth: number }[] = [{ node: tree, depth: 0 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node, depth } = next;
    if (depth > MAX_NESTING) return undefined;
    blocks.push(node);
    if (node.type !== 'heading' && node.type !== 'paragraph' && 'children' in node)
      pending.push(...(node.children as readonly Node[]).map(child => ({ node: child, depth: depth + 1 })));
  }
  return blocks;
};

/** How deep quotes and lists may nest: far past any spec a person writes; a deeper one is left to a person. */
const MAX_NESTING = 16;

/**
 * A line that opens more containers (quotes, bullets, numbers) than {@link MAX_NESTING} allows, as `> > > x` or `- - - x`: seen on
 * the raw text, so such a spec is never parsed (the parser's cost on one line of them is quadratic, tens of seconds at 30 KiB).
 */
const DEEP_CONTAINERS = new RegExp(`^(?:[ \\t]*(?:>|[-*+]|\\d{1,9}[.)])(?=[ \\t>]|$)){${MAX_NESTING + 1}}`, 'm');

/**
 * The request name of one PR update write: the edge (the task and the revision it was read at) AND a digest of what the write
 * carries. A cache-only write keeps the task's revision, so a later poll's DIFFERENT update (open, then merged) read at the same
 * revision must not share its name: the request store would refuse it as a reused id and the task would never move (e2e walk D2).
 * The same update applied twice still shares one name, so a retry stays one write.
 */
export const prUpdateRequestName = (id: string, seen: number, update: PrUpdate): string =>
  `pr-update:${id}:r${seen}:${createHash('sha256').update(JSON.stringify(update)).digest('hex').slice(0, 16)}`;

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
 *
 * It is TOTAL and CHEAP, because the watcher asks it inside a write on every tick and a throw there would roll the whole PR update
 * back for ever: a spec whose text lacks "built check" or "merged green" (NFKC, lowercase, spaces folded) answers `false` with
 * one linear pass and no parse; the tree is parsed and walked with no recursion per nesting level; and anything that goes wrong
 * while reading answers `false` (the safe default: a person moves it). The verdict is remembered per text, so a spec is parsed
 * at most once however often it is asked.
 */
export const asksMergedGreen = (markdown: string | undefined, parse: Parser = fromMarkdown): boolean => {
  if (markdown === undefined) return false;
  const known = verdicts.get(markdown);
  if (known !== undefined) return known;
  const verdict = readAsk(markdown, parse);
  if (verdicts.size >= MAX_REMEMBERED) verdicts.delete(verdicts.keys().next().value as string);
  verdicts.set(markdown, verdict);
  return verdict;
};

/** Whether a plan says nothing at all of a check (a small one need not): its green merge is then all there is to wait for. A word about one in any spelling is left to a person. */
export const namesNoCheck = (markdown: string | undefined): boolean =>
  markdown !== undefined && !folded(markdown).includes('builtcheck');

/** The command that finishes a job. */
export const finishCommand = (task: Pick<Task, 'id'>): string =>
  `\`fy task stage ${task.id} built --reason "<what you checked>"\``;

/** A make task whose merge finishes it: Loops refuses its plan, which names no check to run (`readMakeSpec`). */
export const builtByMerge = (task: Pick<Task, 'work'>): boolean =>
  task.work.kind === 'make' && asksMergedGreen(task.work.spec?.markdown);

/** How many spec texts the verdict memory holds before it forgets the oldest (a text is at most 32 KiB). */
const MAX_REMEMBERED = 64;

/** What the memory holds: a spec text and whether it asks for the automatic build. */
const verdicts = new Map<string, boolean>();

/**
 * More emphasis marks than any reader's spec has: micromark resolves them in quadratic time (30 KiB of `*a` takes seconds), so a
 * text with more than this is left to a person.
 */
const MAX_EMPHASIS_MARKS = 1000;

/** The verdict itself, on one text: a pre-check without a parse, then the tree. Any error is "no". */
const readAsk = (markdown: string, parse: Parser): boolean => {
  const text = spelled(markdown);
  if (!text.includes('built check') || !text.includes('merged green')) return false;
  const source = markdown.replace(/\r\n?/g, '\n');
  if (text.replace(/[^*_]/g, '').length > MAX_EMPHASIS_MARKS || DEEP_CONTAINERS.test(source)) return false;
  try {
    return readTree(parse(source), source);
  } catch {
    return false;
  }
};

/** The rules of {@link asksMergedGreen} on the parsed tree. */
const readTree = (tree: Tree, source: string): boolean => {
  const blocks = textBlocks(tree);
  if (blocks === undefined) return false;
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
const mergedGreen = (task: Pick<Task, 'links' | 'work' | 'history'>): boolean =>
  mergedAll(task) && notClosed(task).every(pr => pr.checks === 'passing' && pr.checksRevision !== undefined);

/** Only a PR linked under the spec that stands counts: an older version's PR is history, never the build of the version that replaced it. A PR closed without merging is let go. */
const notClosed = (task: Pick<Task, 'links' | 'work'>) => livePrs(task).filter(pr => pr.state !== 'closed');

/** At least one PR is merged and none is open (closed unmerged ones are let go): the rule `mergedGreen` and the review gate share. */
export const mergedAll = (task: Pick<Task, 'links' | 'work' | 'history'>): boolean => {
  const live = notClosed(task);
  // After a step back from built or done, the merge of before says nothing of the work since: one of them has to be younger.
  return (
    live.length > 0 && live.every(pr => pr.state === 'merged') && live.some(pr => sinceStepBack(task, pr.mergedAt))
  );
};

/**
 * Whether the task stands where a green merge could build it: a `make` task at `work` whose pull requests are all merged
 * and green, also while it waits for a slot there: what is merged needs no ferret any more. It says nothing of the spec (a summary carries no text), so the watcher asks it of a task it holds without one
 * and leaves the rest to the write.
 */
export const mayBeBuiltByMerge = (task: Task): boolean =>
  task.work?.kind === 'make' && backAtWork(task).work.stage === 'work' && mergedGreen(task);

/**
 * Whether what is merged went into the branch the task is for: the one its plan names under `Repos`, else the repository's default one. A pull
 * request merged into another one's branch is not in yet. `unknown`: GitHub never named the branch (a link cached before it was kept).
 */
const intoItsBranch = (task: Task): 'yes' | 'unknown' | { readonly other: string } => {
  const read = parseRepos(task.work.spec?.markdown ?? '');
  let known = true;
  for (const pr of notClosed(task)) {
    const line = read.ok ? read.repos.find(each => each.repo.toLowerCase() === pr.repo.toLowerCase()) : undefined;
    if (pr.baseRefName === undefined) known = false;
    else if (typeof line?.base === 'string') {
      if (line.base !== pr.baseRefName) return { other: pr.baseRefName };
    } else if (pr.intoDefault === false) return { other: pr.baseRefName };
    else if (pr.intoDefault === undefined) known = false;
  }
  return known ? 'yes' : 'unknown';
};

/** Everything of the task is merged, and into the branch it is for, as GitHub said it. */
export const isMergedIn = (task: Task): boolean => mergedAll(task) && intoItsBranch(task) === 'yes';

/** Whether a PR event may move the task: a make task a green merge builds, or a quick task whose recorded done a PR event now finishes. */
export const mayMoveByPr = (task: Task): boolean => mayBeBuiltByMerge(task) || quickDoneOwed(task);

/**
 * Merged and green, and still at work: its ferret is told why and how it ends. ONCE for each version of the plan, whatever merges after it and
 * after any restart: what was said stands in the task's own history, in the same write. A merge of before this start is no news: nothing is written or told,
 * else every old task would speak in the first minute after an update.
 */
const stillAtWork = async (
  task: Task,
  applied: PrUpdateOutcome,
  context: Pick<TaskContext, 'now' | 'actor'>,
  other: string | undefined,
  tells?: (held: Task) => Promise<boolean>,
): Promise<PrUpdateOutcome> => {
  const declined = { ...applied, declinedBuild: true as const };
  const { spec } = task.work;
  // With no plan there is no check to name; a small job ends with its ferret's done.
  if (other === undefined && spec === undefined) return declined;
  const why =
    other === undefined
      ? 'Its plan names a check of its own'
      : `It went into ${other}, and that is not the branch this task is for`;
  const text = `Merged with green checks. ${why}, so it stays in Doing${spec === undefined ? '' : ` (plan ${String(spec.version)})`}.`;
  if (task.history.some(event => event.type === 'note' && event.text === text)) return declined;
  if ((await tells?.(task)) !== true) return declined;
  const next =
    other === undefined
      ? `Run that check, then finish it with ${finishCommand(task)}.`
      : `When it is in the right branch and checked, finish it with ${finishCommand(task)}.`;
  return {
    ...applied,
    task: withEvent(task, { type: 'note', text }, context),
    nudges: [...applied.nudges, { reason: 'merged-at-work', message: `${formatTaskRef(task)}: ${text} ${next}` }],
  };
};

/**
 * The watcher's outcome with the stage move a green merge makes. `task` is the task as the write read it, `applied` what the
 * watcher already decided for it (its task is `null` when the poll changed nothing), `waiting` asks what the task waits on.
 * Total: anything that is not a make task at `work` whose spec asks for it comes back unchanged (a make task at `work` merged
 * and green whose spec does not ask comes back with `declinedBuild`, so the watcher knows not to ask again until the task changes).
 */
export const githubMoved = async (
  task: Task,
  applied: PrUpdateOutcome,
  context: Pick<TaskContext, 'now' | 'actor'>,
  waiting: (held: Task) => Promise<readonly Waiting[]>,
  /** One of the four that nobody else has looked at (`unseen.ts`): a pull request closed unmerged does not finish it; a merge is a look. */
  unseen?: (held: Task) => Promise<boolean>,
  /** Whether its ferret is told that it stays: only of a merge that is new, and not where rounds end the task. Absent: it is told nothing. */
  tells?: (held: Task) => Promise<boolean>,
): Promise<PrUpdateOutcome> => {
  const current = applied.task ?? task;
  // A quick task whose helper already signalled done (while a PR was open) and that has no open PR left finishes in this write,
  // whether its last PR merged or was closed unmerged.
  // The same dependency rule as a stage move applies: with a dependency still open nothing is built or finished here (the done stays
  // recorded, and it is finished when the dependency settles: `BoardService.afterWrite`, or this tick's next look).
  if (quickDoneOwed(current)) {
    const owed = backAtWork(current);
    if (!mergedAll(owed) && (await unseen?.(owed)) === true) return applied;
    let finished = owed;
    for (const step of quickFinish(owed, context.now, true, await waiting(owed)) ?? [])
      finished = withEvent(
        { ...finished, work: step.work, laneId: step.lane },
        { type: 'staged', from: step.from, to: step.to, reason: step.reason, lane: step.lane },
        context,
      );
    return finished === owed ? applied : { ...applied, task: finished };
  }
  if (!mayBeBuiltByMerge(current)) return applied;
  // A quick task has no spec: a green merge is its whole build check.
  const quick = isQuick(current);
  const plan = current.work.spec?.markdown;
  const into = intoItsBranch(current);
  // A plan with no word of a check never said that a merge builds it: there the branch has to be known.
  const enough = quick || asksMergedGreen(plan) || (into === 'yes' && namesNoCheck(plan));
  if (typeof into === 'object' || !enough)
    return await stillAtWork(current, applied, context, typeof into === 'object' ? into.other : undefined, tells);
  const reason = quick
    ? 'every pull request is merged with green checks'
    : 'every pull request is merged with green checks, and the spec asks for no more';
  const owed = backAtWork(current);
  const change = stagedWork(owed, { stage: 'built', reason }, context.now, await waiting(owed));
  if (!change.ok) return applied;
  const moved = { ...owed, work: change.value.work };
  const lane = workLaneOfTask(moved) ?? 'doing';
  const built = withEvent(
    { ...moved, laneId: lane },
    { type: 'staged', from: change.value.from, to: change.value.to, reason, lane },
    context,
  );
  return { ...applied, task: built };
};

/** Whether a pull request is merged in `after` that was not in `before`. */
export const hasNewMerge = (before: Pick<Task, 'links'>, after: Pick<Task, 'links'>): boolean =>
  prHistory(after).some(
    pr => pr.state === 'merged' && prHistory(before).find(each => each.url === pr.url)?.state !== 'merged',
  );

/** Whether rounds end the task: not with Loops off, and not where no loop was decided. A file that cannot be read says nothing of it, so nothing is told. */
const byRounds =
  (ports: { readonly reviews?: Pick<ReviewMarks, 'standing'> }) =>
  async (task: Task): Promise<boolean> => {
    const standing = await ports.reviews?.standing(task.id, task.work.spec?.version);
    return standing !== undefined && standing.kind !== 'off' && standing.kind !== 'no-loop';
  };

/**
 * What the watcher's poll does to a task: the PR cache and its lane moves (`applyPrUpdate`), then the stage move a green merge
 * makes ({@link githubMoved}), asking what the task waits on of the task as the write holds it. `cacheOnly` is a write whose
 * clash queue is not settled yet (the watcher's batch): it only caches, never moves a stage or runs a build check, because that
 * check reads the STORED waits; the watcher asks for the build once the queue is settled, on the live row.
 */
export const githubUpdated = async (
  task: Task,
  update: PrUpdate,
  context: TaskContext,
  ports: DependencyPorts & {
    readonly unseen?: (task: Task) => Promise<boolean>;
    readonly reviews?: Pick<ReviewMarks, 'standing'>;
  },
  cacheOnly = false,
): Promise<PrUpdateOutcome> => {
  const applied = applyPrUpdate(task, update, context);
  return cacheOnly
    ? applied
    : await githubMoved(
        task,
        applied,
        context,
        held => waitingOn(held, ports),
        ports.unseen,
        async held => {
          const isNew = update.newMerge === true || hasNewMerge(task, applied.task ?? task);
          return isNew && !(await byRounds(ports)(held));
        },
      );
};

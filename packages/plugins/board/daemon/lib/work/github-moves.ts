/**
 * WHAT A MERGED PULL REQUEST MEANS FOR A TASK (Work wiring E2; docs/board.md "Only a lead moves a task"). A merge moves nothing: it is a line in the task's story
 * and one for its lead, which says where the task stands. It is written in the watcher's one write (`BoardService.recordPullRequests`), the one that learns of
 * the merge, so it is said once. Only a done the lead said before, kept while a pull request was open, ends the task here (`lead-done.ts`).
 */
import { createHash } from 'node:crypto';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { toString as textOf } from 'mdast-util-to-string';
import { livePrs, parseRepos, samePr, specSection, type Task } from '../../../contract/index.ts';
import { applyPrUpdate, type PrUpdate, type PrUpdateOutcome } from '../board/pr-cache.ts';
import { type TaskContext, withEvent } from '../board/task-actions.ts';
import { mergedLine } from '../lead-news/words.ts';
import { type DependencyPorts, waitingOn } from './dependencies.ts';
import { isDoneDue, isDoneKept, leadDone, type LeadDonePorts } from './lead-done.ts';
import { mergeNote, ownMergeNote } from '../../../contract/work/merge-story.ts';
import { backAtWork } from './slot-wait.ts';
import { sinceStepBack } from './step-back.ts';

/** The one criterion of a plan that a merge meets, as its `Built check` says it: a green merge and nothing else (case-blind, a final full stop allowed). */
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
 * The verdict spares a task its rounds, so it asks for a spec that TWO readers agree on, and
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

/** Only a PR linked under the spec that stands counts: an older version's PR is history, never the build of the version that replaced it. A PR closed without merging is let go. */
const notClosed = (task: Pick<Task, 'links' | 'work'>) => livePrs(task).filter(pr => pr.state !== 'closed');

/** At least one PR is merged and none is open (closed unmerged ones are let go): the rule the review gate shares. */
export const mergedAll = (task: Pick<Task, 'links' | 'work' | 'history'>): boolean => {
  const live = notClosed(task);
  // After a step back from built or done, the merge of before says nothing of the work since: one of them has to be younger.
  return (
    live.length > 0 && live.every(pr => pr.state === 'merged') && live.some(pr => sinceStepBack(task, pr.mergedAt))
  );
};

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

/** What a lead reads of a merge that is no plain one: where it went, red checks, and the check its plan names. */
export const mergedWords = (task: Task): string => {
  const into = intoItsBranch(task);
  const red = notClosed(task).some(pr => pr.checks === 'failing');
  const where = typeof into === 'object' ? ` into ${into.other}, which is not the branch it is for` : '';
  const check =
    task.work.kind === 'make' && task.work.spec !== undefined && !asksMergedGreen(task.work.spec.markdown)
      ? 'run the check its plan names'
      : undefined;
  const merged = notClosed(task).filter(pr => pr.state === 'merged');
  return mergedLine(
    task,
    merged.map(pr => pr.number),
    `${where}${red ? `${where === '' ? '' : ','} with red checks` : ''}`,
    check,
  );
};

/** A pull request that covers the plan that stands is merged in `after` and was not in `before`. */
const hasNewMerge = (before: Task, after: Task): boolean =>
  livePrs(after).some(
    pr => pr.state === 'merged' && livePrs(before).find(each => each.url === pr.url)?.state !== 'merged',
  );

/** Whether the one pull request a lead's word waits for (`fy task on-merge --pr`) is merged in `after`. */
const hasNamedMerge = (after: Task): boolean => {
  const named = after.links.onMerge?.pr;
  return named !== undefined && livePrs(after).some(pr => samePr(pr.url, named) && pr.state === 'merged');
};

/**
 * Whether a hand moved the task on after its last merge, before this look saw it: to built or further, which says that somebody knows of the merge. Any other move (it
 * was parked, or put back to work) says nothing of it, so the merge is told. Both clocks have to say so: GitHub's, and ours by
 * the last answer that saw it open. A word said before that names another stage is still answered.
 */
const isMovedSince = (before: Task, after: Task): boolean => {
  const { onMerge } = after.links;
  if (isDoneKept(after) || (onMerge !== undefined && onMerge.to !== after.work.stage)) return false;
  const merged = notClosed(after).filter(pr => pr.state === 'merged');
  const last = Math.max(...merged.map(pr => Date.parse(pr.mergedAt ?? '')));
  const open = livePrs(before).flatMap(pr =>
    pr.state === 'merged' || pr.polledAt === null ? [] : [Date.parse(pr.polledAt)],
  );
  return after.history.some(
    event =>
      event.type === 'staged' &&
      event.actor.kind !== 'daemon' &&
      ['built', 'proven', 'done'].includes(event.to) &&
      Date.parse(event.at) >= last &&
      open.every(at => Date.parse(event.at) >= at),
  );
};

/** The last pull request of an open task merged, or the one its lead named: a line in its story. What its lead hears is read from there (`contract/work/merge-story.ts`). */
const withMerge = (
  task: Task,
  applied: PrUpdateOutcome,
  context: Pick<TaskContext, 'now' | 'actor'>,
): PrUpdateOutcome => {
  const after = applied.task;
  if (after === null || after.dropped !== null || ['superseded', 'done'].includes(after.work.stage)) return applied;
  // The last open one may also have been closed beside one that was merged before: that is the end of them all too.
  const isEnd = mergedAll(after) && (hasNewMerge(task, after) || !mergedAll(task));
  if (!isEnd && !(hasNewMerge(task, after) && hasNamedMerge(after))) return applied;
  const isSaid = isDoneKept(after) || after.links.onMerge !== undefined;
  const merged = notClosed(after).filter(pr => pr.state === 'merged');
  if (isEnd && isMovedSince(task, after))
    return { ...applied, task: withEvent(after, { type: 'note', text: ownMergeNote(merged) }, context) };
  const text = mergeNote(
    merged,
    isSaid ? 'its lead said before where it goes' : 'its lead says where the task stands now',
  );
  return { ...applied, task: withEvent(after, { type: 'note', text }, context) };
};

/** Its last pull request was closed without a merge: a done said before that ends a planned task no more. */
const withoutStaleDone = (before: Task, applied: PrUpdateOutcome): PrUpdateOutcome => {
  const after = applied.task;
  if (after === null || after.work.doneSignalledAt === undefined) return applied;
  // A done said for the merge (`fy task on-merge`) counts for a merge alone, also on a task with no plan.
  if (after.work.spec === undefined && after.links.onMerge?.to !== 'done') return applied;
  const prs = livePrs(after);
  const isClosedNow = prs.some(pr => livePrs(before).find(each => each.url === pr.url)?.state !== pr.state);
  if (!isClosedNow || prs.some(pr => pr.state !== 'closed')) return applied;
  const { doneSignalledAt: _over, ...work } = after.work;
  return { ...applied, task: { ...after, work } };
};

/**
 * What the watcher's poll does to a task: the PR cache and what a merge says (`applyPrUpdate`, {@link withMerge}), then a done that was kept until its last pull
 * request was over ({@link isDoneDue}). `cacheOnly` is a write whose clash queue is not settled yet (the watcher's batch): it ends no task, because that reads the
 * STORED waits; the watcher asks for it once the queue is settled, on the live row.
 */
export const githubUpdated = async (
  task: Task,
  update: PrUpdate,
  context: TaskContext,
  ports: DependencyPorts & LeadDonePorts,
  cacheOnly = false,
): Promise<PrUpdateOutcome> => {
  const applied = withoutStaleDone(task, withMerge(task, applyPrUpdate(task, update, context), context));
  const current = applied.task ?? task;
  if (cacheOnly || !isDoneDue(current)) return applied;
  const owed = backAtWork(current);
  const ended = await leadDone(owed, context, await waitingOn(owed, ports), ports);
  return ended === owed ? applied : { ...applied, task: ended };
};

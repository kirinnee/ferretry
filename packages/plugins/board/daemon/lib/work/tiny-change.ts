/**
 * THE PROGRAM DECIDES WHAT IS TINY (docs/board.md "A tiny task is judged by its real change"). A ferret may call the owner's own ask
 * tiny and build it alone; what it really changed is then read from git and judged here, by {@link TINY_LINES}, {@link TINY_FILES} and
 * the kinds of file that are never tiny. A change that is more goes back to its spec: a plan, the owner's yes, and the rounds
 * (`review-gate.ts` holds it from there: one gate, not two).
 *
 * Only COMMITS are judged. The folder may be the owner's own, with the owner working in it, so an edit that is not committed is never
 * taken for the ferret's: it is named, and the ferret is asked to commit the ones IT changed.
 *
 * Every function here is pure and total.
 */
import {
  boardOk,
  type BoardResult,
  formatTaskRef,
  type RiskTag,
  type Task,
  type WorkBlock,
} from '../../../contract/index.ts';
import { type ChangedFile, named, plural, type RealChange, shortSha } from './real-change.ts';
import { stagedWork, type StageChange, type WorkRefusal } from './stage-rules.ts';
import { isHisAsk } from './triage-first.ts';
import { isQuick } from './quick-path.ts';
import {
  isPicture,
  isTestPath,
  neverTinyKind,
  neverTinyLine,
  TINY_FILES,
  TINY_JOB,
  TINY_LINE_LENGTH,
  TINY_LINES,
  type TinyJob,
} from './tiny-limits.ts';

type ReadChange = Extract<RealChange, { kind: 'read' }>;

export type TinyVerdict =
  | { readonly kind: 'nothing' }
  | { readonly kind: 'later'; readonly why: string }
  | { readonly kind: 'uncommitted'; readonly files: readonly string[] }
  /** Something was to be made or work was seen (an edit of its tools, an open pull request), and no commit of it is here: it may lie in another folder. */
  | { readonly kind: 'unseen' }
  /** `unclear`: more lies in the folder, not committed or not linked, and nobody has said whose it is. */
  | { readonly kind: 'tiny'; readonly change: ReadChange; readonly unclear: boolean }
  | { readonly kind: 'not-tiny'; readonly why: string; readonly commits: readonly string[]; readonly tag?: RiskTag }
  /** The folder has no git: rounds cannot run there either, so it is finished and the owner is told that nobody can say what changed. */
  | { readonly kind: 'unknown'; readonly why: string };

/** The size of a change as the owner reads it: tests left out. */
const sizeOf = (files: readonly ChangedFile[]): { readonly lines: number; readonly files: number } => {
  const outside = files.filter(file => !isTestPath(file.path));
  return {
    lines: outside.reduce((sum, file) => sum + file.lines, 0),
    files: outside.length,
  };
};

export const sizeWords = (files: readonly ChangedFile[]): string => {
  const size = sizeOf(files);
  const tests = files.filter(file => isTestPath(file.path));
  const testLines = plural(
    tests.reduce((sum, file) => sum + file.lines, 0),
    'line',
  );
  // A test that was taken away proves nothing any more: that is said, because its lines do not count for the limit.
  const removed = tests.reduce((sum, file) => sum + (file.removed ?? 0), 0);
  const inTests = `${testLines} in ${plural(tests.length, 'test file')}${removed > TINY_LINES ? ` (${String(removed)} of them taken away)` : ''}`;
  if (size.files === 0) return `only tests, ${inTests}`;
  const outside =
    size.lines === 0
      ? `${plural(size.files, 'file')} with no lines to count`
      : `${plural(size.lines, 'line')} in ${plural(size.files, 'file')}`;
  return tests.length === 0 ? outside : `${outside}, and ${inTests}`;
};

const LIMIT_WORDS = `a tiny change is at most ${String(TINY_LINES)} lines in ${String(TINY_FILES)} files, tests left out`;

/** Why these files are not a tiny change, or `undefined` when they are one. */
const tooMuch = ({ files, said = [] }: ReadChange): { readonly why: string; readonly tag?: RiskTag } | undefined => {
  for (const file of files) {
    const path = [file.path, file.from].find(each => each !== undefined && neverTinyKind(each) !== undefined);
    const kind = path === undefined ? undefined : neverTinyKind(path);
    if (kind !== undefined) return { why: `it touches ${kind.say} (${String(path)})`, tag: kind.tag };
    if (file.unread === 'repository') return { why: `it takes in other work of another repository (${file.path})` };
    if (file.unread === 'binary' && !isPicture(file.path))
      return { why: `nobody can read what changed in ${file.path}: it is no text and no picture` };
  }
  for (const line of said) {
    if (line.length > TINY_LINE_LENGTH)
      return { why: `a changed line is ${String(line.length)} characters long, too long to read at a glance` };
    const found = neverTinyLine(line);
    if (found !== undefined)
      return { why: `it touches ${found.kind.say} (a changed line speaks of "${found.word}")`, tag: found.kind.tag };
  }
  const size = sizeOf(files);
  return size.lines > TINY_LINES || size.files > TINY_FILES
    ? { why: `it changed ${sizeWords(files)}; ${LIMIT_WORDS}` }
    : undefined;
};

/** A task of these kinds is expected to change something; a find-out or a watch leaves the owner's edits in its folder alone. */
export const makesChanges = (task: Pick<Task, 'work'>): boolean =>
  task.work.kind === 'make' || task.work.kind === 'act';

/**
 * What the real change makes of a task that was called tiny. `worked`: the ferret's own tool calls show an edit or a commit, or a pull
 * request of it is open; asked only when git shows no change, so a look-up stays a look-up.
 */
export const judged = (
  task: Pick<Task, 'work'>,
  change: RealChange,
  worked: boolean,
  tinyJob: TinyJob = TINY_JOB,
): TinyVerdict => {
  if (change.kind === 'later') return { kind: 'later', why: change.why };
  if (change.kind === 'unread') {
    if (!worked) return { kind: 'nothing' };
    return change.lacks === 'git'
      ? { kind: 'unknown', why: change.why }
      : { kind: 'not-tiny', why: `what it changed cannot be read: ${change.why}`, commits: [] };
  }
  if (change.files.length === 0) {
    if (!makesChanges(task) || (change.commits.length > 0 && task.work.kind !== 'make')) return { kind: 'nothing' };
    if (change.uncommitted.length > 0) return { kind: 'uncommitted', files: change.uncommitted };
    // A task that makes something never ends on the bare word that it is done: its ferret links the work, or says that nothing changed.
    return { kind: worked || task.work.kind === 'make' ? 'unseen' : 'nothing' };
  }
  const more = tooMuch(change);
  if (more !== undefined) return { kind: 'not-tiny', ...more, commits: change.commits };
  if (tinyJob === 'review')
    return { kind: 'not-tiny', why: 'a small change is reviewed here like every other', commits: change.commits };
  return { kind: 'tiny', change, unclear: change.uncommitted.length > 0 || change.others.length > 0 };
};

/**
 * What a change is known by, for the item and the question about it: its newest commit, and the newest one made beside it that is not
 * linked (work after the linked commit is new work too). `none` when there is no commit, or git cannot say.
 */
export const newestOf = (change: RealChange): string => {
  if (change.kind !== 'read') return 'none';
  const newest = [change.commits.at(-1), change.others.at(-1)].flatMap(sha =>
    sha === undefined ? [] : [shortSha(sha)],
  );
  return newest.length === 0 ? 'none' : newest.join('');
};

/**
 * Whether the Board judges this task: the owner's own ask, on top of its tree, that a TRIAGE called tiny. A helper's task and one a
 * ferret started without triage carry the same `quick` mark and are not asked (the first is judged with its own top task).
 */
export const isTinyAsk = (task: Task): boolean =>
  isQuick(task) &&
  task.parent === null &&
  task.dropped === null &&
  isHisAsk(task) &&
  task.history.some(event => event.type === 'triaged');

/** The block of a tiny task as the triage it should have had: `small`, a make task, no quick mark, the kind of file as its risk tag. */
const asSmall = (work: WorkBlock, tag: RiskTag | undefined): WorkBlock => {
  const { milestones: _m, doneSignalledAt: _d, resumeTo: _r, proof: _p, ...rest } = work;
  if (rest.triage === undefined) return { ...rest, kind: 'make' };
  const { quick: _quick, ...triage } = rest.triage;
  return {
    ...rest,
    kind: 'make',
    triage: {
      ...triage,
      kind: 'make',
      size: 'small',
      risk:
        tag === undefined || triage.risk.tags.includes(tag)
          ? triage.risk
          : { level: triage.risk.level === 'low' ? 'medium' : triage.risk.level, tags: [...triage.risk.tags, tag] },
    },
  };
};

/**
 * The move of a task that is not tiny after all: back to its spec in one step, whether it stood at work or at built. The stage rules
 * judge it as the move from triage it should have been, so a rule about reaching the spec holds here too.
 */
export const backToSpec = (
  task: Task,
  reason: string,
  now: string,
  tag?: RiskTag,
): BoardResult<StageChange, WorkRefusal> => {
  const moved = stagedWork(
    { ...task, work: { ...asSmall(task.work, tag), stage: 'triage' } },
    { stage: 'spec', reason },
    now,
  );
  return moved.ok ? boardOk({ ...moved.value, from: task.work.stage }) : moved;
};

/** The block of a tiny task that changed files, as a make task: an `act` that changed files is built like one. */
export const asMake = (work: WorkBlock): WorkBlock => ({
  ...work,
  kind: 'make',
  ...(work.triage === undefined ? {} : { triage: { ...work.triage, kind: 'make' } }),
});

// ── what the ferret reads ──────────────────────────────────────────────────────────────────────────────────────────────────

/** What a ferret writes as the reason when none of what lies there is its own, or when it changed no file of the project. */
const NOT_MINE = 'not mine';
const NOTHING_CHANGED = 'nothing changed';
export const saysNotMine = (reason: string | undefined): boolean => {
  const said = reason?.trim().toLowerCase() ?? '';
  return said.startsWith(NOT_MINE) || said.startsWith(NOTHING_CHANGED);
};

const finishStage = (task: Pick<Task, 'work'>): string => (task.work.kind === 'make' ? 'built' : 'done');

export const uncommittedWords = (task: Task, files: readonly string[]): string => {
  // The bare id: an `&` in a shell command would send it to the background.
  const command = `\`fy task stage ${task.id} ${finishStage(task)}`;
  return (
    `${formatTaskRef(task)} is not finished: ${plural(files.length, 'file')} changed in this folder since the task began and ${files.length === 1 ? 'is' : 'are'} not committed (${named(files)}). ` +
    `Commit the ones YOU changed, by name (\`git add <file>\`), and leave the others: they may be the owner's. Then ${command}\`. ` +
    `Did you work in another folder? Link it: \`fy task link ${task.id} --commit <sha>\`. ` +
    `If none of them is yours: ${command} --reason "${NOT_MINE}"\`.`
  );
};

/** It worked, and nothing of it is in this folder: the one line that asks where. */
export const unseenWords = (task: Task): string => {
  const command = `\`fy task stage ${task.id} ${finishStage(task)}`;
  return (
    `${formatTaskRef(task)} is not finished: no change of yours was committed in this folder since the task began. ` +
    `Did you work in another folder, or on a pull request? Commit there and link it (\`fy task link ${task.id} --commit <sha>\`), then ${command}\`. ` +
    `If you changed no file of the project: ${command} --reason "${NOTHING_CHANGED}"\`.`
  );
};

/** A small change is committed, and more lies beside it: asked once, and what stays unclear is named to the owner. */
export const unclearWords = (task: Task, change: ReadChange): string => {
  const command = `\`fy task stage ${task.id} ${finishStage(task)}`;
  const rest = [
    ...(change.uncommitted.length === 0 ? [] : [`not committed: ${named(change.uncommitted)}`]),
    ...(change.others.length === 0 ? [] : [`commits not linked to it: ${named(change.others.map(shortSha))}`]),
  ].join('; ');
  return (
    `${formatTaskRef(task)}: ${sizeWords(change.files)} committed, but more was changed in this folder since the task began (${rest}). Is any of it yours? ` +
    `Then commit it by name (\`git add <file>\`) or link it (\`fy task link ${task.id} --commit <sha>\`), and leave the others: they may be the owner's. Then ${command}\`. ` +
    `If none of it is yours: ${command} --reason "${NOT_MINE}"\`.`
  );
};

/** The line in the task's history that this was asked, for one newest commit: a restart forgets nothing, and it is asked once. */
export const unclearNote = (newest: string): string =>
  `asked its ferret whose the rest in its folder is (at ${newest})`;
export const askedUnclear = (task: Pick<Task, 'history'>, newest: string): boolean =>
  task.history.some(
    event => event.type === 'note' && event.actor.kind === 'daemon' && event.text === unclearNote(newest),
  );

/**
 * What the ferret does about a change that stands already, before the rounds: they review only what is committed after they start. The
 * command is filled in only with commits LINKED to the task: others made in the folder may be the owner's, and a command is pasted.
 */
const takeBackWords = (task: Pick<Task, 'id' | 'links'>, commits: readonly string[]): string => {
  if (commits.length === 0) return '';
  const ids = [...commits].reverse().map(shortSha).join(' ');
  const which =
    task.links.commits.length > 0
      ? `\`git revert --no-edit ${ids}\`. Only if nobody has built on them.`
      : `these commits were made in the folder since the task began, newest first: ${ids}. Take back only the ones YOU made: \`git revert --no-edit <yours>\`, and only if nobody has built on them.`;
  return `\nAfter the yes and before the rounds, take your own work back, because their builder builds it again from the plan: ${which} If the revert does not go clean, \`git revert --abort\`, leave everything as it is and say so on the plan's item; if they are pushed, say that there too. Never reset.`;
};

/** The way to a plan, as `built-first.ts` says it to every ferret that built before a plan, and whether rounds can follow the yes. */
export interface PlanWords {
  readonly text: string;
  readonly rounds: boolean;
}

export const notTinyWords = (
  task: Pick<Task, 'id' | 'links'>,
  why: string,
  commits: readonly string[],
  plan: PlanWords,
): string =>
  `${formatTaskRef(task)} is not tiny: ${why}. It is back at its spec. Write every choice you made that the owner could want differently into the plan.\n${plan.text}${plan.rounds ? takeBackWords(task, commits) : ''}`;

export const sayFinishedWords = (task: Task, change: ReadChange): string =>
  `${formatTaskRef(task)}: your change is committed (${sizeWords(change.files)}). When it is finished, say so: \`fy task stage ${task.id} built\`. The owner then gets one item about it from the Board, so raise none yourself.`;

export const laterWords = (task: Pick<Task, 'id'>, why: string): string =>
  `what ${formatTaskRef(task)} changed cannot be read right now (${why}): say it again in a moment; nothing was moved`;

export const waitsForAnotherWords = (task: Pick<Task, 'id'>): string =>
  `${formatTaskRef(task)} waits on another task, so it is not finished yet and nothing was moved. When that one is done, say it again: \`fy task stage ${task.id} built\`.`;

export const waitsForOwnerWords = (task: Pick<Task, 'id'>): string =>
  `${formatTaskRef(task)} is built and the owner has the item about it: a Got it there finishes it. Nothing is left for you to do.`;

/**
 * THE QUICK PATH: work with NO spec step (docs/board.md "Everything goes through triage"). Three kinds of task are on it, all with the mark `quick` on
 * their triage record: one its triage called tiny, a Discovery, and a PART (a sub-task under a triaged task: its lead's triage covers it, so when a ferret
 * starts on it the Board writes the smallest record that is true and where it was triaged, `work.origin`). A merged PR moves it to `built`
 * (github-moves); `fy signal done` moves a built task to `done`. Tasks at work from before, "started without triage", carry the same mark and go on.
 *
 * It keeps the SAME dependency rule an explicit stage move keeps: every move here is `stagedWork` handed what the task still
 * waits on (`waitingOn`, asked by the caller of the task its write holds), so a quick start is refused and a quick task is never
 * built or finished while a dependency is open. A done signalled meanwhile is recorded (`work.doneSignalledAt`) and finishes
 * only when BOTH holds, the dependencies and the open pull requests, are clear.
 *
 * Every function here is pure and total: it answers the change, or `null` when the task is not one this path serves.
 */
import {
  formatTaskRef,
  livePrs,
  type PrLink,
  type Task,
  type TriageRecord,
  type WorkBlock,
  workLaneOfTask,
} from '../../../contract/index.ts';
import type { Waiting } from './dependencies.ts';
import { backAtWork } from './slot-wait.ts';
import type { PartOf } from './triage-first.ts';
import { type StageChange, stagedWork, type WorkRefusal } from './stage-rules.ts';

/** Why the start of a part moved it, as its history says it. */
const partReason = ({ of, reads }: PartOf): string =>
  `part of ${formatTaskRef({ id: of })}, triaged there${reads ? ': it finds out and changes nothing, for that task is not at work' : ''}`;
const QUICK_FINISH_REASON = 'its helper signalled done';

/** What a quick path writes: the block, the move it made and the lane it now shows in. */
export interface QuickChange extends StageChange {
  readonly lane: ReturnType<typeof workLaneOfTask>;
}

/** The smallest triage record that is true of a part of a triaged task: tiny, clear, low risk, no discovery. */
export const quickRecord = (kind: WorkBlock['kind']): TriageRecord => ({
  kind,
  size: 'tiny',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: true,
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  assumptions: [],
  discovery: null,
  risk: { level: 'low', tags: [] },
  emergency: false,
  quick: true,
});

/** A task that carries the quick mark: it has no spec step. */
export const isQuick = (task: Pick<Task, 'work'>): boolean => task.work.triage?.quick === true;

/**
 * A Discovery with a pull request on it changed something after all, and nobody said yes to that: it does not end by a word. It takes a plan
 * (what it changed) and its yes, like every other change.
 */
export const changedUnasked = (task: Task): boolean =>
  isQuick(task) &&
  task.work.kind === 'find-out' &&
  task.work.spec?.approved === undefined &&
  livePrs(task).some(pr => pr.state !== 'closed');

export const changedUnaskedSentence = (task: Pick<Task, 'id'>): string =>
  `${formatTaskRef(task)} is a Discovery, and a pull request hangs on it, so it changed something: it ends with a yes like every change. Say what it changed in its plan (\`fy task stage ${task.id} spec --reason "it changed something"\`, then \`fy task spec ${task.id} --file <plan>\`), or put the pull request on a task of its own (a helper asks its lead to).`;

/** The task nobody has triaged: at `triage` with no record, and still open. */
export const isUntriaged = (task: Pick<Task, 'work' | 'dropped'>): boolean =>
  task.work.stage === 'triage' && task.work.triage === undefined && task.dropped === null;

/** A Watch goes on after its ferret said done: it ends by its window, by whoever leads it or by the owner. A Discovery that changed something needs its yes. */
export const endsByWord = (task: Task): boolean =>
  isQuick(task) && task.dropped === null && task.work.kind !== 'watch' && !changedUnasked(task);

const changed = (task: Task, change: StageChange): QuickChange => ({
  ...change,
  lane: workLaneOfTask({ work: change.work, assignee: task.assignee }),
});

/** `task` as a part of a triaged one: the smallest record, and where it was triaged. A part that only reads is a Discovery. A task a triage made keeps its origin. */
export const asPart = (task: Task, part: PartOf): Task => {
  const kind = part.reads ? 'find-out' : task.work.kind;
  return {
    ...task,
    work: {
      ...task.work,
      kind,
      triage: quickRecord(kind),
      discovery: task.work.discovery ?? { outcome: null, assumptions: [] },
      origin: task.work.origin ?? { kind: 'part', of: part.of },
    },
  };
};

/** The stage rules' answer to the start of a part, with what it waits on; `null` when it is not untriaged. */
const startMove = (
  task: Task,
  now: string,
  waiting: readonly Waiting[],
  part: PartOf,
): ReturnType<typeof stagedWork> | null =>
  isUntriaged(task) ? stagedWork(asPart(task, part), { stage: 'work', reason: partReason(part) }, now, waiting) : null;

/**
 * A ferret started work on, or claimed, a part of a triaged task: its record and the move to `work`. `null` when it is not untriaged,
 * and while it waits on a dependency ({@link quickStartRefusal} says why): the task stays where it is.
 */
export const quickStart = (
  task: Task,
  now: string,
  waiting: readonly Waiting[],
  part: PartOf | undefined,
): QuickChange | null => {
  const moved = part === undefined ? null : startMove(task, now, waiting, part);
  return moved?.ok === true ? changed(task, moved.value) : null;
};

/** Why a quick start of this untriaged task is refused: the stage rules' own `blocked-by` while it waits on something. `null` otherwise. */
export const quickStartRefusal = (task: Task, now: string, waiting: readonly Waiting[]): WorkRefusal | null => {
  const moved = startMove(task, now, waiting, { of: task.id, reads: false });
  return moved !== null && !moved.ok && moved.error.code === 'blocked-by' ? moved.error : null;
};

/**
 * ONE meaning of "an open PR" on the quick path: a PR that is neither merged nor closed, so `open` AND `unknown` (a PR just
 * linked that GitHub has not answered for yet). Both hold a helper's done until the watcher's first look says what happened.
 */
export const prStillOpen = (pr: PrLink): boolean => pr.state !== 'merged' && pr.state !== 'closed';

/**
 * Whether a PR of the task holds its done back. With the GitHub watch OFF nothing will ever resolve an `unknown` row, so only
 * a polled `open` one holds (`fy signal done` then finishes a task whose PR was just linked).
 */
const holdsDone = (task: Task, watching: boolean): boolean =>
  livePrs(task).some(pr => prStillOpen(pr) && (watching || pr.state !== 'unknown'));

/**
 * A ferret signalled done on a quick task that is at `work` or `built` while a pull request of it is still open, or a
 * dependency of it (`waiting`) is: the done is recorded on the task (`work.doneSignalledAt`, a typed field) instead of being
 * lost, and it finishes when both clear ({@link quickDoneOwed}, {@link quickFinish}). `null` for any other task, and when the
 * done is already recorded.
 */
export const quickRecordDone = (
  task: Task,
  now: string,
  watching = true,
  waiting: readonly Waiting[] = [],
): WorkBlock | null => {
  if (!endsByWord(task) || task.work.doneSignalledAt !== undefined) return null;
  if (task.work.stage !== 'work' && task.work.stage !== 'built') return null;
  if (!holdsDone(task, watching) && waiting.length === 0) return null;
  return { ...task.work, doneSignalledAt: now };
};

/** A quick task whose helper's done is recorded and is still to finish, also while it waits for a slot: the watcher and a settling dependency both ask it. */
export const quickDoneRecorded = (task: Task): boolean =>
  endsByWord(task) &&
  task.work.doneSignalledAt !== undefined &&
  (backAtWork(task).work.stage === 'work' || task.work.stage === 'built');

/** A quick task whose helper's done is recorded and that has no open PR left: the PR event that left none finishes it. */
export const quickDoneOwed = (task: Task): boolean => quickDoneRecorded(task) && !livePrs(task).some(prStillOpen);

/**
 * A ferret signalled done on a quick task that is at `work` (no PR to wait for) or already `built`: it goes on to `done`,
 * through `built` when it has not been built yet. `null` for any other task, while a pull request of it is still open, and
 * while it waits on a dependency (`waiting`): the stage rules refuse it, so it is never built or done with one open.
 */
export const quickFinish = (
  task: Task,
  now: string,
  watching = true,
  waiting: readonly Waiting[] = [],
): QuickChange[] | null => {
  if (!endsByWord(task)) return null;
  if (task.work.stage !== 'work' && task.work.stage !== 'built') return null;
  if (holdsDone(task, watching)) return null;
  const steps: QuickChange[] = [];
  let current = task;
  while (current.work.stage === 'work' || current.work.stage === 'built') {
    // Built is a milestone of a `make` task alone: a quick task of another kind (his tiny find-out, act or watch) goes to done.
    const to = current.work.stage === 'work' && current.work.kind === 'make' ? 'built' : 'done';
    const moved = stagedWork(current, { stage: to, reason: QUICK_FINISH_REASON }, now, waiting);
    if (!moved.ok) return steps.length === 0 ? null : steps;
    const step = changed(current, moved.value);
    steps.push(step);
    current = { ...current, work: step.work };
  }
  return steps;
};

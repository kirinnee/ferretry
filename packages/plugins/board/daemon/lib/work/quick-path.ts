/**
 * THE QUICK PATH of a task nobody triaged (docs/board.md "A task nobody triaged"). A helper's task, or one a person asked a
 * ferret for, is born at `triage` and no one writes its triage record: left alone it would sit in New for good. So when a
 * ferret STARTS work on it (or claims it) the Board writes the smallest triage record that is true ("started without
 * triage", marked `quick`) and moves the task to `work` with NO spec step; a merged PR moves it to `built` (github-moves);
 * `fy signal done` moves a built task to `done`. A task someone triaged keeps its spec: this never touches it.
 *
 * Every function here is pure and total: it answers the change, or `null` when the task is not one this path serves.
 */
import {
  livePrs,
  type PrLink,
  type Task,
  type TriageRecord,
  type WorkBlock,
  workLaneOfTask,
} from '../../../contract/index.ts';
import { type StageChange, stagedWork } from './stage-rules.ts';

/** Why a quick start moved the task, as its history says it. */
const QUICK_START_REASON = 'started without triage';
const QUICK_FINISH_REASON = 'its helper signalled done';

/** What a quick path writes: the block, the move it made and the lane it now shows in. */
export interface QuickChange extends StageChange {
  readonly lane: ReturnType<typeof workLaneOfTask>;
}

/** The smallest triage record that is true of a task nobody triaged: tiny, clear, low risk, no discovery. */
const quickRecord = (kind: WorkBlock['kind']): TriageRecord => ({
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

/** The task nobody has triaged: at `triage` with no record, and still open. */
const isUntriaged = (task: Pick<Task, 'work' | 'dropped'>): boolean =>
  task.work.stage === 'triage' && task.work.triage === undefined && task.dropped === null;

const changed = (task: Task, change: StageChange): QuickChange => ({
  ...change,
  lane: workLaneOfTask({ work: change.work, assignee: task.assignee }),
});

/** A ferret started work on, or claimed, the task: the quick triage record and the move to `work`. `null` when it is not untriaged. */
export const quickStart = (task: Task, now: string): QuickChange | null => {
  if (!isUntriaged(task)) return null;
  const triaged: Task = {
    ...task,
    work: {
      ...task.work,
      triage: quickRecord(task.work.kind),
      discovery: task.work.discovery ?? { outcome: null, assumptions: [] },
    },
  };
  const moved = stagedWork(triaged, { stage: 'work', reason: QUICK_START_REASON }, now);
  return moved.ok ? changed(task, moved.value) : null;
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
 * A ferret signalled done on a quick task that is at `work` or `built` while a pull request of it is still open: the done is
 * recorded on the task (`work.doneSignalledAt`, a typed field) instead of being lost, and the merge or close of the last open PR
 * finishes it ({@link quickDoneOwed}). `null` for any other task, and when the done is already recorded.
 */
export const quickRecordDone = (task: Task, now: string, watching: boolean): WorkBlock | null => {
  if (!isQuick(task) || task.dropped !== null || task.work.doneSignalledAt !== undefined) return null;
  if (task.work.stage !== 'work' && task.work.stage !== 'built') return null;
  if (!holdsDone(task, watching)) return null;
  return { ...task.work, doneSignalledAt: now };
};

/** A quick task whose helper's done is recorded and that has no open PR left: the PR event that left none finishes it. */
export const quickDoneOwed = (task: Task): boolean =>
  isQuick(task) &&
  task.dropped === null &&
  task.work.doneSignalledAt !== undefined &&
  (task.work.stage === 'work' || task.work.stage === 'built') &&
  !livePrs(task).some(prStillOpen);

/**
 * A ferret signalled done on a quick task that is at `work` (no PR to wait for) or already `built`: it goes on to `done`,
 * through `built` when it has not been built yet. `null` for any other task, and while a pull request of it is still open.
 */
export const quickFinish = (task: Task, now: string, watching: boolean): QuickChange[] | null => {
  if (!isQuick(task) || task.dropped !== null) return null;
  if (task.work.stage !== 'work' && task.work.stage !== 'built') return null;
  if (holdsDone(task, watching)) return null;
  const steps: QuickChange[] = [];
  let current = task;
  while (current.work.stage === 'work' || current.work.stage === 'built') {
    const to = current.work.stage === 'work' ? 'built' : 'done';
    const moved = stagedWork(current, { stage: to, reason: QUICK_FINISH_REASON }, now);
    if (!moved.ok) return steps.length === 0 ? null : steps;
    const step = changed(current, moved.value);
    steps.push(step);
    current = { ...current, work: step.work };
  }
  return steps;
};

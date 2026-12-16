/**
 * THE NINE WORK LANES and the one place a task's lane is decided (`work-model.md` "Board and scheduling").
 *
 * WHY derived: the stage is the one fact a Work task keeps. Its lane is `workLaneOf(stage, running)`, written beside it as
 * an index (the `lane` column) so a lane page stays one indexed read, and never edited on its own. A task stored before
 * the `work` block existed reads through {@link workLaneOfOldLane} (its old lane's category), and writes nothing.
 *
 * Blocked, stalled, failed and the rest are BADGES on a task, never lanes ({@link workBadges}).
 */
import { z } from 'zod';
import type { LaneCategory } from './lanes.ts';
import type { CardStage } from './work/phases.ts';
import type { WorkBlock } from './work-wire.ts';

export const WORK_LANE_IDS = [
  'new',
  'discovery',
  'spec',
  'ready',
  'doing',
  'built',
  'proving',
  'done',
  'parked',
] as const;
export const WorkLaneIdSchema = z.enum(WORK_LANE_IDS);
export type WorkLaneId = z.infer<typeof WorkLaneIdSchema>;

export interface WorkLane {
  readonly id: WorkLaneId;
  readonly name: string;
  /** The lane category the old board machinery (counts, archive, stale checks) reads this lane as. */
  readonly category: LaneCategory;
}

/**
 * In board order. A lane that waits on nobody working (New, Ready, Parked) is `backlog`, so the "orphaned" and "stale"
 * checks, which look at active lanes only, never fire on it.
 */
export const WORK_LANES: readonly WorkLane[] = [
  { id: 'new', name: 'New', category: 'backlog' },
  { id: 'discovery', name: 'Discovery', category: 'active' },
  { id: 'spec', name: 'Spec', category: 'active' },
  { id: 'ready', name: 'Ready', category: 'backlog' },
  { id: 'doing', name: 'Doing', category: 'active' },
  { id: 'built', name: 'Built', category: 'shipped' },
  { id: 'proving', name: 'Proving', category: 'verify' },
  { id: 'done', name: 'Done', category: 'closed' },
  { id: 'parked', name: 'Parked', category: 'backlog' },
];

const CATEGORY_BY_LANE: Readonly<Record<WorkLaneId, LaneCategory>> = Object.fromEntries(
  WORK_LANES.map(lane => [lane.id, lane.category]),
) as Record<WorkLaneId, LaneCategory>;

/** The category a Work lane is read as. */
export const workLaneCategory = (lane: WorkLaneId): LaneCategory => CATEGORY_BY_LANE[lane];

/**
 * The lane of a stage. `running` is "a ferret is on it now": it splits Ready from Doing, and Built from Proving (a built
 * task whose proof is live). Total over every stage: stalled waits in Ready, and a task that failed, was dropped or was
 * superseded is finished (Done) with a badge that says how.
 */
export const workLaneOf = (stage: CardStage, running: boolean): WorkLaneId => {
  switch (stage) {
    case 'triage':
      return 'new';
    case 'discovery':
      return 'discovery';
    case 'spec':
    case 'plans':
      return 'spec';
    case 'work':
      return running ? 'doing' : 'ready';
    case 'built':
      return running ? 'proving' : 'built';
    case 'proven':
    case 'done':
    case 'failed':
    case 'dropped':
    case 'superseded':
      return 'done';
    case 'stalled':
      return 'ready';
    case 'parked':
      return 'parked';
  }
};

/**
 * The lane of a task with no `work` block, from the category of the lane it sits in. It is a pure read: nothing is
 * written, so a task that was never touched stays exactly as it was stored. `category` is `undefined` for a board whose
 * lanes this build does not know: that reads as New.
 */
export const workLaneOfOldLane = (
  category: LaneCategory | undefined,
  state: { readonly parked: boolean; readonly dropped: boolean },
): WorkLaneId => {
  if (state.dropped) return 'done';
  if (state.parked) return 'parked';
  switch (category) {
    case undefined:
    case 'backlog':
      return 'new';
    case 'active':
    case 'review':
      return 'doing';
    case 'shipped':
      return 'built';
    case 'verify':
      return 'proving';
    case 'closed':
      return 'done';
  }
};

export const WORK_BADGES = ['blocked', 'stalled', 'needs-you', 'deadline', 'failed', 'superseded', 'dropped'] as const;
export const WorkBadgeSchema = z.enum(WORK_BADGES);
export type WorkBadge = z.infer<typeof WorkBadgeSchema>;

/** What a task's badges read besides its own stage: the derived blocks and open asks. */
export interface BadgeFacts {
  readonly stage: CardStage | null;
  readonly dropped: boolean;
  readonly hasDeadline: boolean;
  /** Anything holds it back: an open block, an unfinished dependency, an external wait. */
  readonly blocked: boolean;
  /** An open ask on it waits for the owner. */
  readonly asksOwner: boolean;
}

/** The badges a task wears, in `WORK_BADGES` order. A finished task wears no deadline, blocked or needs-you badge. */
export const workBadges = (facts: BadgeFacts): readonly WorkBadge[] => {
  const finished = facts.dropped || (facts.stage !== null && workLaneOf(facts.stage, false) === 'done');
  const wanted: Readonly<Record<WorkBadge, boolean>> = {
    blocked: !finished && facts.blocked,
    stalled: facts.stage === 'stalled',
    'needs-you': !finished && facts.asksOwner,
    deadline: !finished && facts.hasDeadline,
    failed: facts.stage === 'failed',
    superseded: facts.stage === 'superseded',
    dropped: facts.dropped || facts.stage === 'dropped',
  };
  return WORK_BADGES.filter(badge => wanted[badge]);
};

/**
 * A Work task's lane, or `undefined` for a task with no `work` block. `running` is "a ferret is assigned" (`assignee`): the
 * dispatch sets it when it starts the task's ferret and clears it when it stops, so the lane follows with the same row write.
 */
export const workLaneOfTask = (task: {
  readonly work?: WorkBlock | undefined;
  readonly assignee: string | null;
}): WorkLaneId | undefined =>
  task.work === undefined ? undefined : workLaneOf(task.work.stage, task.assignee !== null);

/**
 * THE NINE WORK LANES and the one place a task's lane is decided (`work-model.md` "Board and scheduling").
 *
 * WHY derived: the stage is the one fact a Work task keeps. Its lane is `workLaneOf(stage, facts)`, written beside it as
 * an index (the `lane` column) so a lane page stays one indexed read, and never edited on its own. A task stored before
 * the `work` block existed reads through {@link workLaneOfOldLane} (its old lane's category), and writes nothing.
 *
 * Blocked, stalled, failed and the rest are BADGES on a task, never lanes ({@link workBadges}).
 */
import { z } from 'zod';
import type { Lane, LaneCategory, LaneSet, StoredUntil } from './lanes.ts';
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

/**
 * THE LANES A PROJECT'S BOARD READS: the lane set's own lanes, then every Work lane the set does not name (a Work task is
 * stored under its Work lane, which no lane set lists). The one rule the app's plan of reads and the daemon's counts share.
 */
export const lanesOfProject = (laneSet: LaneSet | null): readonly (Lane | WorkLane)[] => {
  const own = laneSet?.lanes ?? [];
  return [...own, ...WORK_LANES.filter(work => own.every(lane => lane.id !== work.id))];
};

const CATEGORY_BY_LANE: Readonly<Record<WorkLaneId, LaneCategory>> = Object.fromEntries(
  WORK_LANES.map(lane => [lane.id, lane.category]),
) as Record<WorkLaneId, LaneCategory>;

/** The category a Work lane is read as. */
export const workLaneCategory = (lane: WorkLaneId): LaneCategory => CATEGORY_BY_LANE[lane];

/** What beside its stage decides a lane: a ferret is on the task, and its proof is live. Two facts, never one for both. */
export interface LaneFacts {
  /** A ferret is assigned now (`assignee`): it splits Ready from Doing. A built task keeps its builder, so this never decides Proving. */
  readonly working: boolean;
  /** A proof is live (`work.proof`: a watch window or a stage run): it splits Built from Proving. */
  readonly proving: boolean;
}

/** No ferret on it and no proof running. */
export const IDLE: LaneFacts = { working: false, proving: false };

/**
 * The lane of a stage. Total over every stage: stalled waits in Ready, and a task that failed, was dropped or was
 * superseded is finished (Done) with a badge that says how.
 */
export const workLaneOf = (stage: CardStage, facts: LaneFacts): WorkLaneId => {
  switch (stage) {
    case 'triage':
      return 'new';
    case 'discovery':
      return 'discovery';
    case 'spec':
    case 'plans':
      return 'spec';
    case 'work':
      return facts.working ? 'doing' : 'ready';
    case 'built':
      return facts.proving ? 'proving' : 'built';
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

/** The stages that end a task WITHOUT it having shipped: whatever waits on it is never freed by it. */
export const UNBUILT_ENDS: ReadonlySet<CardStage> = new Set<CardStage>(['failed', 'dropped', 'superseded']);

/** The stages a make task only reaches once it was built: a make task at one of them is built, whatever its milestones say. */
const BUILT_STAGES: ReadonlySet<CardStage> = new Set<CardStage>(['built', 'proven', 'done']);

/** The stages a task only reaches once its spec was approved (by the owner, or by the lead for a child): approved, whatever the spec record says. */
const APPROVED_STAGES: ReadonlySet<CardStage> = new Set<CardStage>(['plans', 'work', 'built', 'proven', 'done']);

/**
 * The stage a task is really at: a parked or stalled task is where it returns to (`resumeTo`), so a task parked after it was
 * built is still a built one. ONE reading for `specApproved`, `buildRecorded` and `provenRecorded`; a task parked with no
 * place to return to stays parked.
 */
export const effectiveStage = (work: WorkBlock): CardStage =>
  (work.stage === 'parked' || work.stage === 'stalled') && work.resumeTo !== undefined ? work.resumeTo : work.stage;

/** Whether a task's spec is approved: the approval on its spec, or an (effective) stage it only reaches after one. */
export const specApproved = (work: WorkBlock): boolean =>
  work.spec?.approved !== undefined || APPROVED_STAGES.has(effectiveStage(work));

/**
 * Whether a make task's build is recorded: its `builtAt` milestone, or a stage it only reaches after a build (built, proven,
 * done). ONE reading for every event built from it (`shipped`, `released`), so the stage and the milestone never disagree.
 */
export const buildRecorded = (work: WorkBlock): boolean =>
  work.milestones?.builtAt !== undefined || BUILT_STAGES.has(effectiveStage(work));

/** Whether a task's proof is recorded: its `provenAt` milestone, or the proven stage (a parked or stalled task reads where it returns to). */
export const provenRecorded = (work: WorkBlock): boolean =>
  work.milestones?.provenAt !== undefined || effectiveStage(work) === 'proven';

/** Whether a task ended without shipping: a Work task whose stage is failed, dropped or superseded. */
export const endedUnbuilt = (task: { readonly work?: WorkBlock | undefined }): boolean =>
  task.work !== undefined && UNBUILT_ENDS.has(task.work.stage);

/**
 * Whether a Work task no longer holds back what waits on it, decided from its WORK FACTS and never from its display lane
 * (the lane is a view: Built and Proving are shown for a built task whether or not anything shipped).
 *
 * - **make**: `shipped` = a build was recorded (`milestones.builtAt`, or a stage past it: built, proven, done) and the task did not end unbuilt (failed, dropped or
 *   superseded: it will never ship). A task parked after it was built stays shipped. `released` = shipped AND a linked
 *   release is recorded (`released`, the caller's answer from the task's PRs): nothing about the lane says a release happened.
 * - **find-out, act, watch**: nothing is built or released; both are satisfied exactly when the stage is `done`.
 *
 * `undefined` for a task with no `work` block: the caller keeps the legacy lane rule for it. ONE decision, used by the
 * dependency walk, the clash queue and the merge gate alike.
 */
export const workBlockerDone = (
  task: { readonly work?: WorkBlock | undefined },
  until: StoredUntil,
  released: boolean,
): boolean | undefined => {
  const work = task.work;
  if (work === undefined) return undefined;
  if (work.kind !== 'make') return work.stage === 'done';
  const shipped = buildRecorded(work) && !endedUnbuilt(task);
  return until === 'shipped' ? shipped : shipped && released;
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

export const WORK_BADGES = [
  'blocked',
  'dangling',
  'stalled',
  'needs-you',
  'deadline',
  'failed',
  'superseded',
  'dropped',
] as const;
export const WorkBadgeSchema = z.enum(WORK_BADGES);
export type WorkBadge = z.infer<typeof WorkBadgeSchema>;

/** What a task's badges read besides its own stage: the derived blocks and open asks. */
export interface BadgeFacts {
  readonly stage: CardStage | null;
  readonly dropped: boolean;
  readonly hasDeadline: boolean;
  /** Anything holds it back: an open block, an unfinished dependency, an external wait. */
  readonly blocked: boolean;
  /** A block waits on a task that is gone or ended without finishing: it can never be freed by it (`work-blocks.ts`). */
  readonly dangling: boolean;
  /** An open ask on it waits for the owner. */
  readonly asksOwner: boolean;
}

/** The badges a task wears, in `WORK_BADGES` order. A finished task wears no deadline, blocked or needs-you badge. */
export const workBadges = (facts: BadgeFacts): readonly WorkBadge[] => {
  const finished = facts.dropped || (facts.stage !== null && workLaneOf(facts.stage, IDLE) === 'done');
  const wanted: Readonly<Record<WorkBadge, boolean>> = {
    blocked: !finished && facts.blocked,
    dangling: !finished && facts.dangling,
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
 * A Work task's lane, or `undefined` for a task with no `work` block. "Working" is "a ferret is assigned" (`assignee`), "proving"
 * is a live proof on the block (`work.proof`): the lane follows them with the same row write.
 */
export const workLaneOfTask = (task: {
  readonly work?: WorkBlock | undefined;
  readonly assignee: string | null;
}): WorkLaneId | undefined =>
  task.work === undefined
    ? undefined
    : workLaneOf(task.work.stage, { working: task.assignee !== null, proving: task.work.proof !== undefined });

/** The spec version a PR linked NOW is linked under: the stored spec's, none for a task with no spec. */
export const linkedUnder = (work: WorkBlock | undefined): { readonly specVersion?: number } =>
  work?.spec === undefined ? {} : { specVersion: work.spec.version };

/**
 * Whether a PR covers the spec that stands: it was linked under that version (a link made before versions were kept reads as
 * version 1). A PR of an older version stays on the task as history and never builds, checks or proves the version that replaced it.
 */
export const prCoversSpec = (pr: { readonly specVersion?: number | undefined }, work: WorkBlock | undefined): boolean =>
  work?.spec === undefined || (pr.specVersion ?? 1) === work.spec.version;

/** The one place a task's PR links are chosen (see the module): re-exported with the work-lane facts they decide. */
export * from './pr-selection.ts';

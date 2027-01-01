/**
 * THE NINE WORK LANES and the one place a task's lane is decided (`work-model.md` "Board and scheduling").
 *
 * WHY derived: the stage is the one fact a task keeps. Its lane is `workLaneOf(stage, facts)`, written beside it as
 * an index (the `lane` column) so a lane page stays one indexed read, and never edited on its own. There is no other
 * lane: every task has a `work` block, and a board has no lane set of its own to read.
 *
 * Blocked, stalled, failed and the rest are BADGES on a task, never lanes ({@link workBadges}).
 */
import { z } from 'zod';
import type { CardStage } from './work/phases.ts';
import type { WorkBlock } from './work-wire.ts';

/** The semantics the daemon reasons over (counts, the archive, staleness), in the order a task normally travels through them. */
export const LANE_CATEGORIES = ['backlog', 'active', 'shipped', 'verify', 'closed'] as const;
export const LaneCategorySchema = z.enum(LANE_CATEGORIES);
export type LaneCategory = z.infer<typeof LaneCategorySchema>;

/** The two things a dependency could wait for before block kinds, which the Work facts still answer. */
export type StoredUntil = 'shipped' | 'released';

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
 * In board order. The first one reads as its stage does, Triage; its stored id stays `new`. A lane that waits on nobody working (Triage, Ready, Parked) is `backlog`, so the "orphaned" and "stale"
 * checks, which look at active lanes only, never fire on it.
 */
export const WORK_LANES: readonly WorkLane[] = [
  { id: 'new', name: 'Triage', category: 'backlog' },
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
 * How long (in minutes) a lane category's tasks may sit untouched before the board calls them stale, and so how often the board's
 * sweep reminds their ferret. `null` is never: a `verify` lane is the owner's clock and a `closed` one is finished. The ONE place
 * this is said: the board derives staleness from it and the Warden reads when reminders stopped helping from it.
 */
export const STALE_AFTER_MINUTES: Readonly<Record<LaneCategory, number | null>> = {
  backlog: 3 * 24 * 60,
  active: 2 * 60,
  shipped: 3 * 24 * 60,
  verify: null,
  closed: null,
};

/** The stale threshold of a Work lane in milliseconds; `null` when its tasks are never stale. */
export const workLaneStaleAfterMs = (lane: WorkLaneId): number | null => {
  const minutes = STALE_AFTER_MINUTES[workLaneCategory(lane)];
  return minutes === null ? null : minutes * 60_000;
};

/** What a lane reads as to a person: the Work lane's name, or the id itself for one this build does not know. */
export const workLaneName = (id: string): string => WORK_LANES.find(lane => lane.id === id)?.name ?? id;

/** What beside its stage decides a lane: a ferret is on the task, and its proof is live. Two facts, never one for both. */
export interface LaneFacts {
  /** A ferret is assigned now (`assignee`): it splits Ready from Doing. A built task keeps its builder, so this never decides Proving. */
  readonly working: boolean;
  /** A proof is live (`work.proof`: a watch window or a stage run): it splits Built from Proving. */
  readonly proving: boolean;
  /** A round run is on it now (Loops says so): a task at `work` with a run stands under Doing, with or without an assignee. Absent: no run is known. */
  readonly onRounds?: boolean | undefined;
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
      return facts.working || facts.onRounds === true ? 'doing' : 'ready';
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

/**
 * Whether a task has the yes it needs: the approval on its spec, or past its spec one that needs none (it is tiny, stops a harm, or changes nothing),
 * or an old one that nobody triaged and that never had a plan.
 * The stage alone is no yes: a lead may move a task past a plan nobody approved.
 */
export const specApproved = (work: WorkBlock): boolean =>
  work.spec?.approved !== undefined ||
  (APPROVED_STAGES.has(effectiveStage(work)) &&
    (work.triage?.quick === true ||
      (work.triage === undefined && work.spec === undefined) ||
      work.origin?.kind === 'mitigation' ||
      work.kind === 'find-out' ||
      work.kind === 'watch'));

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
export const endedUnbuilt = (task: { readonly work: WorkBlock }): boolean => UNBUILT_ENDS.has(task.work.stage);

/**
 * Whether a Work task no longer holds back what waits on it, decided from its WORK FACTS and never from its display lane
 * (the lane is a view: Built and Proving are shown for a built task whether or not anything shipped).
 *
 * - **make**: `shipped` = a build was recorded (`milestones.builtAt`, or a stage past it: built, proven, done) and the task did not end unbuilt (failed, dropped or
 *   superseded: it will never ship). A task parked after it was built stays shipped. `released` = shipped AND a linked
 *   release is recorded (`released`, the caller's answer from the task's PRs): nothing about the lane says a release happened.
 * - **find-out, act, watch**: nothing is built or released; both are satisfied exactly when the stage is `done`.
 *
 * ONE decision, used by the
 * dependency walk, the clash queue and the merge gate alike.
 */
export const workBlockerDone = (task: { readonly work: WorkBlock }, until: StoredUntil, released: boolean): boolean => {
  const work = task.work;
  if (work.kind !== 'make') return work.stage === 'done';
  const shipped = buildRecorded(work) && !endedUnbuilt(task);
  return until === 'shipped' ? shipped : shipped && released;
};

export const WORK_BADGES = [
  'blocked',
  'dangling',
  'stalled',
  'needs-you',
  'deadline',
  'not-reviewed',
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
  /** There is something on it they have not read: a result nobody told them. It waits for them at any end of the task but a drop. */
  readonly unread?: boolean | undefined;
  /**
   * Built, proven or done with nobody else having looked: `not-reviewed` (a make task no round passed). A quick task wears no such word (owner, 24 Dec 9:47 PM: a task that is tiny IS tiny).
   * Absent when it was reviewed, when it is not built, or when whether it was cannot be told (Loops off, the marks unreadable).
   */
  readonly review?: 'not-reviewed' | undefined;
}

/** The badges a task wears, in `WORK_BADGES` order. A finished task wears no deadline or blocked badge, and needs-you only when it is done and a question on it is open, or for what the owner has not read. */
export const workBadges = (facts: BadgeFacts): readonly WorkBadge[] => {
  const finished = facts.dropped || (facts.stage !== null && workLaneOf(facts.stage, IDLE) === 'done');
  const wanted: Readonly<Record<WorkBadge, boolean>> = {
    blocked: !finished && facts.blocked,
    dangling: !finished && facts.dangling,
    stalled: facts.stage === 'stalled',
    // Done says that its work is over and answers no question of the owner's: one that is open on it waits for them all the same.
    'needs-you':
      !facts.dropped && (facts.unread === true || (facts.asksOwner && (!finished || facts.stage === 'done'))),
    deadline: !finished && facts.hasDeadline,
    'not-reviewed': facts.review === 'not-reviewed',
    failed: facts.stage === 'failed',
    superseded: facts.stage === 'superseded',
    dropped: facts.dropped || facts.stage === 'dropped',
  };
  return WORK_BADGES.filter(badge => wanted[badge]);
};

/**
 * A task's lane. "Working" is "a ferret is assigned" (`assignee`), "proving"
 * is a live proof on the block (`work.proof`): the lane follows them with the same row write.
 */
export const workLaneOfTask = (task: {
  readonly work: WorkBlock;
  readonly assignee: string | null;
  readonly onRounds?: boolean | undefined;
}): WorkLaneId =>
  workLaneOf(task.work.stage, {
    working: task.assignee !== null,
    proving: task.work.proof !== undefined,
    onRounds: task.onRounds,
  });

/** Triaged, moved to its spec, and nobody has written a word of the plan yet. */
export const isPlanOwed = ({ work }: { readonly work: WorkBlock }): boolean =>
  work.stage === 'spec' && work.triage !== undefined && work.spec === undefined;

/**
 * Whether nobody has begun a task that stands in Spec: its plan is owed and no ferret is on it. Its triage put it there, so it waits as one in
 * Triage does: nobody holds it, and its clock is Triage's. Its lane stays Spec.
 */
export const isUnbegun = (task: { readonly work: WorkBlock; readonly assignee: string | null }): boolean =>
  task.assignee === null && isPlanOwed(task);

/** The spec version a PR linked NOW is linked under: the stored spec's, none for a task with no spec. */
export const linkedUnder = (work: WorkBlock): { readonly specVersion?: number } =>
  work.spec === undefined ? {} : { specVersion: work.spec.version };

/**
 * Whether a PR covers the spec that stands: it was linked under that version (a link made before versions were kept reads as
 * version 1). A PR of an older version stays on the task as history and never builds, checks or proves the version that replaced it.
 */
export const prCoversSpec = (pr: { readonly specVersion?: number | undefined }, work: WorkBlock): boolean =>
  work.spec === undefined || (pr.specVersion ?? 1) === work.spec.version;

/**
 * WHAT A MERGE TRAIN SAYS, as `GET /v1/board/work/trains` answers and `fy board trains` reads it (Work 5.0 wiring W3).
 *
 * A train is the set of MERGE GROUPS that merge together in ONE run of CI: groups that are ready, share no file and wait on one
 * another for nothing that rides the same train, up to a size cap in pull requests, so one red run stops one group and not the whole
 * batch. A merge group is the board's own idea of what merges together: the tasks of one merge-gate unit (every task that links a PR
 * and the tasks that ship in it), joined with any other that shares a task. It is NOT a work unit (`work-units.ts`): work units stay the
 * planning grouping (one agent, one branch) and only decide when a unit is too big for one train.
 *
 * Trains are DERIVED on every read from one snapshot of the board and never stored. What is ready, what waits for what and what is
 * stacked on what come from the board's own rules (the merge gate, shipping units, E23's stack resolution and the shared dependency
 * status); the composing rule is `daemon/lib/work/trains.ts`. This file is only the shape a reader and a lead share.
 *
 * Every group the board knows is in exactly one place: on one train, or HELD with the reason it rides none yet.
 */
import { z } from 'zod';
import { BoardProjectIdSchema, CardIdSchema } from './refs.ts';

/** The most pull requests one train carries by default (a group larger than the cap is held, kept whole). */
export const DEFAULT_TRAIN_CAP = 12;

/** `train-1`: the train's place in the order the trains run. It names a position, not a thing that lasts: the next read may number differently. */
const WORK_TRAIN_ID_PATTERN = /^train-[1-9][0-9]{0,3}$/u;
const WorkTrainIdSchema = z.string().regex(WORK_TRAIN_ID_PATTERN);
export type WorkTrainId = z.infer<typeof WorkTrainIdSchema>;

/** `merge-F12`: `merge-` and the id of the group's first task (the lowest number), so the id holds while that task stays in the group. */
const WORK_MERGE_ID_PATTERN = /^merge-[BFIC][1-9][0-9]{0,8}$/u;
const WorkMergeIdSchema = z.string().regex(WORK_MERGE_ID_PATTERN);
export type WorkMergeId = z.infer<typeof WorkMergeIdSchema>;

/** Why a group did not ride an EARLIER train (`train` is that train's number, from 1). */
const WorkTrainBecauseSchema = z.discriminatedUnion('kind', [
  /** It waits for a group that rides that train or a later one: a wait never shares a train with what it waits for. */
  z.strictObject({ kind: z.literal('waits'), on: WorkMergeIdSchema }),
  /** It is stacked on a group that rides a later train: a stack rides WITH its base or after it, never before. */
  z.strictObject({ kind: z.literal('stacked'), on: WorkMergeIdSchema }),
  /** A group of the same project already on that train claims a file this one claims (`path` is the first clashing claim of this group). */
  z.strictObject({ kind: z.literal('clash'), with: WorkMergeIdSchema, path: z.string().min(1) }),
  /** That train already carries as many pull requests as the cap allows. */
  z.strictObject({ kind: z.literal('full'), used: z.number().int().min(1), cap: z.number().int().min(1) }),
]);
export type WorkTrainBecause = z.infer<typeof WorkTrainBecauseSchema>;

const WorkTrainPassedSchema = z.strictObject({
  train: z.number().int().min(1),
  because: WorkTrainBecauseSchema,
});
export type WorkTrainPassed = z.infer<typeof WorkTrainPassedSchema>;

/** One group on a train, with why it is not on an earlier one (empty for a group on the first train). */
const WorkTrainGroupSchema = z.strictObject({
  group: WorkMergeIdSchema,
  /** The project of the group's first task (the clash rule compares claims within a project only). */
  project: BoardProjectIdSchema,
  /** Its tasks, in the order they merge. */
  tasks: z.array(CardIdSchema).min(1),
  /** The pull requests it merges: the whole group or none, and a PR is in exactly one group. */
  prs: z.array(z.string().min(1)),
  passed: z.array(WorkTrainPassedSchema),
});
export type WorkTrainGroup = z.infer<typeof WorkTrainGroupSchema>;

export const WorkTrainSchema = z.strictObject({
  id: WorkTrainIdSchema,
  /** The groups in the order they merge: a group after every group it waits for, and a stacked group after its base. */
  groups: z.array(WorkTrainGroupSchema).min(1),
  /** Every task of the train, in merge order. */
  tasks: z.array(CardIdSchema).min(1),
  /** Every pull request of the train, in merge order. */
  prs: z.array(z.string().min(1)),
  /** Every file the train's groups claim, once each, in path order. */
  files: z.array(z.string().min(1)),
});
export type WorkTrain = z.infer<typeof WorkTrainSchema>;

/** Why a group rides no train yet. */
const WorkTrainHeldSchema = z.discriminatedUnion('kind', [
  /** Tasks of the group that link an open PR are not ready to merge yet (no finished pull request with passing checks, or not being made). */
  z.strictObject({ kind: z.literal('building'), tasks: z.array(CardIdSchema).min(1) }),
  /** A task of the group waits on a task that merging cannot free (the event is not "merged"), or that rides no train: no train ships that. */
  z.strictObject({ kind: z.literal('open-wait'), task: CardIdSchema, on: CardIdSchema }),
  /** The group waits for a group that is itself held. */
  z.strictObject({ kind: z.literal('behind'), on: WorkMergeIdSchema }),
  /** The waits go in a circle: these tasks cannot be put in any order (only the groups ON the circle are named; those behind it are `behind`). */
  z.strictObject({ kind: z.literal('cycle'), tasks: z.array(CardIdSchema).min(1) }),
  /** A work unit (one agent, one branch) or this group carries more pull requests than one train can: it is kept whole and held, to be split. */
  z.strictObject({ kind: z.literal('oversize'), size: z.number().int().min(1), cap: z.number().int().min(1) }),
]);
export type WorkTrainHeld = z.infer<typeof WorkTrainHeldSchema>;

export const WorkTrainHeldGroupSchema = z.strictObject({
  group: WorkMergeIdSchema,
  project: BoardProjectIdSchema,
  tasks: z.array(CardIdSchema).min(1),
  prs: z.array(z.string().min(1)),
  why: WorkTrainHeldSchema,
});
export type WorkTrainHeldGroup = z.infer<typeof WorkTrainHeldGroupSchema>;

export const WorkTrainsReportSchema = z.strictObject({
  /** When the trains were derived (the daemon's clock). */
  at: z.string(),
  /** The most pull requests one train carries. */
  cap: z.number().int().min(1),
  /** In the order they run. */
  trains: z.array(WorkTrainSchema),
  /** The groups that ride no train yet, in order of each group's first task. */
  held: z.array(WorkTrainHeldGroupSchema),
});
export type WorkTrainsReport = z.infer<typeof WorkTrainsReportSchema>;

/** The train named for its place in the order: the one place the id is spelled. */
export const workTrainIdOf = (place: number): WorkTrainId => WorkTrainIdSchema.parse(`train-${place}`);

/** The merge group named for its first task: the one place the id is spelled. */
export const workMergeIdOf = (first: string): WorkMergeId => WorkMergeIdSchema.parse(`merge-${first}`);

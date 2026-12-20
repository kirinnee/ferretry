/**
 * WHAT A MERGE TRAIN SAYS, as `GET /v1/board/work/trains` answers and `fy board trains` reads it (Work 5.0 wiring W3).
 *
 * A train is the set of PULL REQUESTS that merge together in ONE run of CI: PRs the merge gate would pass, that claim no file in
 * common (each claim read with the project that owns it), up to a size cap in pull requests, so one red run stops one PR and not the
 * whole batch. The read is only an ORDERER and BATCHER over the board's own verdicts: it decides nothing the board already decides.
 * What may merge, what a PR waits for and what a merge frees come from the merge gate, the keeper's stack reconciliation, the Work
 * eligibility rule and the Work transition rules (see `docs/work-trains.md`); this file is only the shape a reader and a lead share.
 *
 * A PR is named by the gate's own identity: its repository (lower case) and number, `owner/name#12`, whatever spelling of its URL
 * a task linked. Trains are DERIVED on every read from one snapshot of the board and never stored.
 *
 * Every PR the board offers is in exactly one place: on one train, or HELD with the gate's own reason. When the board holds tasks the
 * daemon cannot read, the read REFUSES: it says which, and carries no train.
 */
import { z } from 'zod';
import { BoardProjectIdSchema, CardIdSchema } from './refs.ts';

/** The most pull requests one train carries by default. */
export const DEFAULT_TRAIN_CAP = 12;

/** `train-1`: the train's place in the order the trains run. It names a position, not a thing that lasts: the next read may number differently. */
const WORK_TRAIN_ID_PATTERN = /^train-[1-9][0-9]{0,3}$/u;
const WorkTrainIdSchema = z.string().regex(WORK_TRAIN_ID_PATTERN);
export type WorkTrainId = z.infer<typeof WorkTrainIdSchema>;

/** `owner/name#12`: the merge gate's identity of a PR, the repository in lower case and the number. */
const WORK_PR_KEY_PATTERN = /^[^\s/#]+\/[^\s/#]+#[1-9][0-9]*$/u;
const WorkPrKeySchema = z.string().regex(WORK_PR_KEY_PATTERN);
export type WorkPrKey = z.infer<typeof WorkPrKeySchema>;

/** One wait the merge gate names: `task` waits on `on` until `until` (the gate's own words). */
const WorkTrainWaitSchema = z.strictObject({
  task: CardIdSchema,
  on: CardIdSchema,
  until: z.string().min(1),
});
export type WorkTrainWait = z.infer<typeof WorkTrainWaitSchema>;

/** The gate's repo-order wait: `task`'s PR waits for its earlier repo's PR `first` (merge that first). */
const WorkTrainRepoWaitSchema = z.strictObject({
  task: CardIdSchema,
  first: z.string().min(1),
});
export type WorkTrainRepoWait = z.infer<typeof WorkTrainRepoWaitSchema>;

/** Why a PR did not ride an EARLIER train (`train` is that train's number, from 1), read after that train was planned. */
const WorkTrainBecauseSchema = z.discriminatedUnion('kind', [
  /** The merge gate still held it: the waits that no merge of that train freed. */
  z.strictObject({
    kind: z.literal('waits'),
    waits: z.array(WorkTrainWaitSchema),
    repoWaits: z.array(WorkTrainRepoWaitSchema),
  }),
  /** A PR on that train claims a file this one claims, in the same project (`path` is the first clashing claim of this PR). */
  z.strictObject({ kind: z.literal('clash'), with: WorkPrKeySchema, path: z.string().min(1) }),
  /** That train already carries as many pull requests as the cap allows. */
  z.strictObject({ kind: z.literal('full'), used: z.number().int().min(1), cap: z.number().int().min(1) }),
]);
export type WorkTrainBecause = z.infer<typeof WorkTrainBecauseSchema>;

const WorkTrainPassedSchema = z.strictObject({
  train: z.number().int().min(1),
  because: WorkTrainBecauseSchema,
});
export type WorkTrainPassed = z.infer<typeof WorkTrainPassedSchema>;

/** One PR on a train, with why it is not on an earlier one (empty for a PR on the first train). */
const WorkTrainPrSchema = z.strictObject({
  pr: WorkPrKeySchema,
  /** The URL as the first task linked it. */
  url: z.string().min(1),
  /** The project of the PR's first task (the clash rule compares each claim with the project that owns it). */
  project: BoardProjectIdSchema,
  /** The shaped tasks that ship in it, in task order. */
  tasks: z.array(CardIdSchema).min(1),
  passed: z.array(WorkTrainPassedSchema),
});
export type WorkTrainPr = z.infer<typeof WorkTrainPrSchema>;

export const WorkTrainSchema = z.strictObject({
  id: WorkTrainIdSchema,
  /** The PRs in the order they merge: each after every PR whose merge frees a wait of its own. */
  prs: z.array(WorkTrainPrSchema).min(1),
  /** Every task of the train, in merge order, once each. */
  tasks: z.array(CardIdSchema).min(1),
  /** Every file the train's PRs claim, once each, in path order. */
  files: z.array(z.string().min(1)),
});
export type WorkTrain = z.infer<typeof WorkTrainSchema>;

/** Why a PR rides no train. */
const WorkTrainHeldSchema = z.discriminatedUnion('kind', [
  /** A shaped task that ships in it is not ready to merge (not being made, a draft, red or unverified checks). */
  z.strictObject({ kind: z.literal('building'), tasks: z.array(CardIdSchema).min(1) }),
  /** The merge gate's own answer: what it waits on that no merge of a train can free. */
  z.strictObject({
    kind: z.literal('waits'),
    waits: z.array(WorkTrainWaitSchema),
    repoWaits: z.array(WorkTrainRepoWaitSchema),
  }),
  /** The work unit (one agent, one branch) the PR belongs to carries more pull requests than the cap: kept whole, held, to be split. */
  z.strictObject({ kind: z.literal('oversize'), size: z.number().int().min(1), cap: z.number().int().min(1) }),
]);
export type WorkTrainHeld = z.infer<typeof WorkTrainHeldSchema>;

export const WorkTrainHeldPrSchema = z.strictObject({
  pr: WorkPrKeySchema,
  url: z.string().min(1),
  project: BoardProjectIdSchema,
  tasks: z.array(CardIdSchema).min(1),
  why: WorkTrainHeldSchema,
});
export type WorkTrainHeldPr = z.infer<typeof WorkTrainHeldPrSchema>;

export const WorkTrainsReportSchema = z.strictObject({
  /** When the trains were derived (the daemon's clock). */
  at: z.string(),
  /** The most pull requests one train carries. */
  cap: z.number().int().min(1),
  /** The tasks the board holds that the daemon could not read. Any of them might link a PR, so while there are any no train is offered. */
  unreadable: z.array(CardIdSchema),
  /** In the order they run. Empty while `unreadable` names a task. */
  trains: z.array(WorkTrainSchema),
  /** The PRs that ride no train yet, in order of each PR's first task. */
  held: z.array(WorkTrainHeldPrSchema),
});
export type WorkTrainsReport = z.infer<typeof WorkTrainsReportSchema>;

/** The train named for its place in the order: the one place the id is spelled. */
export const workTrainIdOf = (place: number): WorkTrainId => WorkTrainIdSchema.parse(`train-${place}`);

/** The gate's identity of a PR: its repository in lower case and its number. */
export const workPrKeyOf = (pr: { readonly repo: string; readonly number: number }): WorkPrKey =>
  WorkPrKeySchema.parse(`${pr.repo.toLowerCase()}#${pr.number}`);

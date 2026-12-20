/**
 * WHAT A MERGE TRAIN SAYS, as `GET /v1/board/work/trains` answers and `fy board trains` reads it (Work 5.0 wiring W3).
 *
 * A train is the set of work units that merge together in ONE run of CI: ready units that share no file and wait on one
 * another for nothing that rides the same train, up to a size cap, so one red run stops one unit and not the whole batch.
 * Trains are DERIVED on every read from the work units (`work-units.ts`) and the board's waits, and are never stored. A task
 * that is in no unit (not shaped yet, parked, finished) is in no train. The composing rule is `daemon/lib/work/trains.ts`; this
 * file is only the shape a reader and a lead share.
 *
 * Every unit the board knows is in exactly one place: in a train, or HELD with the reason it rides none yet.
 */
import { z } from 'zod';
import { BoardProjectIdSchema, CardIdSchema } from './refs.ts';
import { WorkUnitSchema } from './work-units.ts';

/** The id of a unit, as the units contract spells it (one place). */
const WorkUnitIdSchema = WorkUnitSchema.shape.id;

/** The most tasks one train carries by default (a unit larger than the cap rides alone). */
export const DEFAULT_TRAIN_CAP = 12;

/** `train-1`: the train's place in the order the trains run. It names a position, not a thing that lasts: the next read may number differently. */
const WORK_TRAIN_ID_PATTERN = /^train-[1-9][0-9]{0,3}$/u;
const WorkTrainIdSchema = z.string().regex(WORK_TRAIN_ID_PATTERN);
export type WorkTrainId = z.infer<typeof WorkTrainIdSchema>;

/** Why a unit did not ride an EARLIER train (`train` is that train's number, from 1). */
const WorkTrainBecauseSchema = z.discriminatedUnion('kind', [
  /** It waits for a unit that rides that train or a later one: a wait never shares a train with what it waits for. */
  z.strictObject({ kind: z.literal('waits'), on: WorkUnitIdSchema }),
  /** It is stacked on a unit that rides a later train: a stack rides WITH its base or after it, never before. */
  z.strictObject({ kind: z.literal('stacked'), on: WorkUnitIdSchema }),
  /** A unit of the same project already on that train claims a file this one claims (`path` is the first clashing claim of this unit). */
  z.strictObject({ kind: z.literal('clash'), with: WorkUnitIdSchema, path: z.string().min(1) }),
  /** That train already carries as many tasks as the cap allows. */
  z.strictObject({ kind: z.literal('full'), used: z.number().int().min(1), cap: z.number().int().min(1) }),
]);
export type WorkTrainBecause = z.infer<typeof WorkTrainBecauseSchema>;

const WorkTrainPassedSchema = z.strictObject({
  train: z.number().int().min(1),
  because: WorkTrainBecauseSchema,
});
export type WorkTrainPassed = z.infer<typeof WorkTrainPassedSchema>;

/** One unit on a train, with why it is not on an earlier one (empty for a unit on the first train). */
const WorkTrainUnitSchema = z.strictObject({
  unit: WorkUnitIdSchema,
  /** The project the unit belongs to (a unit never spans two; units of two projects never clash). */
  project: BoardProjectIdSchema,
  /** Its tasks in the order they merge (the unit's build order). */
  tasks: z.array(CardIdSchema).min(1),
  passed: z.array(WorkTrainPassedSchema),
});
export type WorkTrainUnit = z.infer<typeof WorkTrainUnitSchema>;

export const WorkTrainSchema = z.strictObject({
  id: WorkTrainIdSchema,
  /** The units in the order they merge: a unit after every unit it waits for or is stacked on. */
  units: z.array(WorkTrainUnitSchema).min(1),
  /** Every task of the train, in merge order. */
  tasks: z.array(CardIdSchema).min(1),
  /** Every file the train's units claim, once each, in path order. */
  files: z.array(z.string().min(1)),
});
export type WorkTrain = z.infer<typeof WorkTrainSchema>;

/** Why a unit rides no train yet. */
const WorkTrainHeldSchema = z.discriminatedUnion('kind', [
  /** Tasks of the unit are not ready to merge yet (no open finished pull request with passing checks). */
  z.strictObject({ kind: z.literal('building'), tasks: z.array(CardIdSchema).min(1) }),
  /** A task of the unit waits on a task that is in no unit and has not finished: shipping it first is no train's job. */
  z.strictObject({ kind: z.literal('open-wait'), task: CardIdSchema, on: CardIdSchema }),
  /** The unit waits for a unit that is itself held. */
  z.strictObject({ kind: z.literal('behind'), on: WorkUnitIdSchema }),
  /** The waits go in a circle (inside the unit or between units): these tasks cannot be put in any order. */
  z.strictObject({ kind: z.literal('cycle'), tasks: z.array(CardIdSchema).min(1) }),
]);
export type WorkTrainHeld = z.infer<typeof WorkTrainHeldSchema>;

export const WorkTrainHeldUnitSchema = z.strictObject({
  unit: WorkUnitIdSchema,
  project: BoardProjectIdSchema,
  tasks: z.array(CardIdSchema).min(1),
  why: WorkTrainHeldSchema,
});
export type WorkTrainHeldUnit = z.infer<typeof WorkTrainHeldUnitSchema>;

export const WorkTrainsReportSchema = z.strictObject({
  /** When the trains were derived (the daemon's clock). */
  at: z.string(),
  /** The most tasks one train carries. */
  cap: z.number().int().min(1),
  /** In the order they run. */
  trains: z.array(WorkTrainSchema),
  /** The units that ride no train yet, in order of each unit's first task. */
  held: z.array(WorkTrainHeldUnitSchema),
});
export type WorkTrainsReport = z.infer<typeof WorkTrainsReportSchema>;

/** The train named for its place in the order: the one place the id is spelled. */
export const workTrainIdOf = (place: number): WorkTrainId => WorkTrainIdSchema.parse(`train-${place}`);

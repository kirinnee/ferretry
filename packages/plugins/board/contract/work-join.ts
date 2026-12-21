/**
 * A shaped intent's proposed place in the work graph (W4, owner rule !A952).
 * This is a preview, never permission to start, supersede or stop work. Applying a shown report is a later act.
 * Units use W2's published shape; train positions name W3's derived trains without storing another train graph.
 */
import { z } from 'zod';
import { BoardInstantSchema, CardIdSchema, MachineIdSchema } from './refs.ts';
import { WorkUnitSchema } from './work-units.ts';
import { WorkTrainSchema } from './work-trains.ts';

const WorkUnitIdSchema = WorkUnitSchema.shape.id;
const WorkTrainIdSchema = WorkTrainSchema.shape.id;
const WorkTrainPrSchema = WorkTrainSchema.shape.prs.element;

const WorkJoinWaitSchema = z.strictObject({
  task: CardIdSchema,
  on: CardIdSchema,
  /** `hold` is a recorded Work hold (a fan-out, a mitigation or a scoping task the holder waits to finish): never a stored edge. */
  reason: z.enum(['dependency', 'file', 'hold']),
  /** The machine of the task waited on, when it is not this one: the full identity of a remote wait. */
  machineId: MachineIdSchema.optional(),
  /** The wait can never be freed (its task is missing, dropped, superseded or failed): held for ever until a person removes it. Absent: held. */
  dangling: z.literal(true).optional(),
});

const WorkJoinClashSchema = z.strictObject({
  task: CardIdSchema,
  on: CardIdSchema,
  ours: z.string().min(1),
  theirs: z.string().min(1),
});

const WorkJoinInvalidationSchema = z.strictObject({
  unit: WorkUnitIdSchema,
  task: CardIdSchema,
  by: CardIdSchema,
  reason: z.string().trim().min(1),
  source: z.enum(['spec', 'lead', 'owner']),
  /** An invalidated unit with any running step needs the owner's yes; reading this never stops it. */
  running: z.boolean(),
});
export type WorkJoinInvalidation = z.infer<typeof WorkJoinInvalidationSchema>;

/** The caller explicitly proposes which goal replaces which task; file overlap alone never means supersession. */
const WorkJoinReplacementSchema = z.strictObject({
  task: CardIdSchema,
  by: CardIdSchema,
  reason: z.string().trim().min(1),
  source: z.enum(['spec', 'lead', 'owner']),
});
export type WorkJoinReplacement = z.infer<typeof WorkJoinReplacementSchema>;

const WorkJoinTrainMoveSchema = z.strictObject({
  pr: WorkTrainPrSchema.shape.pr,
  url: WorkTrainPrSchema.shape.url,
  /** null means no train (new, blocked, unready or removed). */
  before: WorkTrainIdSchema.nullable(),
  after: WorkTrainIdSchema.nullable(),
});
export type WorkJoinTrainMove = z.infer<typeof WorkJoinTrainMoveSchema>;

const WorkJoinImpactSchema = z.strictObject({
  intent: CardIdSchema,
  /** No graph changes are proposed if any member is missing or still unshaped. */
  refused: z.array(
    z.strictObject({
      task: CardIdSchema,
      reason: z.enum(['missing', 'unshaped', 'finished', 'unreadable', 'cycle', 'refused']),
      message: z.string().min(1).optional(),
    }),
  ),
  /** Units containing the intent's tasks after joining; existing members can be coupled into these by W2. */
  units: z.array(WorkUnitSchema),
  invalidations: z.array(WorkJoinInvalidationSchema),
  /** New waits across the intent boundary, both directions. Existing graph edges are not repeated. */
  waits: z.array(WorkJoinWaitSchema),
  clashes: z.array(WorkJoinClashSchema),
  trains: z.array(WorkJoinTrainMoveSchema),
  /** The strongest yes needed to apply the preview. This read grants neither. */
  approval: z.enum(['lead', 'owner']),
});
export type WorkJoinImpact = z.infer<typeof WorkJoinImpactSchema>;

export const WorkJoinReportSchema = WorkJoinImpactSchema.extend({ at: BoardInstantSchema });
export type WorkJoinReport = z.infer<typeof WorkJoinReportSchema>;

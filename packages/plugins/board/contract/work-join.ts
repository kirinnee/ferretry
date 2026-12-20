/**
 * A shaped intent's proposed place in the work graph (W4, owner rule !A952).
 * This is a preview, never permission to start, supersede or stop work. Applying a shown report is a later act.
 * Units use W2's published shape; train positions name W3's derived trains without storing another train graph.
 */
import { z } from 'zod';
import { BoardInstantSchema, CardIdSchema } from './refs.ts';
import { WorkUnitSchema } from './work-units.ts';

const WorkUnitIdSchema = WorkUnitSchema.shape.id;

export const WorkJoinWaitSchema = z.strictObject({
  task: CardIdSchema,
  on: CardIdSchema,
  reason: z.enum(['dependency', 'file']),
});
export type WorkJoinWait = z.infer<typeof WorkJoinWaitSchema>;

export const WorkJoinClashSchema = z.strictObject({
  task: CardIdSchema,
  on: CardIdSchema,
  ours: z.string().min(1),
  theirs: z.string().min(1),
});

export const WorkJoinInvalidationSchema = z.strictObject({
  unit: WorkUnitIdSchema,
  task: CardIdSchema,
  by: CardIdSchema,
  reason: z.string().trim().min(1),
  source: z.enum(['spec', 'lead', 'owner']),
  /** A running victim needs the owner's yes; merely reading this never stops it. */
  running: z.boolean(),
});
export type WorkJoinInvalidation = z.infer<typeof WorkJoinInvalidationSchema>;

/** The caller explicitly proposes which goal replaces which task; file overlap alone never means supersession. */
export const WorkJoinReplacementSchema = z.strictObject({
  task: CardIdSchema,
  by: CardIdSchema,
  reason: z.string().trim().min(1),
  source: z.enum(['spec', 'lead', 'owner']),
});
export type WorkJoinReplacement = z.infer<typeof WorkJoinReplacementSchema>;

export const WorkJoinTrainMoveSchema = z.strictObject({
  unit: WorkUnitIdSchema,
  /** null means no train (new, blocked, unready or removed). */
  before: z.string().min(1).nullable(),
  after: z.string().min(1).nullable(),
});
export type WorkJoinTrainMove = z.infer<typeof WorkJoinTrainMoveSchema>;

export const WorkJoinImpactSchema = z.strictObject({
  intent: CardIdSchema,
  /** No graph changes are proposed if any member is missing or still unshaped. */
  refused: z.array(z.strictObject({ task: CardIdSchema, reason: z.enum(['missing', 'unshaped']) })),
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

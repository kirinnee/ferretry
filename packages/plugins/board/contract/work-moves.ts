/**
 * THE TWO WORK WRITES ON THE WIRE (Work wiring E2): `POST /v1/board/tasks/:taskId/triage` writes a triage record, and
 * `POST /v1/board/tasks/:taskId/stage` moves the task to another stage. Both answer the task, as every write does.
 *
 * The request holds only what a CALLER knows. Everything the rules need beyond it (the discovery facts, whether the spec
 * splits, the stage the task left) is read from the stored task by the daemon, never taken from the body: a caller cannot
 * claim discovery ended, only record how it ended.
 */
import { z } from 'zod';
import { CardResponseSchema } from './wire.ts';
import { CardRefSchema } from './refs.ts';
import { WorkReasonSchema } from './work-events.ts';
import { AssumptionSchema, DiscoveryOutcomeSchema, MAX_ASSUMPTIONS } from './work/discovery.ts';
import { CardStageSchema } from './work/phases.ts';
import { TRIAGE_ROUTES, TriageRecordSchema } from './work/triage.ts';

/** `fy task triage`: the record, whole. The six clarity answers are fixed questions, so a record is never half-given. */
export const WorkTriageRequestSchema = z.strictObject({ triage: TriageRecordSchema });
export type WorkTriageRequest = z.infer<typeof WorkTriageRequestSchema>;
export type WorkTriageRequestInput = z.input<typeof WorkTriageRequestSchema>;

/**
 * What discovery found, recorded on the task while it stands in `discovery`: assumptions it settled (by their text) and
 * ones it added, and how it ended. At least one of the three. `clear` is refused while a blocking assumption is open.
 */
export const WorkDiscoveryRecordSchema = z
  .strictObject({
    outcome: DiscoveryOutcomeSchema.optional(),
    settle: z.array(z.string().min(1)).max(MAX_ASSUMPTIONS).default([]),
    add: z.array(AssumptionSchema).max(MAX_ASSUMPTIONS).default([]),
  })
  .refine(record => record.outcome !== undefined || record.settle.length > 0 || record.add.length > 0, {
    message: 'a discovery record names an outcome, an assumption it settled, or an assumption it found',
  });
export type WorkDiscoveryRecord = z.infer<typeof WorkDiscoveryRecordSchema>;

/**
 * `fy task stage`: the stage to move to, why, and (while in discovery) what discovery found. The same stage with a
 * `discovery` record writes the record and moves nothing: that is how a fanned-out discovery stays where it is.
 */
export const WorkStageRequestSchema = z.strictObject({
  stage: CardStageSchema,
  reason: WorkReasonSchema.optional(),
  discovery: WorkDiscoveryRecordSchema.optional(),
});
export type WorkStageRequest = z.infer<typeof WorkStageRequestSchema>;
export type WorkStageRequestInput = z.input<typeof WorkStageRequestSchema>;

/** The task after the write, with what triage did beside it: the route it gave and the tasks it made for that route. */
export const WorkMoveResponseSchema = CardResponseSchema.extend({
  route: z.enum(TRIAGE_ROUTES).optional(),
  made: z.array(CardRefSchema).default([]),
});
export type WorkMoveResponse = z.infer<typeof WorkMoveResponseSchema>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The daemon's own shape as it goes on the wire: the task under `task`, like every other answer (see `wire-keys.ts`). */
export const workWire = (answer: WorkMoveResponse): unknown => {
  const { card, ...rest } = answer;
  return { ...rest, task: card };
};

/** A reader of our own answer: the task under either spelling, then the schema. */
export const readWorkMove = (raw: unknown): WorkMoveResponse => {
  if (!isRecord(raw) || !('task' in raw) || 'card' in raw) return WorkMoveResponseSchema.parse(raw);
  const { task, ...rest } = raw;
  return WorkMoveResponseSchema.parse({ ...rest, card: task });
};

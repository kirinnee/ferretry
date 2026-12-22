/**
 * THE TWO HISTORY EVENTS A WORK TASK ADDS (Work wiring E2): `triaged` (a triage record was written) and `staged` (the
 * task moved from one stage to another). The union they join is closed and lives in `wire.ts`; these are only the fields,
 * so the union and the wording (`history.ts`) read one definition.
 *
 * WHY not the existing `moved` event: `moved` is a LANE move and refuses a move that changes no lane, but a Work task's
 * lane is derived from its stage, and two stages share a lane (spec and plans, done and dropped), so a stage move can leave
 * the lane where it was and must still be recorded.
 */
import { NonNegativeIntegerSchema, PositiveIntegerSchema } from '@ferretry/std';
import { z } from 'zod';
import { APPROVERS } from './work/approval.ts';
import { WorkLaneIdSchema } from './work-lanes.ts';
import { RiskLevelSchema, WorkKindSchema, WorkSizeSchema } from './work/kinds.ts';
import { CardStageSchema } from './work/phases.ts';
import { TRIAGE_ROUTES } from './work/triage.ts';

/** The words a stage move or a discovery record carries to explain itself. */
export const WORK_REASON_MAX = 2 * 1024;
export const WorkReasonSchema = z.string().trim().min(1).max(WORK_REASON_MAX);

export const TRIAGED_EVENT_FIELDS = {
  kind: WorkKindSchema,
  size: WorkSizeSchema,
  risk: RiskLevelSchema,
  /** Where triage said the task goes next (`routeAfterTriage`). */
  route: z.enum(TRIAGE_ROUTES),
  /** The tasks triage made for the route: the mitigation of an emergency, the scoping find-out of a vague task. */
  made: z.array(z.string().min(1)).max(2),
  /** The Work lane the task stands in after it (derived from the stage), so the history can say where it landed. */
  lane: WorkLaneIdSchema,
};

export const STAGED_EVENT_FIELDS = {
  /** `null` for the first stage a task with no `work` block was given. */
  from: CardStageSchema.nullable(),
  to: CardStageSchema,
  reason: WorkReasonSchema.nullable(),
  /** The Work lane the task stands in after the move. */
  lane: WorkLaneIdSchema,
};

/** A spec was written (a new version). The text is on the task (`work.spec`); the history keeps the version, its size and who the model said approves. */
export const SPEC_WRITTEN_EVENT_FIELDS = {
  version: PositiveIntegerSchema,
  bytes: NonNegativeIntegerSchema,
  approver: z.enum(APPROVERS),
};

/** A spec got its yes: from the owner, from the lead, or from the rule that says it needs none (`none`). */
export const SPEC_APPROVED_EVENT_FIELDS = {
  version: PositiveIntegerSchema,
  via: z.enum(APPROVERS),
  by: z.string().min(1).optional(),
};

/**
 * A change of mind: the approved spec was replaced by the next version, its approval void. `stopped` are the tasks with a ferret
 * to stop at the end of the round and `retriage` the unfinished descendants the lead lists as keep, move or drop.
 */
export const SUPERSEDED_EVENT_FIELDS = {
  fromVersion: PositiveIntegerSchema,
  toVersion: PositiveIntegerSchema,
  /** The stage the task stood at when the owner changed his mind. */
  from: CardStageSchema,
  words: WorkReasonSchema,
  stopped: z.array(z.string().min(1)).max(500),
  retriage: z.array(z.string().min(1)).max(500),
  /** The Work lane the task stands in after it (the spec stage's). */
  lane: WorkLaneIdSchema,
};

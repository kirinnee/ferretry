/**
 * THE `work` BLOCK a task may carry (Work 5.0, wiring E1): what the task model (`work/`) decides, stored with the task.
 *
 * WHY one optional block: a task stored before it existed has none and reads as an unmarked Work task (`work-lanes.ts`), so
 * no migration is written and the preview's data is never touched. Every field inside it is optional for the same
 * reason: each later piece (triage, spec, approval, priority) adds its own and none of them is needed to read the rest.
 *
 * The block holds facts only. The lane is derived from `stage` (`workLaneOf`), the topic of a child from its top task,
 * and "blocked" from the blocks: none of them is stored twice.
 */
import { z } from 'zod';
import { BoardInstantSchema, AskRefSchema, FerretRefSchema } from './refs.ts';
import { DiscoveryOutcomeSchema, TrackedAssumptionSchema } from './work/discovery.ts';
import { WorkKindSchema } from './work/kinds.ts';
import { CardPhaseSchema, CardStageSchema } from './work/phases.ts';
import { TriageRecordSchema } from './work/triage.ts';
import { PositiveIntegerSchema } from '@ferretry/std';

/** The most bytes of a stored spec (Markdown). Every older version is a history event, not kept here. */
export const MAX_WORK_SPEC_BYTES = 32 * 1024;
export const MAX_WORK_ASSUMPTIONS = 64;

export const WORK_PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const;
export const WorkPrioritySchema = z.enum(WORK_PRIORITIES);
export type WorkPriority = z.infer<typeof WorkPrioritySchema>;

/** Who said yes to a spec: the owner, the lead, or `none` (it needed no yes; the rule that said so is in the history). */
export const WORK_APPROVERS = ['owner', 'lead', 'none'] as const;

export const WorkApprovalSchema = z
  .strictObject({
    via: z.enum(WORK_APPROVERS),
    at: BoardInstantSchema,
    /** `owner`, or the ferret that approved. Absent when `via` is `none`. */
    by: FerretRefSchema.optional(),
  })
  .superRefine((approval, context) => {
    if (approval.via !== 'none' && approval.by === undefined) {
      context.addIssue({ code: 'custom', message: `an approval by the ${approval.via} says who`, path: ['by'] });
    }
  });
export type WorkApproval = z.infer<typeof WorkApprovalSchema>;

const specBytes = (markdown: string): number => new TextEncoder().encode(markdown).length;

/** The current spec: its version number, its Markdown, and the yes it holds, if it has one. */
export const WorkSpecSchema = z.strictObject({
  version: PositiveIntegerSchema,
  markdown: z.string().refine(markdown => specBytes(markdown) <= MAX_WORK_SPEC_BYTES, {
    message: `a spec is at most ${MAX_WORK_SPEC_BYTES} bytes`,
  }),
  approved: WorkApprovalSchema.optional(),
});
export type WorkSpec = z.infer<typeof WorkSpecSchema>;

/** Where discovery stands: how it ended (`null` while it runs) and the FULL tracked assumption list, triage's included. */
export const WorkDiscoverySchema = z.strictObject({
  outcome: DiscoveryOutcomeSchema.nullable(),
  assumptions: z.array(TrackedAssumptionSchema).max(MAX_WORK_ASSUMPTIONS),
});
export type WorkDiscovery = z.infer<typeof WorkDiscoverySchema>;

export const WorkMilestonesSchema = z.strictObject({
  builtAt: BoardInstantSchema.optional(),
  provenAt: BoardInstantSchema.optional(),
});
export type WorkMilestones = z.infer<typeof WorkMilestonesSchema>;

export const WorkBlockSchema = z.strictObject({
  kind: WorkKindSchema,
  stage: CardStageSchema,
  /** The stage a parked or stalled task returns to. */
  resumeTo: CardPhaseSchema.optional(),
  triage: TriageRecordSchema.optional(),
  discovery: WorkDiscoverySchema.optional(),
  spec: WorkSpecSchema.optional(),
  priority: WorkPrioritySchema.optional(),
  /** Marks the task an emergency: it may pause one lower running task to take its slot. */
  emergency: z.boolean().optional(),
  deadline: BoardInstantSchema.optional(),
  /**
   * The agenda item this task belongs to. Stored on a TOP-LEVEL task only: a child reads its top task's (`effectiveTopic`),
   * so moving a topic is one write and a child can never name a different one. A value on a child is ignored.
   */
  topic: AskRefSchema.optional(),
  milestones: WorkMilestonesSchema.optional(),
});
export type WorkBlock = z.infer<typeof WorkBlockSchema>;

/** The text a topic is indexed under (the `topic` column): `<ferret>/<ask id>`, the ask's own key. */
export const topicKey = (topic: { readonly ferret: string; readonly id: string }): string =>
  `${topic.ferret}/${topic.id}`;

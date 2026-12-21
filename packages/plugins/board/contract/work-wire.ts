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
import { DiscoveryOutcomeSchema, TrackedAssumptionsSchema } from './work/discovery.ts';
import { WorkCardIdSchema, WorkKindSchema } from './work/kinds.ts';
import { CardPhaseSchema, CardStageSchema } from './work/phases.ts';
import { TriageRecordSchema } from './work/triage.ts';
import { NonNegativeIntegerSchema, PositiveIntegerSchema } from '@ferretry/std';

/** The most bytes of a stored spec (Markdown). Every older version is a history event, not kept here. */
export const MAX_WORK_SPEC_BYTES = 32 * 1024;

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

/** The bytes of a spec's text, as it is stored. */
export const specBytes = (markdown: string): number => new TextEncoder().encode(markdown).length;

/** The sentence for spec text with a lone surrogate: stored and read back it would change (to U+FFFD), so it is refused. */
export const ILL_FORMED_SPEC =
  'a spec is Markdown text with no unpaired surrogate characters (ill-formed Unicode): fix or remove them';

/**
 * The current spec: its version number, its size and the yes it holds, if it has one. `markdown` is the TEXT, and only a
 * point read of one task carries it: the task row, a page, a lane, a ferret's tasks and a child read hold just this summary
 * (the text lives in its own table keyed by the task id), so a page of tasks never grows with their specs. A write that
 * changes the spec carries the new text; `bytes` is then its size.
 */
export const WorkSpecSchema = z
  .strictObject({
    version: PositiveIntegerSchema,
    bytes: NonNegativeIntegerSchema.max(MAX_WORK_SPEC_BYTES),
    markdown: z.string().optional(),
    approved: WorkApprovalSchema.optional(),
    /**
     * This version moved a bound the approved one had (a find-out's `Bound`), or follows a discovery that ended at its bound: a CROSSED
     * bound, which is the owner's whatever the idea. Recorded with the version so the write, the yes and the ask all read one fact.
     */
    boundCrossed: z.literal(true).optional(),
  })
  .superRefine((spec, context) => {
    if (spec.markdown !== undefined && !spec.markdown.isWellFormed())
      context.addIssue({ code: 'custom', message: ILL_FORMED_SPEC, path: ['markdown'] });
    if (spec.markdown !== undefined && specBytes(spec.markdown) !== spec.bytes)
      context.addIssue({ code: 'custom', message: 'a spec names the size of its own text', path: ['bytes'] });
  });
export type WorkSpec = z.infer<typeof WorkSpecSchema>;

/** A spec with its text, `bytes` filled in: what a writer hands the store. */
export const workSpecOf = (spec: {
  readonly version: number;
  readonly markdown: string;
  readonly approved?: WorkApproval | undefined;
  readonly boundCrossed?: true | undefined;
}): WorkSpec => ({
  version: spec.version,
  bytes: specBytes(spec.markdown),
  markdown: spec.markdown,
  ...(spec.approved === undefined ? {} : { approved: spec.approved }),
  ...(spec.boundCrossed === undefined ? {} : { boundCrossed: true as const }),
});

/** What a task shows of its spec without the text. */
export type WorkSpecSummary = Omit<WorkSpec, 'markdown'>;

/** Where discovery stands: how it ended (`null` while it runs) and the FULL tracked assumption list, triage's included. */
export const WorkDiscoverySchema = z.strictObject({
  outcome: DiscoveryOutcomeSchema.nullable(),
  assumptions: TrackedAssumptionsSchema,
});
export type WorkDiscovery = z.infer<typeof WorkDiscoverySchema>;

/** A build or a proof a superseded spec version had: kept as history, and no longer what the task stands on. */
export const EarlierMilestoneSchema = z.strictObject({
  version: PositiveIntegerSchema,
  builtAt: BoardInstantSchema.optional(),
  provenAt: BoardInstantSchema.optional(),
});
export const MAX_EARLIER_MILESTONES = 20;

/**
 * The milestones of the spec version that STANDS: `builtAt` and `provenAt` are facts about it alone. A change of mind moves what
 * the old version had into `earlier` (history, with its version), so a superseding spec is never built or proven by the old one's work.
 */
export const WorkMilestonesSchema = z.strictObject({
  builtAt: BoardInstantSchema.optional(),
  provenAt: BoardInstantSchema.optional(),
  earlier: z.array(EarlierMilestoneSchema).max(MAX_EARLIER_MILESTONES).optional(),
});
export type WorkMilestones = z.infer<typeof WorkMilestonesSchema>;

/**
 * A live proof: the watch window or stage run that is proving a built task right now. Present from the instant proof starts
 * to the instant it ends. It is the ONE fact that puts a task in Proving; an assignee (who built it) never does.
 */
export const WorkProofSchema = z.strictObject({ via: z.enum(['watch', 'stage-run']), since: BoardInstantSchema });
export type WorkProof = z.infer<typeof WorkProofSchema>;

/** Why a task a triage route made exists: the kind of route and the task it was made for. */
export const WorkOriginSchema = z.strictObject({ kind: z.enum(['mitigation', 'scoping']), of: WorkCardIdSchema });
export type WorkOrigin = z.infer<typeof WorkOriginSchema>;

export const WorkBlockSchema = z
  .strictObject({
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
    /**
     * Why the task exists, when a triage route made it: a mitigation child names the task whose emergency it stops, a scoping
     * child the vague task it scopes. It is stored once, at birth, and no later write changes it: it is how a task made for
     * `mitigate-first` is told from one a person made (its own triage keeps its emergency and makes no mitigation of its
     * own), and the fact the PARENT's hold is read from: the parent leaves triage only when its mitigation is done, and
     * reaches spec only when its scoping child is done, whatever dependency edges say.
     */
    origin: WorkOriginSchema.optional(),
    /**
     * The tasks this task's triage route made for it (its mitigation or its scoping find-out), stored on the PARENT by the
     * same write that made them. The holds on the parent are read from THESE ids (a child whose `origin.of` names the parent),
     * never from the child's `parent` pointer or an edge: reparenting or un-depending a child cannot release its parent.
     * Absent when triage made nothing; written afresh by each triage.
     */
    made: z.array(WorkCardIdSchema).max(4).optional(),
    deadline: BoardInstantSchema.optional(),
    /**
     * The agenda item this task belongs to. Stored on a TOP-LEVEL task only: a child reads its top task's (`effectiveTopic`),
     * so moving a topic is one write and a child can never name a different one. The store clears a value written on a child
     * (and when a task is put under another), so it never reads back.
     */
    topic: AskRefSchema.optional(),
    milestones: WorkMilestonesSchema.optional(),
    /**
     * When a quick task's helper signalled done while a pull request of it was still open. The Board records it so that done is
     * not lost: the merge (or the close) of the LAST open PR then finishes the task (work/quick-path `quickDoneOwed`). Written only
     * by the Board's own signal-done on a quick task; never by a person or a ferret.
     */
    doneSignalledAt: BoardInstantSchema.optional(),
    /** The live proof of a built task; absent while none runs (and on every task not yet built). */
    proof: WorkProofSchema.optional(),
    /**
     * How many times the scheduler has handed this task to a ferret (including continuations). Older rows use it as the
     * initial request generation and launch count; new writes keep those independent below.
     */
    starts: NonNegativeIntegerSchema.optional(),
    /** Request generation is independent of real helper launches (a failed reservation is retired without spending the cap). */
    startGeneration: NonNegativeIntegerSchema.optional(),
    /** Successful helper launches, used by the existing replacement cap; continuations and retired reservations add none. */
    launches: NonNegativeIntegerSchema.optional(),
    /** Durable hand-over intent, including attempts made while Conversation is unavailable. */
    delivery: z
      .object({
        key: z.string(),
        ferret: z.string(),
        message: z.string(),
        retries: NonNegativeIntegerSchema,
        abandoned: z.literal(true).optional(),
        attemptedAt: BoardInstantSchema,
      })
      .optional(),
  })
  .superRefine((work, context) => {
    if (work.proof !== undefined && work.stage !== 'built')
      context.addIssue({ code: 'custom', message: 'a proof is live only on a built task', path: ['proof'] });
  });
export type WorkBlock = z.infer<typeof WorkBlockSchema>;

/** The text a topic is indexed under (the `topic` column): `<ferret>/<ask id>`, the ask's own key. */
export const topicKey = (topic: { readonly ferret: string; readonly id: string }): string =>
  `${topic.ferret}/${topic.id}`;

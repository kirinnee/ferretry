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
import { CARD_PHASES, CardPhaseSchema, CardStageSchema } from './work/phases.ts';
import { TriageRecordSchema, TriageRiskSchema } from './work/triage.ts';
import { RoundTripKeySchema, TRIPS_KEPT, WorkOwnerHoldSchema } from './work-round.ts';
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

/** The most letters of the one line that says what a next task of a Discovery changes. */
export const MAX_NEXT_CHANGE = 300;

/**
 * Where a task comes from. `mitigation` and `scoping`: a triage route made it for the task `of`, which waits for it. `part`: a sub-task that was triaged
 * with `of`, by its lead. `discovery`: a next task of the Discovery `of`, with the one line that says what it changes and the risk the wish's triage named;
 * neither of the last two holds anything.
 */
export const WorkOriginSchema = z.strictObject({
  kind: z.enum(['mitigation', 'scoping', 'part', 'discovery']),
  of: WorkCardIdSchema,
  change: z.string().min(1).max(MAX_NEXT_CHANGE).optional(),
  risk: TriageRiskSchema.optional(),
});
export type WorkOrigin = z.infer<typeof WorkOriginSchema>;

/** The most letters of an answer: it is read whole on the page of every task that came out of the Discovery. */
export const MAX_ANSWER_LENGTH = 12_000;
/** The most next tasks of one Discovery, and the most Discoveries made for one task on its way. */
export const MAX_NEXT_TASKS = 20;
export const MAX_ASKED_DISCOVERIES = 8;
/** The most answers kept beside the one a person said yes to. */
const MAX_LATER_ANSWERS = 5;

const AnswerTextSchema = z.string().trim().min(1).max(MAX_ANSWER_LENGTH);
/** One answer (Markdown), when it was written and who wrote it: `owner`, or the ferret. */
const AnswerShape = { text: AnswerTextSchema, at: BoardInstantSchema, by: FerretRefSchema } as const;
/**
 * What a Discovery found. A better text takes the place of the one before (which stays in the history), but not when a person's yes to its design ended the
 * Discovery: then the first text stands and what came after it is in `later`, oldest first.
 */
export const WorkAnswerSchema = z.strictObject({
  ...AnswerShape,
  later: z.array(z.strictObject(AnswerShape)).max(MAX_LATER_ANSWERS).optional(),
});
export type WorkAnswer = z.infer<typeof WorkAnswerSchema>;

/** What a dispatcher intent does: launch a helper, hand a unit's next step to its idle agent, hand a parent to its lead, or stop what a failed task still holds. */
export const WorkIntentKindSchema = z.enum(['start', 'continue', 'lead', 'stop']);
export type WorkIntentKind = z.infer<typeof WorkIntentKindSchema>;

/** The fact a refusal waits on: it is read as a wait that takes no place until THAT fact changes (or the config digest moves). */
export const WorkRefusalCodeSchema = z.enum(['no-lead', 'no-folder', 'no-authority', 'start-refused']);
export type WorkRefusalCode = z.infer<typeof WorkRefusalCodeSchema>;

/** How an intent ended. A terminal outcome is never reopened: the next intent has the next id. */
export const WorkIntentOutcomeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('done') }),
  z.strictObject({ kind: z.literal('cancelled'), why: z.string().min(1) }),
  z.strictObject({ kind: z.literal('gave-up'), why: z.string().min(1) }),
  /** `after` is the seq of the last history event when the refusal was written: a later move by a person clears it. */
  z.strictObject({
    kind: z.literal('refused'),
    code: WorkRefusalCodeSchema,
    why: z.string().min(1),
    after: NonNegativeIntegerSchema,
  }),
]);
export type WorkIntentOutcome = z.infer<typeof WorkIntentOutcomeSchema>;

/**
 * ONE durable per-task intent: what the dispatcher has decided to do, committed in the planner's own revision-guarded write (or the
 * deadline sweep's fail), against the config it read. `key` is the one identity of every effect it makes (the start's request id, the
 * hand-over's send id); `ferret` is the carrier, lead or holder it concerns; `attempt` and `nextAt` only pace the reconciler (the
 * Mailbox owns a send's own attempts). No other row names an effect.
 */
export const WorkIntentSchema = z.strictObject({
  id: NonNegativeIntegerSchema,
  kind: WorkIntentKindSchema,
  key: z.string().min(1),
  ferret: z.string().min(1).optional(),
  /** The digest of the work config (the switch and the caps) the decision read: a moved digest cancels the intent. */
  config: z.string().min(1),
  attempt: NonNegativeIntegerSchema,
  nextAt: BoardInstantSchema.optional(),
  outcome: WorkIntentOutcomeSchema.optional(),
});
export type WorkIntent = z.infer<typeof WorkIntentSchema>;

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
    /** On a Discovery: what it found. Every task that came out of it reads it from here, never a copy. */
    answer: WorkAnswerSchema.optional(),
    /** On a Discovery: the tasks that came out of it, in order, whatever became of them. Each names it as its `origin`; none is held by it. */
    next: z.array(WorkCardIdSchema).max(MAX_NEXT_TASKS).optional(),
    /** The Discoveries made for this task while it was under way (`fy task unknown`); it waits for each through its `dependsOn`. */
    asks: z.array(WorkCardIdSchema).max(MAX_ASKED_DISCOVERIES).optional(),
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
    /** Successful hand-outs of the task to a ferret the scheduler chose (a helper launch or a lead taking it), the one count behind the replacement cap (a continuation, a refused or cancelled start adds none). */
    launches: NonNegativeIntegerSchema.optional(),
    /**
     * The helpers the scheduler launched for this task that may still be live, as `{key, ferret}` pairs (the start key that launched the ferret),
     * recorded in the step that launched each one and dropped once the ferret is gone. It is the board's own durable proof of what it launched,
     * so the orphan sweep never depends on a reservation Ferrets has kept only seven days, and an open start owns only the ferret of ITS key.
     */
    helpers: z
      .array(z.object({ key: z.string().min(1), ferret: z.string().min(1) }).strict())
      .max(16)
      .optional(),
    /**
     * The dispatcher's ONE durable intent for this task: the latest it wrote. Open while it has no `outcome`. Written only by the
     * planner (in its revision-guarded chain) and the deadline sweep, and closed only by the reconciler; see {@link WorkIntentSchema}.
     */
    /**
     * Set by a breaker trip: the rounds stopped this task and only the OWNER's disposition lets it go back to work. A stage move out of
     * `stalled` or `parked` into a phase is refused while it stands (unless the owner moves it), the
     * scheduler never resumes it and a new round start cannot release it. A drop or a supersede closes the task, which the scheduler and the rounds ignore.
     */
    ownerHold: WorkOwnerHoldSchema.optional(),
    /**
     * The round trips the board has already applied (each trip's own key, the last {@link TRIPS_KEPT}): a replay of one is answered and
     * writes nothing, also after the owner's disposition lifted its hold. The newest key rejects any earlier generation/round,
     * including evicted keys. Written only by the round outcome.
     */
    roundTrips: z.array(RoundTripKeySchema).max(TRIPS_KEPT).optional(),
    intent: WorkIntentSchema.optional(),
  })
  .superRefine((work, context) => {
    if (work.proof !== undefined && work.stage !== 'built')
      context.addIssue({ code: 'custom', message: 'a proof is live only on a built task', path: ['proof'] });
    // A hold is the owner's to lift before the task goes back to a phase; a task that ENDED (dropped, superseded, failed) may carry it.
    if (work.ownerHold !== undefined && (CARD_PHASES as readonly string[]).includes(work.stage))
      context.addIssue({
        code: 'custom',
        message: 'an owner hold does not stand on a task at a phase: only the owner sends a held task back',
        path: ['ownerHold'],
      });
  });
export type WorkBlock = z.infer<typeof WorkBlockSchema>;

/** The Discoveries whose answer a task stands on: the one it came out of, then the ones made for it on its way. What "From discovery" shows. */
export const discoveriesOf = (work: Pick<WorkBlock, 'origin' | 'asks'>): readonly string[] => [
  ...new Set([...(work.origin?.kind === 'discovery' ? [work.origin.of] : []), ...(work.asks ?? [])]),
];

/** The text a topic is indexed under (the `topic` column): `<ferret>/<ask id>`, the ask's own key. */
export const topicKey = (topic: { readonly ferret: string; readonly id: string }): string =>
  `${topic.ferret}/${topic.id}`;

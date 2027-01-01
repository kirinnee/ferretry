/**
 * WHO SAYS YES TO A PLAN (`work-model.md` "Who approves"; docs/board.md "Who says yes to a plan").
 *
 * THE LEAD OF THE TASK DECIDES: it says yes itself, or after another ferret read the plan, or it shows the plan to the owner on an item of its
 * own. That holds for a spec and for a design, whoever had the idea, a NEW decision, a crossed bound and a step with no way back included.
 *
 * - STILL the owner's: what is about one of the four (sign-in, money, deleting, going live), a topic on which the owner SAID "Ask me first", and a
 *   plan of which the owner already answered a version with something other than yes. The caller finds those (`his`); the risk tags for money
 *   and for going live are read here.
 * - NOBODY's: what needed no yes before. A ferret's own idea on a topic that goes on by itself, a tiny and clear wish, a find-out with a
 *   `Bound` in the strict `Time: …` form, and a MITIGATION of an emergency that can be taken back.
 * - A DESIGN (what a Discovery can put out) goes by the same rules as a make spec, whatever the kind of its task. A task without a design is asked
 *   nothing about one.
 * - A plan has no yes of its own: it follows its spec's answer.
 *
 * WHY reasons come back: "the owner has to approve this" is only useful when it says which rule fired.
 */
import { z } from 'zod';
import { ACT_NOT_STRICT_SENTENCE } from './act-form.ts';
import { BOUND_NOT_STRICT_SENTENCE } from './bound-form.ts';
import { hasHisTag, RiskTagSchema, WorkKindSchema } from './kinds.ts';

/** Who a `Decisions` row was settled by. `new` is an approach nobody asked for and no rule gives. */
export const DECISION_SOURCES = ['owner', 'lead', 'rule', 'new'] as const;
export const DecisionSourceSchema = z.enum(DECISION_SOURCES);
export type DecisionSource = z.infer<typeof DecisionSourceSchema>;

/** Whose idea a task was: the owner's, a ferret's own, or a ferret's that touches a suggestion the owner pinned. */
export const IDEAS = ['owner', 'agent', 'mix'] as const;
export const IdeaSchema = z.enum(IDEAS);
export type Idea = z.infer<typeof IdeaSchema>;

/** The topic's word: `own` keeps experimenting and merging on its own; `ask` is the default and says only that nobody let it. */
export const AUTONOMIES = ['own', 'ask'] as const;
export const AutonomySchema = z.enum(AUTONOMIES);
export type Autonomy = z.infer<typeof AutonomySchema>;

export const ApprovalInputSchema = z.strictObject({
  kind: WorkKindSchema,
  /** What is being approved. */
  subject: z.enum(['spec', 'plan', 'design']),
  idea: IdeaSchema,
  /** Whether the topic goes on by itself. That the owner SAID "ask me first" there is one of the reasons the caller hands in. */
  autonomy: AutonomySchema,
  decisions: z.array(DecisionSourceSchema).default([]),
  /** A bound was crossed: a find-out over its bound, or a task over its money or time. */
  crossedBound: z.boolean().default(false),
  /** For an act spec: for each step, whether it has an undo. */
  steps: z.array(z.strictObject({ undo: z.boolean() })).default([]),
  riskTags: z.array(RiskTagSchema).default([]),
  /** The find-out spec's `Bound` is in the strict `Time: <number> <minutes|hours>` form (`bound-form.ts`). Any other `Bound` is not "inside its bound". */
  boundStated: z.boolean().default(false),
  /** The task is the mitigation an emergency's triage made (`work.origin.kind === 'mitigation'`): the model asks the owner only about what is hard to undo. */
  mitigation: z.boolean().default(false),
  /**
   * A make task of the owner's own that is tiny, low risk and all clear: its three-line plan is taken at once. Decided by the service from
   * the stored task and its triage.
   */
  tinyWithLoop: z.boolean().optional(),
});
export type ApprovalInput = z.infer<typeof ApprovalInputSchema>;

export const APPROVERS = ['owner', 'lead', 'none'] as const;
export type Approver = (typeof APPROVERS)[number];

export interface ApprovalReason {
  readonly code:
    | 'new-decision'
    | 'crossed-bound'
    | 'step-without-undo'
    | 'hard-to-undo-risk'
    | 'owner-idea'
    | 'mix-idea'
    | 'agent-idea'
    | 'topic-asks'
    | 'discovery-in-bound'
    | 'discovery-no-bound'
    | 'plan-follows-spec'
    | 'emergency-mitigation'
    | 'tiny-with-loop'
    /** The owner's: one of the four, the word said on the topic, a version they answered with something other than yes. */
    | 'the-four'
    | 'money-or-live'
    | 'topic-said-ask'
    | 'joined-asks'
    | 'he-said-no'
    | 'design-unsettled'
    /** Something of the owner's cannot be read just now: nobody but them says yes meanwhile. */
    | 'unread';
  readonly text: string;
}

export interface ApprovalResult {
  readonly approver: Approver;
  readonly reasons: readonly ApprovalReason[];
}

const CROSSED: ApprovalReason = { code: 'crossed-bound', text: 'a bound (time, money or rounds) was crossed' };

/** "Ask me first" brings the owner every yes there is to say on the topic; what needs none goes on there too. */
const isTopics = (reason: ApprovalReason): boolean => reason.code === 'topic-said-ask';

/** What makes the yes the owner's, whoever had the idea: what the caller found, and the tags. */
const hisOf = (input: ApprovalInput, his: readonly ApprovalReason[]): readonly ApprovalReason[] => [
  ...his.filter(reason => !isTopics(reason)),
  ...(hasHisTag(input.riskTags, input.mitigation)
    ? [{ code: 'money-or-live', text: 'the risk tags say money or something people use now (prod)' } as const]
    : []),
];

/** What is worth a second look before the yes, whoever says it. A plan with one of these never goes on with no yes at all. */
const weighed = (input: ApprovalInput): readonly ApprovalReason[] => [
  ...(input.decisions.includes('new')
    ? [
        {
          code: 'new-decision',
          text: 'a decision is a new approach, not traceable to the owner, an approved spec or a rule',
        } as const,
      ]
    : []),
  ...(input.crossedBound ? [CROSSED] : []),
  ...(input.steps.some(step => !step.undo)
    ? [{ code: 'step-without-undo', text: ACT_NOT_STRICT_SENTENCE } as const]
    : []),
  ...(input.riskTags.some(tag => tag === 'data' || tag === 'hard-to-undo')
    ? [{ code: 'hard-to-undo-risk', text: 'the risk tags say stored data or hard to undo' } as const]
    : []),
];

const lead = (reasons: readonly ApprovalReason[]): ApprovalResult => ({ approver: 'lead', reasons });
const nobody = (reason: ApprovalReason): ApprovalResult => ({ approver: 'none', reasons: [reason] });

/**
 * Decide who says yes. `his`: why this one is the owner's, as far as only the caller can know. The owner's reasons win, "Ask me first" wherever a yes is needed; then what is to be weighed
 * needs the lead; then a find-out runs on inside its bound; then whose idea it was says whether a yes is needed at all.
 */
export const whoApproves = (input: ApprovalInput, his: readonly ApprovalReason[] = []): ApprovalResult => {
  const weigh = weighed(input);
  if (input.subject === 'plan')
    return input.crossedBound
      ? lead([CROSSED])
      : nobody({ code: 'plan-follows-spec', text: 'a plan has no yes of its own: it follows its spec’s answer' });
  const owners = hisOf(input, his);
  const topics = his.filter(isTopics);
  if (owners.length > 0) return { approver: 'owner', reasons: [...owners, ...topics, ...weigh] };
  if (weigh.length > 0) return topics.length > 0 ? { approver: 'owner', reasons: [...topics, ...weigh] } : lead(weigh);
  if (input.mitigation)
    return nobody({
      code: 'emergency-mitigation',
      text: 'a mitigation of an emergency that can be taken back runs on: the harm is stopped first',
    });
  // A design is asked about like a spec, but for the two paths that let a SPEC run on: its own yes is not a question's bound, nor a tiny plan.
  const design = input.subject === 'design';
  if (!design && input.kind === 'make' && input.tinyWithLoop === true)
    return nobody({ code: 'tiny-with-loop', text: 'it is tiny, low risk and clear: its short plan is taken at once' });
  if (!design && input.kind === 'find-out')
    return input.boundStated
      ? nobody({
          code: 'discovery-in-bound',
          text: 'a find-out whose Bound is in the Time: … form runs on and is listed in FYI',
        })
      : lead([{ code: 'discovery-no-bound', text: BOUND_NOT_STRICT_SENTENCE }]);
  if (topics.length > 0) return { approver: 'owner', reasons: topics };
  if (input.idea === 'owner')
    return lead([{ code: 'owner-idea', text: 'it is the owner’s wish, and its lead decides' }]);
  if (input.idea === 'mix')
    return lead([{ code: 'mix-idea', text: 'it touches a suggestion the owner pinned, and its lead decides' }]);
  return input.autonomy === 'own'
    ? nobody({
        code: 'agent-idea',
        text: 'an agent’s own idea on a topic left to run on its own: no yes, shown on the topic',
      })
    : lead([{ code: 'topic-asks', text: 'a ferret’s own idea: its lead decides' }]);
};

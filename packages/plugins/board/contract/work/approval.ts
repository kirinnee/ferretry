/**
 * WHO APPROVES a spec (`work-model.md` "Who approves"), decided by WHOSE IDEA the task was.
 *
 * - `owner` idea (his words, a request, his agenda reply): the OWNER says yes, on an agenda, to the spec or at least its intent.
 * - `agent` idea (a ferret made the task on its own): NO yes. The spec is written to keep track, the intent shows on the topic,
 *   the work runs on. Unless the topic's owner word is `ask` (the default until he answers): then every such spec comes to him.
 * - `mix` (the task touches a suggestion the owner pinned): the intent comes to him first, as an `owner` idea, the rest runs on.
 * - A find-out (Discovery) is its question and its bound and no spec to approve: with a `Bound` in the strict `Time: …` form it runs on, with any
 *   other `Bound` the lead is asked.
 * - STILL the owner's, whatever the idea: a crossed bound, a step with no undo, a hard-to-undo risk tag, a NEW decision.
 * - A reversible MITIGATION of an emergency (E2's recorded mitigation origin) runs on whatever the idea and the topic say: only
 *   what is hard to undo (a step with no undo, a data / money / hard-to-undo tag), a new decision or a crossed bound is still his.
 * - A DESIGN (what a Discovery can put out) is asked about by the same rules as a make spec, whatever the kind of its task: its new decisions are read on
 *   all of its pages. A task without a design is asked nothing about one.
 * - A plan has no yes of its own: it follows its spec's answer (only a crossed bound, a runtime stop, is still his).
 *
 * WHY reasons come back: "the owner has to approve this" is only useful when it says which rule fired.
 */
import { z } from 'zod';
import { ACT_NOT_STRICT_SENTENCE } from './act-form.ts';
import { BOUND_NOT_STRICT_SENTENCE } from './bound-form.ts';
import { hasHardToUndoTag, RiskTagSchema, WorkKindSchema, type RiskTag } from './kinds.ts';

/** Who a `Decisions` row was settled by. `new` is an approach nobody asked for and no rule gives. */
export const DECISION_SOURCES = ['owner', 'lead', 'rule', 'new'] as const;
export const DecisionSourceSchema = z.enum(DECISION_SOURCES);
export type DecisionSource = z.infer<typeof DecisionSourceSchema>;

/** Whose idea a task was: the owner's, a ferret's own, or a ferret's that touches a suggestion the owner pinned. */
export const IDEAS = ['owner', 'agent', 'mix'] as const;
export const IdeaSchema = z.enum(IDEAS);
export type Idea = z.infer<typeof IdeaSchema>;

/** The topic's once-asked word: `own` keeps experimenting and merging on its own, `ask` asks every time (the default). */
export const AUTONOMIES = ['own', 'ask'] as const;
export const AutonomySchema = z.enum(AUTONOMIES);
export type Autonomy = z.infer<typeof AutonomySchema>;

export const ApprovalInputSchema = z.strictObject({
  kind: WorkKindSchema,
  /** What is being approved. */
  subject: z.enum(['spec', 'plan', 'design']),
  idea: IdeaSchema,
  /** The topic's word. Absent on the topic reads as `ask`: the caller passes what the topic holds. */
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
   * A make task that is tiny, low risk and all clear, and whose loop decision says yes (the owner, 24 Dec: "if user say loop then loop"):
   * its three-line plan is taken at once and the rounds build it. Decided by the service from the stored triage and the decision file.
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
    | 'tiny-with-loop';
  readonly text: string;
}

export interface ApprovalResult {
  readonly approver: Approver;
  readonly reasons: readonly ApprovalReason[];
}

const CROSSED: ApprovalReason = { code: 'crossed-bound', text: 'a bound (time, money or rounds) was crossed' };

/** What makes a mitigation hard to undo: a prod tag is not one (an emergency is in prod by definition), the others are. */
const MITIGATION_HARD_TAGS: readonly RiskTag[] = ['data', 'money', 'hard-to-undo'];

/** The owner triggers that hold for any SPEC, whatever the idea and the kind. */
const ownerTriggers = (input: ApprovalInput): readonly ApprovalReason[] => [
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
  ...((
    input.mitigation
      ? input.riskTags.some(tag => MITIGATION_HARD_TAGS.includes(tag))
      : hasHardToUndoTag(input.riskTags)
  )
    ? [{ code: 'hard-to-undo-risk', text: 'the risk tags say data, prod, money or hard-to-undo' } as const]
    : []),
];

/**
 * Decide who says yes. A plan follows its spec; the owner triggers always win for a spec; then a find-out runs on inside its
 * bound (or asks the lead with none); then whose idea it was decides.
 */
export const whoApproves = (input: ApprovalInput): ApprovalResult => {
  if (input.subject === 'plan') {
    return input.crossedBound
      ? { approver: 'owner', reasons: [CROSSED] }
      : {
          approver: 'none',
          reasons: [{ code: 'plan-follows-spec', text: 'a plan has no yes of its own: it follows its spec’s answer' }],
        };
  }
  const triggers = ownerTriggers(input);
  if (triggers.length > 0) return { approver: 'owner', reasons: triggers };
  if (input.mitigation)
    return {
      approver: 'none',
      reasons: [
        {
          code: 'emergency-mitigation',
          text: 'a reversible mitigation of an emergency runs on: only a step that cannot be undone needs the owner',
        },
      ],
    };
  // A design is asked about like a spec, but for the two paths that let a SPEC run on: its own yes is not a question's bound, nor a tiny plan's loop.
  const design = input.subject === 'design';
  if (!design && input.kind === 'make' && input.tinyWithLoop === true)
    return {
      approver: 'none',
      reasons: [
        {
          code: 'tiny-with-loop',
          text: 'a tiny, low risk, clear task with "loop: yes": its three-line plan is taken at once, then the rounds build it',
        },
      ],
    };
  if (!design && input.kind === 'find-out') {
    return input.boundStated
      ? {
          approver: 'none',
          reasons: [
            {
              code: 'discovery-in-bound',
              text: 'a find-out whose Bound is in the Time: … form runs on and is listed in FYI',
            },
          ],
        }
      : {
          approver: 'lead',
          reasons: [
            {
              code: 'discovery-no-bound',
              text: BOUND_NOT_STRICT_SENTENCE,
            },
          ],
        };
  }
  switch (input.idea) {
    case 'owner':
      return { approver: 'owner', reasons: [{ code: 'owner-idea', text: 'the owner’s own idea: he says yes' }] };
    case 'mix':
      return {
        approver: 'owner',
        reasons: [
          { code: 'mix-idea', text: 'it touches a suggestion the owner pinned: the intent comes to him first' },
        ],
      };
    case 'agent':
      return input.autonomy === 'ask'
        ? {
            approver: 'owner',
            reasons: [
              { code: 'topic-asks', text: 'the topic says ask every time: an agent’s spec comes to the owner' },
            ],
          }
        : {
            approver: 'none',
            reasons: [
              {
                code: 'agent-idea',
                text: 'an agent’s own idea on a topic left to run on its own: no yes, shown on the topic',
              },
            ],
          };
  }
};

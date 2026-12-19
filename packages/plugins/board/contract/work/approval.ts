/**
 * WHO APPROVES a spec or a plan (`work-model.md` "Who approves").
 *
 * The OWNER says yes to: the spec of a top-level task he decided; any decision that is a NEW approach; a bound that was
 * crossed; anything hard to undo. The LEAD says yes to everything else. A tiny make task of low risk, and a find-out
 * inside a STATED bound, runs with no yes at all (it is listed in the owner's FYI). Risk outranks size: a tiny make task
 * with a risk level above low, or any risk tag, is not free (`runsWithoutYes`): a top-level one goes to the owner, any other to the lead; the same for a find-out with no stated bound. A plan needs the owner only when it carries one of
 * the owner triggers: that is the model's pick for the open question "do plans need his yes?".
 *
 * WHY reasons come back: "the owner has to approve this" is only useful when it says which rule fired.
 */
import { z } from 'zod';
import { hasHardToUndoTag, RiskLevelSchema, RiskTagSchema, WorkKindSchema, WorkSizeSchema } from './kinds.ts';

/** Who a `Decisions` row was settled by. `new` is an approach nobody asked for and no rule gives. */
export const DECISION_SOURCES = ['owner', 'lead', 'rule', 'new'] as const;
export const DecisionSourceSchema = z.enum(DECISION_SOURCES);
export type DecisionSource = z.infer<typeof DecisionSourceSchema>;

export const ApprovalInputSchema = z.strictObject({
  kind: WorkKindSchema,
  size: WorkSizeSchema,
  /** What is being approved. */
  subject: z.enum(['spec', 'plan']),
  /** The task has no parent: it is one the owner decided himself. */
  topLevel: z.boolean(),
  decisions: z.array(DecisionSourceSchema).default([]),
  /** A bound was crossed: a find-out over its bound, or a task over its money or time. */
  crossedBound: z.boolean().default(false),
  /** For an act spec: for each step, whether it has an undo. */
  steps: z.array(z.strictObject({ undo: z.boolean() })).default([]),
  riskTags: z.array(RiskTagSchema).default([]),
  /** Triage's risk level. Required: leaving it out must not read as `low`. */
  riskLevel: RiskLevelSchema,
  /** The find-out spec states its bound (time, money or rounds). A find-out with none is not "inside its bound". */
  boundStated: z.boolean().default(false),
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
    | 'top-level-spec'
    | 'tiny-make'
    | 'find-out-in-bound'
    | 'risk-outranks-size'
    | 'find-out-no-bound'
    | 'lead-default';
  readonly text: string;
}

export interface ApprovalResult {
  readonly approver: Approver;
  readonly reasons: readonly ApprovalReason[];
}

/** The owner triggers that hold for ANY spec or plan, whatever its kind and size. */
const ownerTriggers = (input: ApprovalInput): readonly ApprovalReason[] => [
  ...(input.decisions.includes('new')
    ? [
        {
          code: 'new-decision',
          text: 'a decision is a new approach, not traceable to the owner, an approved spec or a rule',
        } as const,
      ]
    : []),
  ...(input.crossedBound
    ? [{ code: 'crossed-bound', text: 'a bound (time, money or rounds) was crossed' } as const]
    : []),
  ...(input.steps.some(step => !step.undo)
    ? [{ code: 'step-without-undo', text: 'an act step has no undo: it is a point of no return' } as const]
    : []),
  ...(hasHardToUndoTag(input.riskTags)
    ? [{ code: 'hard-to-undo-risk', text: 'the risk tags say data, prod, money or hard-to-undo' } as const]
    : []),
];

/** The ONE predicate for "runs without a yes": a tiny make of low risk with no tag, or a find-out inside a stated bound. */
export const runsWithoutYes = (input: ApprovalInput): boolean =>
  (input.kind === 'make' && input.size === 'tiny' && input.riskLevel === 'low' && input.riskTags.length === 0) ||
  (input.kind === 'find-out' && input.boundStated && !input.crossedBound);

/** Decide who says yes. Owner triggers always win; then the top-level spec; then the no-yes cases; then the lead. */
export const whoApproves = (input: ApprovalInput): ApprovalResult => {
  const triggers = ownerTriggers(input);
  const free = runsWithoutYes(input);
  const topLevelSpec: readonly ApprovalReason[] =
    input.subject === 'spec' && input.topLevel && !free
      ? [{ code: 'top-level-spec', text: 'the spec of a top-level task the owner decided' }]
      : [];
  const owner = [...topLevelSpec, ...triggers];
  if (owner.length > 0) return { approver: 'owner', reasons: owner };
  if (free) {
    return input.kind === 'find-out'
      ? {
          approver: 'none',
          reasons: [
            { code: 'find-out-in-bound', text: 'a find-out inside its bound runs without a yes and is listed in FYI' },
          ],
        }
      : {
          approver: 'none',
          reasons: [{ code: 'tiny-make', text: 'a tiny make task runs without a yes and is listed in FYI' }],
        };
  }
  if (input.kind === 'make' && input.size === 'tiny') {
    return {
      approver: 'lead',
      reasons: [
        { code: 'risk-outranks-size', text: 'a tiny make task with risk above low or a risk tag needs the lead' },
      ],
    };
  }
  if (input.kind === 'find-out') {
    return {
      approver: 'lead',
      reasons: [
        { code: 'find-out-no-bound', text: 'a find-out with no stated bound is not inside one: the lead approves' },
      ],
    };
  }
  return { approver: 'lead', reasons: [{ code: 'lead-default', text: 'no owner trigger: the lead approves' }] };
};

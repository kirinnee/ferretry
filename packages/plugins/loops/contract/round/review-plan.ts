/**
 * REVIEW SIZE (work-model.md). RISK OUTRANKS SIZE: only a `tiny` or `small` change at `low` risk gets ONE reviewer (the
 * judge still runs). Anything else gets TWO reviewers of DIFFERENT makers, because the second maker finds different
 * things: in the same rounds GPT raised 62 findings (51 confirmed) and Opus 17 (15 confirmed), so most of the second
 * reviewer's value is a different eye, never agreement.
 * Every reviewer looks through every lens: lenses WIDEN the review and are never intersected.
 */
import { z } from 'zod';
import type { Reviewers } from '../rounds-settings.ts';
import type { Lens } from './finding.ts';

export const CHANGE_SIZES = ['tiny', 'small', 'medium', 'large'] as const;
export const ChangeSizeSchema = z.enum(CHANGE_SIZES);
export type ChangeSize = z.infer<typeof ChangeSizeSchema>;

export const RISKS = ['low', 'medium', 'high'] as const;
export const RiskSchema = z.enum(RISKS);
export type Risk = z.infer<typeof RiskSchema>;

/** The tags triage may put on a card. The three always-on lenses need no tag. `speed` is not accepted: it is `performance`. */
export const REVIEW_TAGS = ['security', 'data', 'performance'] as const;
export const ReviewTagSchema = z.enum(REVIEW_TAGS);
export type ReviewTag = z.infer<typeof ReviewTagSchema>;

/** The spec's `Performance` section: the parameters in rank order and whether the target is a number or a feel. */
export const PerformanceSpecSchema = z.strictObject({
  ranked: z.array(z.string().trim().min(1)).min(1),
  mode: z.enum(['absolute', 'felt']),
});
export interface PerformanceSpec {
  readonly ranked: readonly string[];
  readonly mode: z.output<typeof PerformanceSpecSchema>['mode'];
}

const ALWAYS_ON: readonly Lens[] = ['spec-fit', 'rules', 'edge-cases'];

export interface ReviewPlan {
  readonly reviewers: 1 | 2;
  /** Two reviewers must not come from one maker. */
  readonly differentMakers: boolean;
  /** Always-on lenses first, then the tagged ones in a fixed order, each once. */
  readonly lenses: readonly Lens[];
  /**
   * The spec's ranked parameters and mode, carried to the reviewers so a performance brief can cite them; `null` when the
   * performance lens is off or the spec ranked nothing. A performance finding must cite one of `ranked` (hand them to
   * `dampen` as `rankedParams`), or it is a note.
   */
  readonly performance: PerformanceSpec | null;
}

/** Total: any size, risk and tag list gives a plan. A repeated tag counts once. */
export const reviewPlan = (
  size: ChangeSize,
  risk: Risk,
  tags: readonly ReviewTag[],
  performance: PerformanceSpec | undefined,
  /** `rounds.reviewers`: `auto` is the rule above; 1 or 2 is what a person set for the computer or the project. */
  setting: Reviewers,
): ReviewPlan => {
  const one = setting === 'auto' ? (size === 'tiny' || size === 'small') && risk === 'low' : setting === 1;
  const tagged = REVIEW_TAGS.filter(t => tags.includes(t));
  const lenses = [...ALWAYS_ON, ...tagged];
  return {
    reviewers: one ? 1 : 2,
    differentMakers: !one,
    lenses,
    performance: lenses.includes('performance') && performance !== undefined ? performance : null,
  };
};

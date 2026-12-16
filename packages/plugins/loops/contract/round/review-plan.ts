/**
 * REVIEW SIZE (work-model.md). RISK OUTRANKS SIZE: only a `tiny` or `small` change at `low` risk gets ONE reviewer (the
 * judge still runs). Anything else gets TWO reviewers of DIFFERENT makers, because the second maker finds different
 * things: in the same rounds GPT raised 62 findings (51 confirmed) and Opus 17 (15 confirmed), so most of the second
 * reviewer's value is a different eye, never agreement.
 * Every reviewer looks through every lens: lenses WIDEN the review and are never intersected.
 */
import { z } from 'zod';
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

const ALWAYS_ON: readonly Lens[] = ['spec-fit', 'rules', 'edge-cases'];

export interface ReviewPlan {
  readonly reviewers: 1 | 2;
  /** Two reviewers must not come from one maker. */
  readonly differentMakers: boolean;
  /** Always-on lenses first, then the tagged ones in a fixed order, each once. */
  readonly lenses: readonly Lens[];
  /** A performance finding must cite the spec's ranked parameters, or it is a note. */
  readonly performanceCitesRankedParams: boolean;
}

/** Total: any size, risk and tag list gives a plan. A repeated tag counts once. */
export const reviewPlan = (size: ChangeSize, risk: Risk, tags: readonly ReviewTag[]): ReviewPlan => {
  const one = (size === 'tiny' || size === 'small') && risk === 'low';
  const tagged = REVIEW_TAGS.filter(t => tags.includes(t));
  const lenses = [...ALWAYS_ON, ...tagged];
  return {
    reviewers: one ? 1 : 2,
    differentMakers: !one,
    lenses,
    performanceCitesRankedParams: lenses.includes('performance'),
  };
};

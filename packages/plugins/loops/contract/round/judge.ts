/**
 * THE JUDGE (code, work-model.md). It passes a round only when ALL hold:
 *  1. no open need;
 *  2. the checks are green (and there is at least one: a card with no checks proves nothing);
 *  3. every goal id is proved;
 *  4. every expected reviewer has a READY verdict on the CURRENT head commit.
 * A VERDICT (and a goal proof) IS ABOUT ONE COMMIT. A push after a verdict voids it, so a verdict on an older sha never
 * counts, however good it was. C64 saw 65 PRs merge while the last verdict was BLOCKED and 7 merge over an open block
 * because auto-merge raced review: the head sha is what stops that.
 * The outcome is `pass`, `another-round`, or `stop` (the breaker tripped and nothing passes). A pass wins over a trip:
 * finished work is not stopped for having been slow.
 */
import { z } from 'zod';
import { FindingSchema } from './finding.ts';
import type { BreakerTrip } from './breaker.ts';

const Sha = z.string().trim().min(1);

export const JudgeInputSchema = z.strictObject({
  /** The commit the work is on now. Everything below is only worth anything if it is about this commit. */
  headSha: Sha,
  openNeeds: z.array(FindingSchema),
  checks: z.array(z.strictObject({ name: z.string().trim().min(1), status: z.enum(['pass', 'fail', 'pending']) })),
  /** Each goal id from the spec's `Done when`, and the commit it was proved on (null: not proved yet). */
  goals: z.array(z.strictObject({ id: z.string().trim().min(1), provedOn: Sha.nullable() })),
  /** The reviewers the review plan asks for (`reviewPlan`), by name. */
  expectedReviewers: z.array(z.string().trim().min(1)),
  verdicts: z.array(
    z.strictObject({ reviewer: z.string().trim().min(1), sha: Sha, verdict: z.enum(['ready', 'blocked']) }),
  ),
  /** Reviewers whose review has started and not come back. */
  pendingReviewers: z.array(z.string().trim().min(1)),
  /** From `evaluateBreaker`. */
  trip: z.null().or(z.custom<BreakerTrip>()),
});
export type JudgeInput = z.infer<typeof JudgeInputSchema>;

export type JudgeOutcome =
  | { readonly outcome: 'pass' }
  | { readonly outcome: 'another-round'; readonly reasons: readonly string[] }
  | { readonly outcome: 'stop'; readonly reason: BreakerTrip };

/** Why a pass is not yet earned; empty means it is. */
const gaps = (input: JudgeInput): readonly string[] => {
  const head = input.headSha;
  const unproved = input.goals.filter(g => g.provedOn !== head).map(g => g.id);
  const voided = input.verdicts.filter(v => v.sha !== head);
  const current = input.verdicts.filter(v => v.sha === head);
  const missing = input.expectedReviewers.filter(r => !current.some(v => v.reviewer === r && v.verdict === 'ready'));
  return [
    ...(input.openNeeds.length > 0 ? [`${input.openNeeds.length} open need(s)`] : []),
    ...(input.checks.length === 0 ? ['no checks have run'] : []),
    ...(input.checks.some(c => c.status !== 'pass') ? ['checks are not green'] : []),
    ...(unproved.length > 0 ? [`goals not proved on the current head: ${unproved.join(', ')}`] : []),
    ...(voided.length > 0 ? [`verdicts on an older commit are void: ${voided.map(v => v.reviewer).join(', ')}`] : []),
    ...(missing.length > 0 ? [`no ready verdict on the current head from: ${missing.join(', ')}`] : []),
    ...(input.pendingReviewers.length > 0 ? [`review pending: ${input.pendingReviewers.join(', ')}`] : []),
    ...(input.expectedReviewers.length === 0 ? ['no reviewer was expected'] : []),
  ];
};

/** Total. */
export const judge = (input: JudgeInput): JudgeOutcome => {
  const reasons = gaps(input);
  if (reasons.length === 0) return { outcome: 'pass' };
  return input.trip === null ? { outcome: 'another-round', reasons } : { outcome: 'stop', reason: input.trip };
};

/**
 * May the loop arm auto-merge? Only when the judge passes on the current head AND no review is pending. Armed any
 * earlier, auto-merge races the review and lands over an open block.
 */
export const mayArmAutoMerge = (input: JudgeInput): boolean =>
  judge(input).outcome === 'pass' && input.pendingReviewers.length === 0;

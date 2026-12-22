/**
 * THE JUDGE (code, work-model.md). It passes a round only when ALL hold:
 *  1. no open need;
 *  2. EVERY REQUIRED CHECK is reported on the current head and passes there (the engine hands the list of required check
 *     names: a check that has not reported yet is not green, and a green check on an older commit proves nothing about
 *     this one; a task with no required checks proves nothing, so the list is never empty). Other checks are ignored;
 *  3. every goal id is proved on the current head;
 *  4. every expected reviewer has a READY verdict on the CURRENT head commit, and nobody has a BLOCKED one there.
 * A VERDICT, A GOAL PROOF AND A CHECK RESULT ARE EACH ABOUT ONE COMMIT. A push after any of them voids it, so one on an
 * older sha never counts, however good it was, and never blocks by itself either: it is simply not about this commit
 * (an engine may keep the whole history). A BLOCKED verdict on the head always blocks. C64 saw 65 PRs merge while the
 * last verdict was BLOCKED and 7 merge over an open block because auto-merge raced review: the head sha is what stops that.
 * The outcome is `pass`, `another-round`, `step-back` (the 3rd CHANGES verdict in different code paths: a design review instead of the next fix round, `step-back.ts`) or `stop` (the breaker tripped and nothing passes; it is read first and wins over a step back). A pass wins over a trip:
 * finished work is not stopped for having been slow. ONE trip beats a pass: `deadline-passed`, because a card whose
 * deadline passed while it was running FAILS (work-model.md, "Board and scheduling"), and a last verdict that arrives
 * late does not un-fail it.
 */
import { z } from 'zod';
import { FindingSchema } from './finding.ts';
import { BreakerTripSchema, type BreakerTrip } from './breaker.ts';

/** A canonical commit id: lower-case hex, 40 (SHA-1) or 64 (SHA-256) digits. "unknown", a prefix or a branch name is refused. */
export const ShaSchema = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u, 'a full lower-case commit sha');
const Name = z.string().trim().min(1);
/**
 * A check's name EXACTLY as CI reports it and as the spec or branch protection names it (after its `ci:` / `local:` namespace).
 * It is never trimmed or case-folded: `lint` and `lint ` are two different checks on GitHub, and trimming them to one name
 * would turn two honest results into a "duplicate" that wedges judging on every tick.
 */
const CheckName = z.string().min(1);

const unique = (values: readonly string[]): boolean => new Set(values).size === values.length;

export const JudgeInputSchema = z
  .strictObject({
    /** The commit the work is on now. Everything below is only worth anything if it is about this commit. */
    headSha: ShaSchema,
    openNeeds: z.array(FindingSchema),
    /**
     * The checks the task needs green, by the name each reports under: the merge gate's required list, handed in by the
     * engine. It is explicit because "every check that has reported is green" lets a check that has not reported YET
     * (or never ran on this head) pass for free. At least one: a task with no required check proves nothing.
     */
    requiredChecks: z
      .array(CheckName)
      .min(1, 'a task needs at least one required check')
      .refine(unique, 'required checks must be unique'),
    /**
     * Each check result and the commit it ran on, as the pulls reader reports CI by head sha. The LATEST result per
     * name per commit, names exact: a re-run is the engine's to collapse (`latestPerName`), never the judge's to order. Results on other commits and
     * checks nobody requires are ignored.
     */
    checks: z.array(z.strictObject({ name: CheckName, sha: ShaSchema, status: z.enum(['pass', 'fail', 'pending']) })),
    /** Each goal id from the spec's `Done when` (at least one), and the commit it was proved on (null: not proved yet). */
    goals: z
      .array(z.strictObject({ id: Name, provedOn: ShaSchema.nullable() }))
      .min(1, 'a make spec has at least one goal to prove')
      .refine(gs => unique(gs.map(g => g.id)), 'goal ids must be unique'),
    /** The reviewers the review plan asks for (`reviewPlan`), by name. */
    expectedReviewers: z.array(Name).refine(unique, 'expected reviewers must be unique'),
    verdicts: z.array(z.strictObject({ reviewer: Name, sha: ShaSchema, verdict: z.enum(['ready', 'blocked']) })),
    /** Reviewers whose review has started and not come back. */
    pendingReviewers: z.array(Name),
    /** From `evaluateBreaker`. */
    trip: BreakerTripSchema.nullable(),
    /** From `evaluateStepBack`: this CHANGES verdict starts the design review instead of another fix round. A trip still wins. */
    stepBack: z.boolean().default(false),
  })
  .superRefine((input, ctx) => {
    // One authoritative verdict per reviewer on the head: a ready and a blocked on the same commit have no defined order.
    const checksOnHead = input.checks.filter(c => c.sha === input.headSha).map(c => c.name);
    if (!unique(checksOnHead)) {
      ctx.addIssue({
        code: 'custom',
        path: ['checks'],
        message: 'a check has more than one result on the current head',
      });
    }
    const onHead = input.verdicts.filter(v => v.sha === input.headSha).map(v => v.reviewer);
    if (!unique(onHead)) {
      ctx.addIssue({
        code: 'custom',
        path: ['verdicts'],
        message: 'a reviewer has more than one verdict on the current head',
      });
    }
  });
export type JudgeInput = z.output<typeof JudgeInputSchema>;

export type JudgeOutcome =
  | { readonly outcome: 'pass' }
  | { readonly outcome: 'another-round'; readonly reasons: readonly string[] }
  | { readonly outcome: 'step-back'; readonly reasons: readonly string[] }
  | { readonly outcome: 'stop'; readonly reason: BreakerTrip };

/** Why a pass is not yet earned; empty means it is. */
const gaps = (input: JudgeInput): readonly string[] => {
  const head = input.headSha;
  const unproved = input.goals.filter(g => g.provedOn !== head).map(g => g.id);
  const checks = input.checks.filter(c => c.sha === head);
  const unreported = input.requiredChecks.filter(name => !checks.some(c => c.name === name));
  const notGreen = input.requiredChecks.filter(name => checks.some(c => c.name === name && c.status !== 'pass'));
  const onHead = input.verdicts.filter(v => v.sha === head);
  const blocked = onHead.filter(v => v.verdict === 'blocked').map(v => v.reviewer);
  const missing = input.expectedReviewers.filter(r => !onHead.some(v => v.reviewer === r && v.verdict === 'ready'));
  const stale = missing.filter(r => input.verdicts.some(v => v.reviewer === r && v.sha !== head));
  return [
    ...(input.openNeeds.length > 0 ? [`${input.openNeeds.length} open need(s)`] : []),
    ...(unreported.length > 0 ? [`required checks not reported on the current head: ${unreported.join(', ')}`] : []),
    ...(notGreen.length > 0 ? [`required checks on the current head are not green: ${notGreen.join(', ')}`] : []),
    ...(input.goals.length === 0 ? ['no goals to prove'] : []),
    ...(unproved.length > 0 ? [`goals not proved on the current head: ${unproved.join(', ')}`] : []),
    ...(blocked.length > 0 ? [`blocked verdict on the current head from: ${blocked.join(', ')}`] : []),
    ...(missing.length > 0 ? [`no ready verdict on the current head from: ${missing.join(', ')}`] : []),
    ...(stale.length > 0 ? [`their verdicts are on an older commit and are void: ${stale.join(', ')}`] : []),
    ...(input.pendingReviewers.length > 0 ? [`review pending: ${input.pendingReviewers.join(', ')}`] : []),
    ...(input.expectedReviewers.length === 0 ? ['no reviewer was expected'] : []),
  ];
};

/** Total. */
export const judge = (input: JudgeInput): JudgeOutcome => {
  if (input.trip?.reasons.includes('deadline-passed') === true) return { outcome: 'stop', reason: input.trip };
  const reasons = gaps(input);
  if (reasons.length === 0) return { outcome: 'pass' };
  if (input.trip !== null) return { outcome: 'stop', reason: input.trip };
  return input.stepBack ? { outcome: 'step-back', reasons } : { outcome: 'another-round', reasons };
};

/**
 * May the loop arm auto-merge? Only when the judge passes on the current head AND no review is pending. Armed any
 * earlier, auto-merge races the review and lands over an open block.
 */
export const mayArmAutoMerge = (input: JudgeInput): boolean =>
  judge(input).outcome === 'pass' && input.pendingReviewers.length === 0;

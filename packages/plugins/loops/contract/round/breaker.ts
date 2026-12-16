/**
 * THE BREAKER (work-model.md). The loop stops asking for rounds and asks the OWNER when it is not converging. C64 found
 * no automatic breaker at all: caps were sentences in briefs, and the worst PR took 16 repeats. It trips on:
 *  - `same-needs-open`: the same needs open two rounds running (a round changed nothing that mattered);
 *  - `repeat-need`: one need came back twice (2 repeats): "is the approach wrong?";
 *  - `round-cap`: the round limit (default 5) is used up;
 *  - `missed-rounds`: 2 rounds that did not finish (a build or review never came back);
 *  - `budget-used`: money, time or rounds the spec allowed are spent;
 *  - `deadline-passed`: the card's deadline has passed.
 * Pure: the clock arrives as `nowMs`, so the same input always trips the same way.
 */
import { z } from 'zod';
import { FindingSchema, type Finding } from './finding.ts';
import { sameNeed } from './identity.ts';
import { trackRepeats } from './repeats.ts';

export const DEFAULT_ROUND_CAP = 5;
export const SAME_NEEDS_ROUNDS = 2;
export const REPEAT_LIMIT = 2;
export const MISSED_ROUNDS_LIMIT = 2;

/** What the owner may answer when the loop stops. The same four every time, so the answer is a button. */
export const OWNER_CHOICES = ['more-rounds', 'split', 'change-spec', 'drop'] as const;
export type OwnerChoice = (typeof OWNER_CHOICES)[number];

export const BREAKER_REASONS = [
  'same-needs-open',
  'repeat-need',
  'round-cap',
  'missed-rounds',
  'budget-used',
  'deadline-passed',
] as const;
export type BreakerReason = (typeof BREAKER_REASONS)[number];

export const BreakerInputSchema = z.strictObject({
  /** Each completed round's needs after the dampener, oldest first. The last entry is the round just judged. */
  rounds: z.array(z.array(FindingSchema)),
  roundCap: z.number().int().min(1).default(DEFAULT_ROUND_CAP),
  /** Rounds in which a build or a review never came back. */
  missedRounds: z.number().int().min(0),
  /** Spend against the spec's allowance, in one unit (dollars, minutes). Absent: no budget was set. */
  budget: z.strictObject({ used: z.number().min(0), limit: z.number().positive() }).optional(),
  /** The card's deadline and now, both epoch milliseconds. Absent deadline: none was set. */
  deadlineMs: z.number().int().optional(),
  nowMs: z.number().int(),
});
/** The parsed shape (the cap defaulted). Parse at the boundary with `BreakerInputSchema`; the rule itself is total. */
export type BreakerInput = z.output<typeof BreakerInputSchema>;

export interface BreakerTrip {
  /** The first reason in the list above that applies. */
  readonly reason: BreakerReason;
  /** Every reason that applies. */
  readonly reasons: readonly BreakerReason[];
  /** One sentence for the owner. */
  readonly message: string;
  readonly choices: readonly OwnerChoice[];
}

const MESSAGES: Readonly<Record<BreakerReason, string>> = {
  'same-needs-open': 'The same needs were still open after two rounds: the last round changed nothing that mattered.',
  'repeat-need': 'One need came back twice. Is the approach wrong?',
  'round-cap': 'The round limit is used up.',
  'missed-rounds': 'Two rounds did not finish.',
  'budget-used': 'The budget is used up.',
  'deadline-passed': 'The deadline has passed.',
};

const sameSet = (a: readonly Finding[], b: readonly Finding[]): boolean =>
  a.length > 0 &&
  b.length > 0 &&
  a.every(x => b.some(y => sameNeed(x, y))) &&
  b.every(y => a.some(x => sameNeed(x, y)));

/** Every reason that applies, in the fixed order of `BREAKER_REASONS`. */
const reasonsFor = (input: BreakerInput): readonly BreakerReason[] => {
  const { rounds } = input;
  const last = rounds.at(-1) ?? [];
  const before = rounds.at(-2) ?? [];
  const repeated = trackRepeats(rounds.slice(0, -1), last).some(t => t.repeatCount >= REPEAT_LIMIT);
  const checks: readonly [BreakerReason, boolean][] = [
    ['same-needs-open', rounds.length >= SAME_NEEDS_ROUNDS && sameSet(last, before)],
    ['repeat-need', repeated],
    ['round-cap', rounds.length >= input.roundCap],
    ['missed-rounds', input.missedRounds >= MISSED_ROUNDS_LIMIT],
    ['budget-used', input.budget !== undefined && input.budget.used >= input.budget.limit],
    ['deadline-passed', input.deadlineMs !== undefined && input.nowMs >= input.deadlineMs],
  ];
  return checks.filter(([, hit]) => hit).map(([reason]) => reason);
};

/** `null` when the loop may go on. Total. */
export const evaluateBreaker = (input: BreakerInput): BreakerTrip | null => {
  const reasons = reasonsFor(input);
  const [reason] = reasons;
  return reason === undefined ? null : { reason, reasons, message: MESSAGES[reason], choices: OWNER_CHOICES };
};

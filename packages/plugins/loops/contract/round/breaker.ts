/**
 * THE BREAKER (work-model.md). The loop stops asking for rounds and asks the OWNER when it is not converging. C64 found
 * no automatic breaker at all: caps were sentences in briefs, and the worst PR took 16 repeats. It trips on:
 *  - `same-needs-open`: the SAME SET of open issues across 3 rounds running (two fix rounds changed nothing that mattered;
 *    this is the "two repeats" rule read over the whole open set, so a lone need that needed one retry does not trip it);
 *  - `repeat-need`: one need came back twice (2 repeats): "is the approach wrong?";
 *  - `round-cap`: the round limit (default 5) is used up;
 *  - `missed-rounds`: 2 rounds that did not finish (a build or review never came back);
 *  - `budget-used`: money, time or rounds the spec allowed are spent;
 *  - `deadline-passed`: the card's deadline has passed.
 * Pure: the clock arrives as `nowMs`, so the same input always trips the same way.
 */
import { z } from 'zod';
import { FindingSchema, type Finding } from './finding.ts';
import { trackRepeats } from './repeats.ts';
import type { RoundSettings } from '../rounds-settings.ts';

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

/** The four numbers the breaker reads, from one set of settings: the only place their names are matched. */
export const breakerLimitsOf = (
  settings: Pick<RoundSettings, 'stopAfterRounds' | 'sameFaultsRounds' | 'faultReturns' | 'missedRounds'>,
) => ({
  roundCap: settings.stopAfterRounds,
  sameNeedsRounds: settings.sameFaultsRounds,
  repeatLimit: settings.faultReturns,
  missedLimit: settings.missedRounds,
});

export const BreakerInputSchema = z.strictObject({
  /** Each completed round's needs after the dampener, oldest first. The last entry is the round just judged. */
  rounds: z.array(z.array(FindingSchema)),
  /** The numbers of the rounds (`rounds-settings.ts`): the breaker spells none of its own. */
  roundCap: z.number().int().min(1),
  sameNeedsRounds: z.number().int().min(1),
  repeatLimit: z.number().int().min(1),
  missedLimit: z.number().int().min(1),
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

export const BreakerReasonSchema = z.enum(BREAKER_REASONS);

/**
 * A trip, as a schema, so the judge parses what the breaker produced instead of trusting a cast: a trip from anywhere
 * else (a stored row, a wire message) must have a known reason, a non-empty reason list that starts with it, a message,
 * and exactly the owner's four choices.
 */
export const BreakerTripSchema = z
  .strictObject({
    /** The first reason in the list above that applies. */
    reason: BreakerReasonSchema,
    /** Every reason that applies. */
    reasons: z.array(BreakerReasonSchema).min(1),
    /** One sentence for the owner. */
    message: z.string().trim().min(1),
    choices: z.array(z.enum(OWNER_CHOICES)),
  })
  .refine(t => t.reasons[0] === t.reason, { message: 'reason must be the first of reasons', path: ['reason'] })
  .refine(t => t.choices.length === OWNER_CHOICES.length && OWNER_CHOICES.every((c, i) => t.choices[i] === c), {
    message: 'a trip offers the owner exactly the four choices, in order',
    path: ['choices'],
  });
export type BreakerTrip = z.output<typeof BreakerTripSchema>;

export const BREAKER_MESSAGES: Readonly<Record<BreakerReason, string>> = {
  'same-needs-open':
    'The same problems stayed open for several rounds in a row: the fixes changed nothing that mattered.',
  'repeat-need': 'One problem came back again and again. Is the approach wrong?',
  'round-cap': 'The round limit is used up.',
  'missed-rounds': 'Rounds did not finish: a build or a review never came back.',
  'budget-used': 'The budget is used up.',
  'deadline-passed': 'The deadline has passed.',
};

const issuesOf = (round: readonly Finding[]): ReadonlySet<string> => new Set(round.map(f => f.issue));

/** The open issues of every round in `rounds` are one and the same non-empty set. Compared by issue id, never by place. */
const sameIssues = (rounds: readonly (readonly Finding[])[]): boolean => {
  const sets = rounds.map(issuesOf);
  const [first] = sets;
  return (
    first !== undefined && first.size > 0 && sets.every(s => s.size === first.size && [...s].every(id => first.has(id)))
  );
};

/** Every reason that applies, in the fixed order of `BREAKER_REASONS`. */
const reasonsFor = (input: BreakerInput): readonly BreakerReason[] => {
  const { rounds } = input;
  const last = rounds.at(-1) ?? [];
  const repeated = trackRepeats(rounds.slice(0, -1), last).some(t => t.repeatCount >= input.repeatLimit);
  const checks: readonly [BreakerReason, boolean][] = [
    ['same-needs-open', rounds.length >= input.sameNeedsRounds && sameIssues(rounds.slice(-input.sameNeedsRounds))],
    ['repeat-need', repeated],
    ['round-cap', rounds.length >= input.roundCap],
    ['missed-rounds', input.missedRounds >= input.missedLimit],
    ['budget-used', input.budget !== undefined && input.budget.used >= input.budget.limit],
    ['deadline-passed', input.deadlineMs !== undefined && input.nowMs >= input.deadlineMs],
  ];
  return checks.filter(([, hit]) => hit).map(([reason]) => reason);
};

/** `null` when the loop may go on. Total. */
export const evaluateBreaker = (input: BreakerInput): BreakerTrip | null => {
  const reasons = reasonsFor(input);
  const [reason] = reasons;
  return reason === undefined
    ? null
    : { reason, reasons: [...reasons], message: BREAKER_MESSAGES[reason], choices: [...OWNER_CHOICES] };
};

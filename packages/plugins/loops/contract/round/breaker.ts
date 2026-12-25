/**
 * WHY A LOOP STOPS AND ASKS THE OWNER, and what the owner may answer: the words and the stored shape of a stop. When a loop stops is the
 * loop's own rule (`../rebuild/`).
 */
import { z } from 'zod';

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

export const BreakerReasonSchema = z.enum(BREAKER_REASONS);

/**
 * A trip, as a schema: one from a stored row or a wire message must have a known reason, a non-empty reason list that starts with it, a message,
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
    'The same needs stayed open through three rounds: two fixes in a row changed nothing that mattered.',
  'repeat-need': 'One need came back twice. Is the approach wrong?',
  'round-cap': 'The round limit is used up.',
  'missed-rounds': 'Two rounds did not finish.',
  'budget-used': 'The budget is used up.',
  'deadline-passed': 'The deadline has passed.',
};


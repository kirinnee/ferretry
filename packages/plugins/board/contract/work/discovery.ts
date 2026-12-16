/**
 * DISCOVERY: the phase between triage and the spec that nails down what triage only guessed (`work-model.md` "Discovery").
 *
 * It runs one or more INQUIRIES. There are SIX kinds (the owner's open "six or nine" question is decided as six): each
 * folded kind is a named VARIANT inside its parent's template, so a weaker model has one fewer thing to choose between.
 * It ends `clear`, `inconclusive` or `fanned-out`; it is done when no blocking assumption is left open.
 */
import { z } from 'zod';
import { WorkCardIdSchema } from './kinds.ts';

export const INQUIRY_KINDS = ['investigation', 'survey', 'scoping', 'evaluation', 'spike', 'risk-review'] as const;
export const InquiryKindSchema = z.enum(INQUIRY_KINDS);
export type InquiryKind = z.infer<typeof InquiryKindSchema>;

/** The folded kind each inquiry carries as a variant (`null`: it has none). Named here so the template and the docs agree. */
export const INQUIRY_VARIANTS = {
  investigation: 'verification',
  survey: 'measurement',
  scoping: null,
  evaluation: 'research',
  spike: null,
  'risk-review': null,
} as const satisfies Record<InquiryKind, string | null>;

/**
 * The most assumptions one task tracks: the ONE limit triage, `trackAssumptions` and the stored discovery list all use, so
 * whatever a valid triage raises is tracked and stored whole, and nothing is ever cut to fit.
 */
export const MAX_ASSUMPTIONS = 64;

/** What triage raises and discovery settles: a thing assumed true, and whether the work cannot go on if it is wrong. */
export const AssumptionSchema = z.strictObject({ text: z.string().min(1), blocking: z.boolean() });
export type Assumption = z.infer<typeof AssumptionSchema>;

/** An assumption while discovery runs: open until an inquiry has settled it (confirmed or refuted). */
export const TrackedAssumptionSchema = AssumptionSchema.extend({ status: z.enum(['open', 'settled']).default('open') });
export type TrackedAssumption = z.infer<typeof TrackedAssumptionSchema>;

/** The tracked list: triage's assumptions and the ones discovery adds, at most {@link MAX_ASSUMPTIONS}. */
export const TrackedAssumptionsSchema = z.array(TrackedAssumptionSchema).max(MAX_ASSUMPTIONS);

/**
 * Start tracking triage's assumptions: all open. A triage record holds at most {@link MAX_ASSUMPTIONS} (its schema says
 * so), so a longer list is a caller that skipped parsing: refused, never cut.
 */
export const trackAssumptions = (assumptions: readonly Assumption[]): readonly TrackedAssumption[] => {
  if (assumptions.length > MAX_ASSUMPTIONS)
    throw new RangeError(`a task tracks at most ${MAX_ASSUMPTIONS} assumptions, not ${assumptions.length}`);
  return assumptions.map(assumption => ({ ...assumption, status: 'open' }));
};

/** Discovery is done when no BLOCKING assumption is still open; a non-blocking one may be carried into the spec. */
export const discoveryDone = (assumptions: readonly TrackedAssumption[]): boolean =>
  !assumptions.some(assumption => assumption.blocking && assumption.status === 'open');

/** What the owner or lead can do with an inconclusive discovery. */
export const INCONCLUSIVE_OPTIONS = ['widen-bound', 'change-approach', 'park', 'drop'] as const;
export const InconclusiveOptionSchema = z.enum(INCONCLUSIVE_OPTIONS);
export type InconclusiveOption = z.infer<typeof InconclusiveOptionSchema>;

/** How discovery ended. `inconclusive` always says what was learned and what can be done next, so it is never a dead end. */
export const DiscoveryOutcomeSchema = z.discriminatedUnion('outcome', [
  z.strictObject({ outcome: z.literal('clear') }),
  z.strictObject({
    outcome: z.literal('inconclusive'),
    learned: z.string().min(1),
    options: z
      .array(InconclusiveOptionSchema)
      .min(1)
      .refine(options => new Set(options).size === options.length, { message: 'options must be unique' }),
  }),
  z.strictObject({
    outcome: z.literal('fanned-out'),
    children: z
      .array(WorkCardIdSchema)
      .min(1)
      .refine(children => new Set(children).size === children.length, { message: 'children must be unique' }),
  }),
]);
export type DiscoveryOutcome = z.infer<typeof DiscoveryOutcomeSchema>;

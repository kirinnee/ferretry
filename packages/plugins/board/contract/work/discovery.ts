/**
 * DISCOVERY: the phase between triage and the spec that nails down what triage only guessed (`work-model.md` "Discovery").
 *
 * It runs one or more INQUIRIES. There are SIX kinds (the owner's open "six or nine" question is decided as six): each
 * folded kind is a named VARIANT inside its parent's template, so a weaker model has one fewer thing to choose between.
 * It ends `clear`, `inconclusive` or `fanned-out`; it is done when no blocking assumption is left open.
 */
import { z } from 'zod';
import { type BoardResult, boardErr, boardOk } from '../refs.ts';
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
 * The most assumptions TRIAGE may raise. It is less than {@link MAX_ASSUMPTIONS} on purpose: the stored list is triage's
 * plus the ones Discovery adds, so a full triage still leaves {@link DISCOVERY_ROOM} places for what Discovery finds.
 */
export const MAX_TRIAGE_ASSUMPTIONS = 48;

/** The most assumptions the stored (tracked) list holds: triage's, then Discovery's. */
export const MAX_ASSUMPTIONS = 64;

/** The places a full triage leaves Discovery in the stored list. */
export const DISCOVERY_ROOM = MAX_ASSUMPTIONS - MAX_TRIAGE_ASSUMPTIONS;

/**
 * The longest an assumption's text is. A task row has one byte maximum (`MAX_TASK_ROW_BYTES` in the store, 256 KiB), and the
 * assumptions are stored twice (triage's, and the tracked list), so each one is a sentence, not a paragraph.
 */
export const MAX_ASSUMPTION_TEXT = 80;

/** What triage raises and discovery settles: a thing assumed true, and whether the work cannot go on if it is wrong. */
export const AssumptionSchema = z.strictObject({
  text: z.string().min(1).max(MAX_ASSUMPTION_TEXT),
  blocking: z.boolean(),
});
export type Assumption = z.infer<typeof AssumptionSchema>;

/** An assumption while discovery runs: open until an inquiry has settled it (confirmed or refuted). */
export const TrackedAssumptionSchema = AssumptionSchema.extend({ status: z.enum(['open', 'settled']).default('open') });
export type TrackedAssumption = z.infer<typeof TrackedAssumptionSchema>;

/** The tracked list: triage's assumptions and the ones discovery adds, at most {@link MAX_ASSUMPTIONS}. */
export const TrackedAssumptionsSchema = z.array(TrackedAssumptionSchema).max(MAX_ASSUMPTIONS);

/** Why a list of assumptions was not taken: it would hold more than a task stores. Nothing was cut. */
export interface AssumptionsRefusal {
  readonly code: 'too-many';
  readonly limit: number;
  readonly count: number;
  readonly reason: string;
}

const tooMany = (count: number): AssumptionsRefusal => ({
  code: 'too-many',
  limit: MAX_ASSUMPTIONS,
  count,
  reason: `a task tracks at most ${MAX_ASSUMPTIONS} assumptions, and this would be ${count}; settle or drop some first`,
});

/**
 * Start tracking triage's assumptions: all open, in order, none cut. Total: a list longer than a task stores (a caller that
 * skipped parsing; a parsed triage holds at most {@link MAX_TRIAGE_ASSUMPTIONS}) comes back as a refusal, never a throw.
 */
export const trackAssumptions = (
  assumptions: readonly Assumption[],
): BoardResult<readonly TrackedAssumption[], AssumptionsRefusal> =>
  assumptions.length > MAX_ASSUMPTIONS
    ? boardErr(tooMany(assumptions.length))
    : boardOk(assumptions.map(assumption => ({ ...assumption, status: 'open' as const })));

/**
 * What Discovery adds to the tracked list: each assumption it found that is not already there (same text), open, after
 * the ones tracked. The whole list or a refusal: when the result would pass {@link MAX_ASSUMPTIONS} nothing is added.
 */
export const addAssumptions = (
  tracked: readonly TrackedAssumption[],
  found: readonly Assumption[],
): BoardResult<readonly TrackedAssumption[], AssumptionsRefusal> => {
  const known = new Set(tracked.map(assumption => assumption.text));
  const fresh: TrackedAssumption[] = [];
  for (const assumption of found) {
    if (known.has(assumption.text)) continue;
    known.add(assumption.text);
    fresh.push({ ...assumption, status: 'open' });
  }
  const count = tracked.length + fresh.length;
  return count > MAX_ASSUMPTIONS ? boardErr(tooMany(count)) : boardOk([...tracked, ...fresh]);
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

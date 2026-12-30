import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/**
 * A FERRET ASKS FOR A DEVICE TO BE PAIRED (docs/pairing.md, "A ferret asks for a pairing"). The ferret says whose device and how much
 * it may do; the person sees ONE request in the window and in the ferret's chat; the code is made later, by the person's OWN device, on
 * the route that has always made them.
 *
 * - NOTHING ABOUT A CODE IS HERE, ON PURPOSE. Not in the ferret's call, not in its answer, not in the request. The answer a ferret reads
 *   ({@link PairAskAnswerSchema}) is a strict shape with no field a code could ride in, so a later change cannot add one by accident.
 * - THE NAME AND THE REASON ARE THE FERRET'S WORDS. They are bounded plain lines, drawn marked as the ferret's, never as Ferretry's.
 * - THE RIGHTS ARE ONLY A WISH. A ferret asks `limited` or `full`; the card opens on `limited` whatever it asked, and `full` is the
 *   person's own press.
 */

/** Every pair-ask request's raise key starts with this (Asks' table of Requests names it). */
export const PAIR_ASK_KEY_PREFIX = 'pair-ask:';

/** How long an ask waits for the person before it leaves by itself. */
export const PAIR_ASK_LIFE_MS = 15 * 60_000;

/** After a no, this ferret asks for no pairing at all for this long. */
export const PAIR_ASK_NO_HOLD_MS = 24 * 60 * 60_000;

/** The most asks open on one machine, whoever asks. */
export const PAIR_ASK_MAX_OPEN = 3;

/** The longest name and reason a ferret may send: a person reads every word of them. */
export const PAIR_ASK_NAME_MAX = 40;
export const PAIR_ASK_WHY_MAX = 200;

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(value => !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value), 'one plain line, no control characters');

export const PAIR_ASK_RIGHTS = ['limited', 'full'] as const;
export const PairAskRightsSchema = z.enum(PAIR_ASK_RIGHTS);
export type PairAskRights = z.infer<typeof PairAskRightsSchema>;

/** What a ferret sends. When the person did not say limited or full, the ferret asks the person first (the tool's words say so). */
export const PairAskInputSchema = z.strictObject({
  name: oneLine(PAIR_ASK_NAME_MAX).describe('What to call the new device, as the person said it: "anna\'s phone".'),
  rights: PairAskRightsSchema.describe(
    'limited: the device may use ferrets and look; full: everything this machine allows. The person picks again on the request.',
  ),
  why: oneLine(PAIR_ASK_WHY_MAX).describe('One sentence for the person: why this device is to be added.'),
});
export type PairAskInput = z.infer<typeof PairAskInputSchema>;

/** What the tool is for, word for word what a ferret reads. */
export const PAIR_ASK_TOOL = {
  name: 'pair_ask',
  summary:
    'Ask the owner to add a new device (a phone, a laptop) to this machine. If they did not say limited or full, ask them first. You never see or hand over a code: the owner makes it on their own screen after a passkey. You are told only that one was made, or that they said no. One open ask at a time; after a no, do not ask again.',
} as const;

/** How an ask stands, as the ferret and the card read it. */
export const PAIR_ASK_PHASES = ['open', 'made', 'declined', 'expired', 'left'] as const;
export const PairAskPhaseSchema = z.enum(PAIR_ASK_PHASES);
export type PairAskPhase = z.infer<typeof PairAskPhaseSchema>;

/**
 * The ferret's answer: a phase and a fixed sentence. `made` means a code was made on the person's screen, NEVER that a device is paired,
 * and the answer names no device. There is no field a code, a link or a picture could be put in.
 */
export const PairAskAnswerSchema = z.strictObject({
  phase: PairAskPhaseSchema,
  sentence: z.string().min(1).max(400),
});
export type PairAskAnswer = z.infer<typeof PairAskAnswerSchema>;

/** One open ask as the person's device reads it to draw the card. No code, no link: there is none yet. */
export const PairAskViewSchema = z.strictObject({
  id: z.string().min(1).max(64),
  ferret: z.string().min(1).max(256),
  name: oneLine(PAIR_ASK_NAME_MAX),
  askedRights: PairAskRightsSchema,
  why: oneLine(PAIR_ASK_WHY_MAX),
  raisedAt: InstantSchema,
  /** The Request's own id, so the chat and the list can say it is the same one. */
  ask: z.string().min(1).max(128).optional(),
});
export type PairAskView = z.infer<typeof PairAskViewSchema>;

export const PairAsksViewSchema = z.strictObject({ asks: z.array(PairAskViewSchema).max(PAIR_ASK_MAX_OPEN) });
export type PairAsksView = z.infer<typeof PairAsksViewSchema>;

/** The person's no. The yes is the mint that names the ask: it is no answer of its own. */
export const PairAskAnswerBodySchema = z.strictObject({ id: z.string().min(1).max(64), answer: z.literal('no') });
export type PairAskAnswerBody = z.infer<typeof PairAskAnswerBodySchema>;

/** The ask a mint is made for: carried by the mint request, checked on the machine. */
export const PairAskIdSchema = z.string().min(1).max(64);

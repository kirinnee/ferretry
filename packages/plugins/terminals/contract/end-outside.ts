/**
 * Ending a process OUTSIDE a ferret's own group: the person's press and the person's clean-up pass. Everything here is NEW:
 * no field is added to any answer that exists, so a page opened before this is not touched.
 *
 * A ferret that wants to end a process that is not in its own slice asks ON PURPOSE (`fy terminal end-outside`), with a
 * reason. That raises ONE Request (place `request`, default no, ends by itself after 15 minutes). The person presses yes for
 * exactly the processes the card LISTED, at the revision they READ (the just-in-time grant's rule); or the person has given
 * that ferret a pass.
 *
 * WHAT IS NEVER IN HERE: a command line, a path or an environment (a ferret's own holds its whole brief). A card shows what
 * the process MEANS first, then the kernel's short name (at most 15 letters, control signs out) and since when.
 *
 * "ENDED" MEANS SEEN GONE, never "a signal was sent": after TERM the daemon looks for up to 2 seconds whether the number
 * with that start is still there. What is still there is `left` with the reason `still-running`. THERE IS NO KILL, by press
 * or by pass: a process that ignores TERM stays, and the card says so.
 *
 * TWO ANSWER ROUTES, one per right (a route declares one capability and the Gate offers no "may this call do X" question):
 * `/answer` needs `fleet.use` and `/answer-own` needs `terminal.use`. The card names the one a YES needs (`needs`): `terminal`
 * when a row is the person's own or unclear, else `fleet`. A NO is never refused: `yes: false` on `/answer` works for every
 * card. Only a YES sent to the route the card does not name is `wrong-route`; the page shows Gate's own refusal sentence when
 * the caller lacks the right.
 */
import { AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { InstantSchema, NonNegativeIntegerSchema } from '@ferretry/std';
import { z } from 'zod';

// ─── limits and timings ──────────────────────────────────────────────────────────────────────────────────────────

/** The most processes one request names. */
export const END_OUTSIDE_MAX_PROCESSES = 50;
/** The longest reason a ferret gives: one line. */
export const END_OUTSIDE_MAX_REASON = 200;
/** A card ends by itself after this (the Request's expiry); the default is no. */
export const END_REQUEST_EXPIRES_MS = 15 * 60 * 1000;
/** After TERM the daemon looks this long whether the process is gone. No KILL follows. */
export const END_LOOK_MS = 2_000;
/** A pass ends at most this far ahead; the daemon never works out a midnight itself. */
export const CLEAN_UP_PASS_MAX_AHEAD_MS = 24 * 60 * 60 * 1000;
/** The most ferrets a pass may name. */
export const CLEAN_UP_PASS_MAX_NAMED = 50;

// ─── names ───────────────────────────────────────────────────────────────────────────────────────────────────────

const FerretRefSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/u);
/** The id of one row of one card (`p1`, `p2`, …): a yes covers these ids and no others. */
export const EndRowIdSchema = z.string().regex(/^p[1-9][0-9]{0,2}$/u);
/** One line, no control signs: a ferret's text, drawn as a quote with the ferret's name and never as a link. */
const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\u2028\u2029]+$/u, 'one line, no control signs');
/** The kernel's short name: at most 15 letters (`comm`), control signs taken out. Never a command line. */
export const ProgramNameSchema = z
  .string()
  .max(15)
  .regex(/^[^\p{Cc}\p{Cf}\u2028\u2029]*$/u, 'no control signs');

/**
 * One process a ferret names: its number and its start as the kernel counts it (`/proc/<pid>/stat` field 22, decimal).
 * The start is a CHECK ONLY: it differs from what the daemon reads = `gone`; it is never shown and never trusted.
 */
export const EndProcessRefSchema = z.strictObject({
  pid: z.number().int().min(2).max(4_194_304),
  startedAt: z.string().regex(/^[0-9]{1,20}$/u),
});
export type EndProcessRef = z.infer<typeof EndProcessRefSchema>;

// ─── the ferret's own route: POST /v1/ferrets/:ferretId/end-outside ───────────────────────────────────────────────

export const EndOutsideRequestSchema = z.strictObject({
  reason: oneLine(END_OUTSIDE_MAX_REASON),
  processes: z.array(EndProcessRefSchema).min(1).max(END_OUTSIDE_MAX_PROCESSES),
});
export type EndOutsideRequest = z.infer<typeof EndOutsideRequestSchema>;

/**
 * Why a request is refused, and nothing was asked or ended. `never-list`: a process on it can never be ended (the daemons, the
 * user's service manager, the person's login sessions, tmux, shared Chrome, voice, the tunnel): the WHOLE request is refused so a
 * ferret cannot slip one in. `no-groups`: this computer has no per-ferret groups (Linux with limits off, a Mac), so "outside"
 * cannot be told and nothing is ended. `unplaced`: a process stands in a RUNNING ferret's group but nothing can say what it is to that
 * ferret (not its own pane, not in a terminal or job scope), so it is never asked about and never signalled.
 */
export const END_OUTSIDE_REFUSALS = [
  'never-list',
  'too-many',
  'gone',
  'not-outside',
  'already-asked',
  'no-groups',
  'unplaced',
] as const;
export const EndOutsideRefusalSchema = z.enum(END_OUTSIDE_REFUSALS);
export type EndOutsideRefusal = z.infer<typeof EndOutsideRefusalSchema>;

/**
 * Why one process was left alone. There is no `killed`: this contract has no KILL. `not-covered`: it was not ended and not
 * asked to be (a refused stop, a signal that was not allowed). `unproved`: the daemon could not read what it needed (a busy
 * computer, no free file handles), so it neither signalled nor claims the process ended.
 */
export const END_LEFT_REASONS = ['still-running', 'changed', 'gone', 'never-list', 'not-covered', 'unproved'] as const;
export const EndLeftReasonSchema = z.enum(END_LEFT_REASONS);
export type EndLeftReason = z.infer<typeof EndLeftReasonSchema>;

export const EndOutsideResultSchema = z.discriminatedUnion('result', [
  /** A card is open for the person; nothing is ended until they press yes. */
  z.strictObject({ result: z.literal('asked'), ask: AskIdSchema, expiresAt: InstantSchema }),
  /** A pass held: these were ended (seen gone) and these were left, each with its number and the reason. */
  z.strictObject({
    result: z.literal('ended'),
    ended: z
      .array(z.strictObject({ pid: z.number().int(), program: ProgramNameSchema }))
      .max(END_OUTSIDE_MAX_PROCESSES),
    left: z
      .array(z.strictObject({ pid: z.number().int(), program: ProgramNameSchema, why: EndLeftReasonSchema }))
      .max(END_OUTSIDE_MAX_PROCESSES),
  }),
  /** `positions` are 1-based places in the ferret's own list (never a name or a value). */
  z.strictObject({
    result: z.literal('refused'),
    why: EndOutsideRefusalSchema,
    sentence: oneLine(400),
    positions: z
      .array(z.number().int().min(1).max(END_OUTSIDE_MAX_PROCESSES))
      .max(END_OUTSIDE_MAX_PROCESSES)
      .optional(),
  }),
]);
export type EndOutsideResult = z.infer<typeof EndOutsideResultSchema>;

// ─── what became of the last request: GET /v1/ferrets/:ferretId/end-outside ───────────────────────────────────

/**
 * What the ferret's LAST request came to, read from memory (it is gone with a daemon restart: `nothing-known`, ask again). Asks
 * delivers an answer to no ferret, so a ferret that asked reads it here with `fy terminal end-outside --status`.
 */
export const END_STATUSES = ['waiting', 'ended', 'declined', 'unanswered', 'asker-ended', 'nothing-known'] as const;
export const EndStatusKindSchema = z.enum(END_STATUSES);
export type EndStatusKind = z.infer<typeof EndStatusKindSchema>;

export const EndStatusSchema = z.strictObject({
  status: EndStatusKindSchema,
  /** One sentence, for the ferret to read: 'ended 3, 1 still running', 'the person said no', 'nobody answered'. */
  sentence: oneLine(300),
  /** For `waiting`: the card and when it ends by itself. */
  ask: AskIdSchema.optional(),
  expiresAt: InstantSchema.optional(),
  /** For `ended`: how many were seen gone, and how many were not ended (still there, changed, refused, unproved: all of them). */
  ended: z.number().int().min(0).max(END_OUTSIDE_MAX_PROCESSES).optional(),
  notEnded: z.number().int().min(0).max(END_OUTSIDE_MAX_PROCESSES).optional(),
});
export type EndStatus = z.infer<typeof EndStatusSchema>;

// ─── the card: GET /v1/end-requests ──────────────────────────────────────────────────────────────────────────────

/**
 * What a process MEANS, shown first. The page draws the sentence from this (the words live in the page, in one place):
 * `ends-ferret` "ends the ferret <name> (working now)" for a harness or a pane (an ORDINARY STOP of that ferret, not a signal,
 * so its record stays right and it can be resumed); `ferret-terminal` "a program of <name>'s terminal 2"; `own` "your own
 * program"; `left-over` "left over from the ferret <name>, which has ended"; `unclear` "unclear whose it is, so it counts as yours".
 */
export const END_MEANS = ['ends-ferret', 'ferret-terminal', 'own', 'left-over', 'unclear'] as const;
export const EndMeansSchema = z.enum(END_MEANS);
export type EndMeans = z.infer<typeof EndMeansSchema>;

/** Whose it is: another ferret (its id; the page draws the name), left over from one that has ended (proved), the person's own, or unclear (counts as theirs). */
export const END_WHOSE = ['ferret', 'left-over', 'person', 'unclear'] as const;
export const EndWhoseSchema = z.enum(END_WHOSE);
export type EndWhose = z.infer<typeof EndWhoseSchema>;

export const EndRowSchema = z.strictObject({
  id: EndRowIdSchema,
  means: EndMeansSchema,
  program: ProgramNameSchema,
  whose: EndWhoseSchema,
  /** The ferret it belongs to (or belonged to), for `ferret`, `left-over`, `ends-ferret` and `ferret-terminal`. */
  ferret: FerretRefSchema.optional(),
  /** The ferret's NAME, for the words a person reads (the id above is for the link). */
  ferretName: oneLine(80).optional(),
  /** True when this row is the ferret's own LEAD (or its lead's lead): a press would end it, and the card says so. */
  lead: z.literal(true).optional(),
  /** The number of the terminal, for `ferret-terminal`. */
  terminal: NonNegativeIntegerSchema.optional(),
  since: InstantSchema,
});
export type EndRow = z.infer<typeof EndRowSchema>;

/** The right a YES needs: `terminal` when a row is the person's own or unclear, else `fleet`. A NO needs neither. */
export const EndNeedsSchema = z.enum(['fleet', 'terminal']);
export type EndNeeds = z.infer<typeof EndNeedsSchema>;

export const EndCardSchema = z.strictObject({
  ask: AskIdSchema,
  /** Asks' version when read: the yes binds to exactly this and consumes exactly it. */
  revision: z.number().int().positive(),
  ferret: FerretRefSchema,
  /** The asking ferret's NAME, drawn as plain text with its words: the Agenda item never carries the reason. */
  askerName: oneLine(80),
  reason: oneLine(END_OUTSIDE_MAX_REASON),
  raisedAt: InstantSchema,
  expiresAt: InstantSchema,
  needs: EndNeedsSchema,
  processes: z.array(EndRowSchema).min(1).max(END_OUTSIDE_MAX_PROCESSES),
});
export type EndCard = z.infer<typeof EndCardSchema>;

export const EndRequestListSchema = z.strictObject({ cards: z.array(EndCardSchema).max(200) });
export type EndRequestList = z.infer<typeof EndRequestListSchema>;

// ─── the answer: POST /v1/end-requests/:ask/answer and /answer-own ───────────────────────────────────────────────

/** What the person saw: the ask, the revision they READ and the ids the card LISTED. Any id the card does not hold refuses the WHOLE answer. */
export const EndAnswerRequestSchema = z.strictObject({
  ask: AskIdSchema,
  revision: z.number().int().positive(),
  covers: z.array(EndRowIdSchema).min(1).max(END_OUTSIDE_MAX_PROCESSES),
  yes: z.boolean(),
});
export type EndAnswerRequest = z.infer<typeof EndAnswerRequestSchema>;

export const EndAnswerResultSchema = z.discriminatedUnion('result', [
  /** Seen gone (`ended`), gone before the press (`gone`), changed since the card (`changed`, left alone), and `left` with the reason. */
  z.strictObject({
    result: z.literal('ended'),
    ended: z.array(EndRowIdSchema).max(END_OUTSIDE_MAX_PROCESSES),
    gone: z.array(EndRowIdSchema).max(END_OUTSIDE_MAX_PROCESSES),
    changed: z.array(EndRowIdSchema).max(END_OUTSIDE_MAX_PROCESSES),
    left: z.array(z.strictObject({ id: EndRowIdSchema, why: EndLeftReasonSchema })).max(END_OUTSIDE_MAX_PROCESSES),
  }),
  z.strictObject({ result: z.literal('declined') }),
  /** The card moved since the person read it (edited, closed and raised again): nothing is ended; the card that stands now is here. */
  z.strictObject({ result: z.literal('changed'), card: EndCardSchema.optional() }),
  /** No open card by that ask (answered, expired, void after a restart, or the ferret ended). */
  z.strictObject({ result: z.literal('no-card') }),
  /** A YES sent to the route the card does not name (never a NO): `needs` names the right one, the sentence says why. */
  z.strictObject({ result: z.literal('wrong-route'), needs: EndNeedsSchema, sentence: oneLine(300) }),
]);
export type EndAnswerResult = z.infer<typeof EndAnswerResultSchema>;

// ─── the pass: GET / PUT / DELETE /v1/ferrets/:ferretId/clean-up-pass ────────────────────────────────────────────

/**
 * One ferret's pass: kept in the daemon's memory, gone at `until`, on DELETE, when the ferret ends and on a restart; it never
 * prolongs itself. It covers what is left over from ended ferrets; other ferrets only with `otherFerrets`; under that tick the
 * ferrets a PERSON started stand by name (`named`), each with its own tick, off. Unclear and the person's own: never, only one
 * by one on a card. The ferret's own lead and the lead's lead are never ended by a pass.
 */
export const CleanUpPassSchema = z.strictObject({
  until: InstantSchema,
  otherFerrets: z.boolean(),
  named: z.array(FerretRefSchema).max(CLEAN_UP_PASS_MAX_NAMED),
  givenAt: InstantSchema,
  /** How many processes this pass has ended so far. */
  ended: NonNegativeIntegerSchema,
});
export type CleanUpPass = z.infer<typeof CleanUpPassSchema>;

export const CleanUpPassViewSchema = z.strictObject({
  pass: CleanUpPassSchema.nullable(),
  /** The ferrets running now besides this one, so the tick can say how many it would reach; `null` when the list could not be read (never 0). */
  othersRunning: NonNegativeIntegerSchema.nullable(),
});
export type CleanUpPassView = z.infer<typeof CleanUpPassViewSchema>;

/** A moment, never a word: the page works it out from the DEVICE's clock and zone. */
export const CleanUpPassRequestSchema = z.strictObject({
  until: InstantSchema,
  otherFerrets: z.boolean().default(false),
  named: z.array(FerretRefSchema).max(CLEAN_UP_PASS_MAX_NAMED).default([]),
});
export type CleanUpPassRequest = z.input<typeof CleanUpPassRequestSchema>;

export const CLEAN_UP_PASS_REFUSALS = [
  'too-long',
  'past',
  'named-without-tick',
  'own-lead',
  'not-running',
  'lineage-unknown',
  'changed-meanwhile',
] as const;
export const CleanUpPassRefusalSchema = z.enum(CLEAN_UP_PASS_REFUSALS);
export type CleanUpPassRefusal = z.infer<typeof CleanUpPassRefusalSchema>;

export const CleanUpPassResultSchema = z.discriminatedUnion('result', [
  z.strictObject({ result: z.literal('given'), pass: CleanUpPassSchema }),
  z.strictObject({ result: z.literal('refused'), why: CleanUpPassRefusalSchema, sentence: oneLine(300) }),
]);
export type CleanUpPassResult = z.infer<typeof CleanUpPassResultSchema>;

export const CleanUpPassRemovedSchema = z.strictObject({ result: z.enum(['taken-back', 'none']) });
export type CleanUpPassRemoved = z.infer<typeof CleanUpPassRemovedSchema>;

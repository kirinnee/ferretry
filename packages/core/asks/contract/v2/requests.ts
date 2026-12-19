import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { storableText, UNSTORABLE_TEXT_MESSAGE } from './text.ts';
import { MAX_TITLE } from './input.ts';
import type { AgendaAction } from './topics.ts';

/**
 * REQUESTS (Work model, 17 Dec: ferretry-work.pages.dev /asks#requests, /asks#places).
 *
 * A Request is an agenda that blocks work: only the owner can unblock it. It is NOT a third object; it is an agenda that carries a
 * `request` block (the fields below), so a row written before the block read with none. Every Request states when it ends and what
 * happens then (`default`); the default is NEVER an implicit yes. All the rules here are pure: the daemon CALLS them.
 */

/** Where an ask lands: the Requests modal, the one Inbox, or the Log (never pushed). */
export const REQUEST_PLACES = ['request', 'inbox', 'log'] as const;
export const RequestPlaceSchema = z.enum(REQUEST_PLACES);
export type RequestPlace = z.infer<typeof RequestPlaceSchema>;

/**
 * What happens at expiry. There is no "yes", "allow" or "approve": a default that answers for the owner does not exist, so the
 * contract cannot express one. `use-option:<id>` names an option of the round's choice (checked against it at the write).
 */
export const RequestDefaultSchema = z
  .string()
  .regex(
    /^(deny|park|wait-for-reset|fail|use-option:[a-z][a-z0-9-]{0,39})$/u,
    'the default is deny, park, wait-for-reset, fail or use-option:<id>; a Request never says yes for the owner',
  );
export type RequestDefault = z.infer<typeof RequestDefaultSchema>;

/** The four loudest kinds and the codes skip the push cap; every other cause is "other". */
export const REQUEST_CAUSES = ['code', 'daemon-down', 'disk-full', 'unknown-device', 'other'] as const;
export const RequestCauseSchema = z.enum(REQUEST_CAUSES);
export type RequestCause = z.infer<typeof RequestCauseSchema>;

/** At most one urgent push per cause (problem key) in this many milliseconds (10 minutes). */
export const PUSH_CAP_MS = 10 * 60 * 1000;
/** The most ferrets one Request lists as waiting (a join past it is still the same Request). */
export const MAX_WAITING = 50;

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]*$/u, 'one line')
    .refine(storableText, UNSTORABLE_TEXT_MESSAGE);

/**
 * A risky yes needs a match: the owner types `text` (the branch name of a force-push) and only then is the option `yes` accepted. The
 * option must belong to the round's choice, and a match-gated yes can never be a default.
 */
export const RequestMatchSchema = z.strictObject({
  yes: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u),
  text: line(200),
});
export type RequestMatch = z.infer<typeof RequestMatchSchema>;

/** One problem has ONE key: a sign-in is keyed by place and account (see {@link signInProblemKey}). */
export const ProblemKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9:_./@-]{0,191}$/u, 'a problem key is 1 to 192 characters');

/** The request fields a writer states. `topic` is the agenda's own topic; `pushUntil` is the expiry, so neither is written twice. */
export const RequestInputSchema = z.strictObject({
  place: RequestPlaceSchema.default('inbox'),
  expiresAt: InstantSchema,
  default: RequestDefaultSchema,
  problemKey: ProblemKeySchema,
  /** The login the Request is about (a harness, tool, site or command-line login), when it is about one. */
  login: line(120).optional(),
  cause: RequestCauseSchema.default('other'),
  match: RequestMatchSchema.optional(),
  /** What a yes unlocks, in one line (the modal shows it). */
  unlocks: line(MAX_TITLE).optional(),
  /** What Undo does after a yes, when undo is possible. */
  undo: line(MAX_TITLE).optional(),
});
export type RequestInput = z.input<typeof RequestInputSchema>;
export type RequestFields = z.output<typeof RequestInputSchema>;

/** What is stored in `ask_objects.request_json` (the fields, plus what the daemon adds). */
export const StoredRequestSchema = RequestInputSchema.extend({
  /** The ferrets (or daemon parts) waiting on this problem, the first being the one that raised it. */
  waiting: z.array(z.string().min(1).max(256)).min(1).max(MAX_WAITING),
  /** The lead that promoted a ferret's raise (once). */
  promotedBy: z.string().min(1).max(256).optional(),
  /** Set once, when the expiry applied the default. */
  expired: z.strictObject({ at: InstantSchema, default: RequestDefaultSchema }).optional(),
});
export type StoredRequest = z.infer<typeof StoredRequestSchema>;

/** What a read says of a Request (the Requests modal and E21's list draw it). */
export interface RequestRead {
  readonly place: RequestPlace;
  readonly expiresAt: string;
  /** The push lives exactly as long as the Request: a dead prompt never arrives late. */
  readonly pushUntil: string;
  readonly default: RequestDefault;
  readonly problemKey: string;
  readonly cause: RequestCause;
  readonly login?: string;
  readonly match?: RequestMatch;
  readonly unlocks?: string;
  readonly undo?: string;
  readonly waiting: readonly string[];
  readonly promotedBy?: string;
  readonly expired?: { readonly at: string; readonly default: RequestDefault };
}

/** One row of the stack: soonest expiry first. */
export interface RequestSummary {
  readonly id: string;
  readonly title: string;
  readonly topic: string;
  readonly expiresAt: string;
  readonly default: RequestDefault;
  readonly cause: RequestCause;
  readonly login?: string;
  readonly unlocks?: string;
  readonly waiting: number;
  readonly urgency: number;
}

export const readOfRequest = (stored: StoredRequest): RequestRead => ({
  place: stored.place,
  expiresAt: stored.expiresAt,
  pushUntil: stored.expiresAt,
  default: stored.default,
  problemKey: stored.problemKey,
  cause: stored.cause,
  ...(stored.login === undefined ? {} : { login: stored.login }),
  ...(stored.match === undefined ? {} : { match: stored.match }),
  ...(stored.unlocks === undefined ? {} : { unlocks: stored.unlocks }),
  ...(stored.undo === undefined ? {} : { undo: stored.undo }),
  waiting: stored.waiting,
  ...(stored.promotedBy === undefined ? {} : { promotedBy: stored.promotedBy }),
  ...(stored.expired === undefined ? {} : { expired: stored.expired }),
});

/** The key of a sign-in Request: one per place and account, whatever the number of ferrets waiting. */
export const signInProblemKey = (place: string, account: string): string => `signin:${place}:${account}`;

/** The daemon parts that may set `place: request`: Warden, the board, logins, detected prompts, held changes and health checks. */
export const REQUEST_RAISERS: ReadonlySet<string> = new Set([
  'warden',
  'board',
  'vault',
  'accounts',
  'logins',
  'runtimes',
  'terminals',
]);

/** Why a ferret, the owner or an unknown plugin may not raise a Request, or `undefined`. A ferret's raise lands in the Inbox. */
export function raiserProblem(
  place: RequestPlace,
  who: { readonly raisedBy: 'human' | 'agent' | 'daemon' },
  caller: string,
): string | undefined {
  if (place !== 'request') return undefined;
  if (who.raisedBy === 'daemon' && REQUEST_RAISERS.has(caller)) return undefined;
  return who.raisedBy === 'agent'
    ? 'a ferret cannot raise a Request: its raise lands in the Inbox, and its lead may promote it once'
    : 'only a fixed daemon part (Warden, the board, logins, detected prompts, held changes, health checks) raises a Request';
}

/** Why the fields do not fit the round they are written with, or `undefined`: a future expiry, a default and a match that belong to the choice. */
export function requestProblem(request: RequestFields, action: AgendaAction, now: string): string | undefined {
  if (request.expiresAt <= now) return 'a Request expires in the future';
  const options = action.type === 'choice' ? action.options.map(option => option.id) : [];
  if (request.default.startsWith('use-option:')) {
    const option = request.default.slice('use-option:'.length);
    if (!options.includes(option))
      return `the default ${request.default} is not an option of this round (${options.join(', ') || 'none'})`;
    if (request.match !== undefined) return 'a Request that needs a match cannot have an option as its default';
  }
  if (request.match !== undefined && !options.includes(request.match.yes))
    return `the match guards the option ${request.match.yes}, which this round does not offer`;
  return undefined;
}

/** Why a reply is refused for want of the match, or `undefined`. The match is typed in full, never approximated. */
export function matchProblem(
  request: StoredRequest | undefined,
  choice: string | undefined,
  typed: string | undefined,
): string | undefined {
  if (request?.match === undefined || choice !== request.match.yes) return undefined;
  return typed === request.match.text
    ? undefined
    : `this yes needs a match: type ${request.match.text} exactly to confirm`;
}

/** What expiry answers for the owner: never an approval. A park, a wait or a fail is "needs-info" or "reject" and says which default it was. */
export function expiryAnswer(def: RequestDefault): {
  readonly effect: 'reject' | 'needs-info' | 'choose';
  readonly choice?: string;
  readonly text: string;
} {
  const text = `expired: ${def} was used`;
  if (def.startsWith('use-option:')) return { effect: 'choose', choice: def.slice('use-option:'.length), text };
  return { effect: def === 'deny' || def === 'fail' ? 'reject' : 'needs-info', text };
}

/** Whether a Request may be pushed now: the cap is one urgent push per cause per {@link PUSH_CAP_MS}, and the loud causes skip it. */
export function pushVerdict(
  cause: RequestCause,
  lastPushAt: string | undefined,
  now: string,
): { readonly push: true } | { readonly push: false; readonly again: string } {
  if (cause !== 'other' || lastPushAt === undefined) return { push: true };
  const again = new Date(Date.parse(lastPushAt) + PUSH_CAP_MS).toISOString();
  return again <= now ? { push: true } : { push: false, again };
}

/** The ways a cause can end on its own (the Request ends with a reason the owner can read). */
export const END_REASONS = ['reset', 'signed-in-elsewhere', 'resolved', 'cleared'] as const;
export const EndReasonSchema = z.enum(END_REASONS);
export type EndReason = z.infer<typeof EndReasonSchema>;

/** What a lead sends to promote a ferret's raise to a Request: the fields, once per agenda. */
export const PromoteSchema = z.strictObject({ request: RequestInputSchema.omit({ place: true }) });
export type Promote = z.input<typeof PromoteSchema>;

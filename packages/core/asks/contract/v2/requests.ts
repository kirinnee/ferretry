import { type Instant, InstantSchema } from '@ferretry/std';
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
const OptionIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u);

export const RequestMatchSchema = z.strictObject({
  yes: OptionIdSchema,
  text: line(200),
});
export type RequestMatch = z.infer<typeof RequestMatchSchema>;

/** The most options one Request may name as a yes. */
export const MAX_YES = 8;

/** One problem has ONE key: a sign-in is keyed by place and account (see {@link signInProblemKey}). */
export const ProblemKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9:_./@-]{0,191}$/u, 'a problem key is 1 to 192 characters');

/**
 * The expiry of a Request that never expires (the spec's "none": daemon down, disk full, an unknown device, a loosened limit, a spec
 * approval, a stopped task that blocks a chain, a merge that frees one, the Warden that keeps trying). It is stored as the word itself,
 * and it sorts AFTER every instant (`n` follows `2`), so the stores' own comparisons need no special case: the stack lists it last, the
 * sweeps' `expires_at <= now` never reaches it, a join's `expires_at > now` always does. See {@link neverProblem} for who may use it.
 */
export const NEVER_EXPIRES = 'never';
/**
 * The kinds of Request the spec gives no expiry, named exactly. Three are causes of their own (`daemon-down`, `disk-full`, `unknown-device`:
 * {@link NEVER_CAUSES}); the other five share the cause `other`, so they are told apart by `kind`. Nothing else may never expire: a code, an
 * approval a ferret waits on and every other Request name when they end.
 */
export const NO_EXPIRY_KINDS = [
  'loosened-limit',
  'spec-approval',
  'stopped-task',
  'chain-merge',
  'warden-retry',
] as const;
export const NoExpiryKindSchema = z.enum(NO_EXPIRY_KINDS);
export type NoExpiryKind = z.infer<typeof NoExpiryKindSchema>;
/** The causes that never expire. */
export const NEVER_CAUSES: ReadonlySet<string> = new Set(['daemon-down', 'disk-full', 'unknown-device']);

export const RequestExpirySchema = z.union([InstantSchema, z.literal(NEVER_EXPIRES)]);
export type RequestExpiry = z.infer<typeof RequestExpirySchema>;

/** The request fields a writer states. `topic` is the agenda's own topic; `pushUntil` is the expiry, so neither is written twice. */
export const RequestInputSchema = z.strictObject({
  place: RequestPlaceSchema.default('inbox'),
  /**
   * When it ends: an instant, or {@link NEVER_EXPIRES}. A fixed daemon part may OMIT it for a Request in the Requests whose default is
   * `wait-for-reset` (the daemon stores the word `never`); every other Request names an instant (see {@link expiryOf}).
   */
  expiresAt: RequestExpirySchema.optional(),
  default: RequestDefaultSchema,
  problemKey: ProblemKeySchema,
  /** The login the Request is about (a harness, tool, site or command-line login), when it is about one. */
  login: line(120).optional(),
  cause: RequestCauseSchema.default('other'),
  /** Which of the {@link NO_EXPIRY_KINDS} a Request of the cause `other` is: the only way it may leave its expiry out or say `never`. */
  kind: NoExpiryKindSchema.optional(),
  /**
   * WHICH options of a choice round are a yes. A choice has no built-in yes, so the contract names them: a Request never defaults to one
   * (see {@link requestProblem}) and a late joiner is only `covered` by the owner choosing one. Required for a choice round (it defaults
   * to the option the `match` guards); a round that is not a choice has none.
   */
  yes: z.array(OptionIdSchema).min(1).max(MAX_YES).optional(),
  match: RequestMatchSchema.optional(),
  /** What a yes unlocks, in one line (the modal shows it). */
  unlocks: line(MAX_TITLE).optional(),
  /** What Undo does after a yes, when undo is possible. */
  undo: line(MAX_TITLE).optional(),
});
export type RequestInput = z.input<typeof RequestInputSchema>;
/** The fields as stored and judged: the expiry is always there (an instant or `never`, see {@link expiryOf}). */
export type RequestFields = Omit<z.output<typeof RequestInputSchema>, 'expiresAt'> & {
  readonly expiresAt: RequestExpiry;
};

/** What is stored in `ask_requests.request_json` (the fields, plus what the daemon adds). */
export const StoredRequestSchema = RequestInputSchema.extend({
  expiresAt: RequestExpirySchema,
  /** The ferrets (or daemon parts) waiting on this problem, the first being the one that raised it. */
  waiting: z.array(z.string().min(1).max(256)).min(1).max(MAX_WAITING),
  /** The lead that promoted a ferret's raise (once). */
  promotedBy: z.string().min(1).max(256).optional(),
  /** Set once, when the expiry applied the default. */
  expired: z.strictObject({ at: InstantSchema, default: RequestDefaultSchema }).optional(),
  /** Set once, when its cause ended after the owner had answered it: it no longer joins a raise or covers a late joiner. */
  ended: z.strictObject({ at: InstantSchema, reason: z.string().min(1).max(64) }).optional(),
});
export type StoredRequest = z.infer<typeof StoredRequestSchema>;

/** What a read says of a Request (the Requests modal and E21's list draw it). */
export interface RequestRead {
  readonly place: RequestPlace;
  /** An instant, or `never`. */
  readonly expiresAt: string;
  /** The push lives exactly as long as the Request: a dead prompt never arrives late. */
  readonly pushUntil: string;
  readonly default: RequestDefault;
  readonly problemKey: string;
  readonly cause: RequestCause;
  readonly kind?: NoExpiryKind;
  readonly login?: string;
  /** The options of the round that are a yes (none on a round that is not a choice). */
  readonly yes: readonly string[];
  readonly match?: RequestMatch;
  readonly unlocks?: string;
  readonly undo?: string;
  readonly waiting: readonly string[];
  readonly promotedBy?: string;
  readonly expired?: { readonly at: string; readonly default: RequestDefault };
  readonly ended?: { readonly at: string; readonly reason: string };
}

/** One row of the stack: soonest expiry first. */
export interface RequestSummary {
  readonly id: string;
  readonly title: string;
  /** The topic it is on; the Request's own id when it has none (raised while topics were off). */
  readonly topic: string;
  readonly expiresAt: string;
  readonly default: RequestDefault;
  readonly cause: RequestCause;
  readonly login?: string;
  readonly unlocks?: string;
  /** What Undo does after a yes, when undo is possible (E21's list draws it). */
  readonly undo?: string;
  readonly waiting: number;
  readonly urgency: number;
}

/** The options of a Request that are a yes: the ones it names, else the one its match guards, else none. */
export const yesOf = (request: Pick<RequestFields, 'yes' | 'match'>): readonly string[] =>
  request.yes ?? (request.match === undefined ? [] : [request.match.yes]);

/** Whether an answer is a yes: the owner CHOSE one of the Request's yes options. A got-it, a form, a refusal, a dismissal and any other option never are. */
export const isYes = (
  request: Pick<RequestFields, 'yes' | 'match'>,
  answer: { readonly effect: string; readonly choice?: string | undefined } | undefined,
): boolean => answer?.effect === 'choose' && answer.choice !== undefined && yesOf(request).includes(answer.choice);

export const readOfRequest = (stored: StoredRequest): RequestRead => ({
  place: stored.place,
  expiresAt: stored.expiresAt,
  pushUntil: stored.expiresAt,
  default: stored.default,
  problemKey: stored.problemKey,
  cause: stored.cause,
  ...(stored.kind === undefined ? {} : { kind: stored.kind }),
  yes: yesOf(stored),
  ...(stored.login === undefined ? {} : { login: stored.login }),
  ...(stored.match === undefined ? {} : { match: stored.match }),
  ...(stored.unlocks === undefined ? {} : { unlocks: stored.unlocks }),
  ...(stored.undo === undefined ? {} : { undo: stored.undo }),
  waiting: stored.waiting,
  ...(stored.promotedBy === undefined ? {} : { promotedBy: stored.promotedBy }),
  ...(stored.expired === undefined ? {} : { expired: stored.expired }),
  ...(stored.ended === undefined ? {} : { ended: stored.ended }),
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
  // The kernel: it asks the owner about an edit it holds (a configuration change that loosens what the machine allows).
  'kernel',
  // Every yes is a Request (owner, 28 Dec 2026): a merge, a push or a GitHub command that stands at Ask me, and a tool a ferret asks for.
  // Each is named: no plugin gets this by a pattern, so a plugin from outside can never open the window.
  'git-accounts',
  'tools',
  // A ferret's ask for a device to be added: the person's own press opens their Add a device screen (docs/pairing.md).
  'access',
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

/** Why the fields do not fit the round they are written with, or `undefined`: a future expiry, then {@link roundProblem}. */
export function requestProblem(request: RequestFields, action: AgendaAction, now: string): string | undefined {
  if (request.expiresAt <= now) return 'a Request expires in the future';
  return neverProblem(request) ?? roundProblem(request, action);
}

/**
 * Why a Request that never expires is not allowed, or `undefined`. It lives in the owner's Requests (`place: request`, which only a fixed
 * daemon part writes, so a ferret's raise, kept at 24 hours, can never be one) and nothing is ever applied to it: its only default is
 * `wait-for-reset`, "stay until the cause ends". It is the rule of EVERY write, like {@link roundProblem}.
 */
export function neverProblem(
  request: Pick<RequestFields, 'expiresAt' | 'place' | 'default'> & Partial<Pick<RequestFields, 'cause' | 'kind'>>,
): string | undefined {
  if (request.expiresAt !== NEVER_EXPIRES) return undefined;
  if (!NEVER_CAUSES.has(request.cause ?? 'other') && request.kind === undefined)
    return `a ${request.cause ?? 'other'} Request names when it ends: only daemon down, disk full, an unknown device or a kind (${NO_EXPIRY_KINDS.join(', ')}) never expires`;
  if (request.place !== 'request') return 'a Request that never expires lives in the Requests (place: request)';
  return request.default === 'wait-for-reset'
    ? undefined
    : 'a Request that never expires has nothing to default to: its default is wait-for-reset (it stays until its cause ends)';
}

/**
 * The expiry a Request is written with, or why it may not be: the ONE rule of the expiry's spelling, called before a raise joins or makes
 * anything. A ferret's raise and a lead's promotion (`ferret`) name an instant, and it is kept at 24 hours; `never` and an omitted expiry
 * are refused. A fixed daemon part (`part`) may omit it, which is `never`, only where `never` is allowed ({@link neverProblem}); any other
 * Request names an instant.
 */
export function expiryOf(
  request: {
    readonly expiresAt?: string | undefined;
    readonly place?: RequestPlace;
    readonly default: string;
    readonly cause?: RequestCause;
    readonly kind?: NoExpiryKind | undefined;
  },
  by: 'part' | 'ferret',
): { readonly expiresAt: RequestExpiry } | { readonly problem: string } {
  const given = request.expiresAt;
  if (by === 'ferret' && (given === undefined || given === NEVER_EXPIRES))
    return {
      problem:
        'a ferret names when its Request ends (expiresAt, an instant: it is kept at 24 hours); only a fixed daemon part may omit it or say never',
    };
  const expiresAt = (given ?? NEVER_EXPIRES) as RequestExpiry;
  const place = request.place ?? 'inbox';
  const problem = neverProblem({
    expiresAt,
    place,
    default: request.default,
    ...(request.cause === undefined ? {} : { cause: request.cause }),
    ...(request.kind === undefined ? {} : { kind: request.kind }),
  });
  if (problem !== undefined)
    return {
      problem:
        given === undefined
          ? `a Request names when it ends (expiresAt); it may be left out only in the Requests with the default wait-for-reset (${problem})`
          : problem,
    };
  return { expiresAt };
}

/**
 * Whether the default, the yes options and the match belong to the round, or why not. It is the rule of EVERY write of the round (the
 * first, a promotion, a whole write by the raiser, the round after a reply), never only the first one: a round that drops an option
 * the Request names is refused. A choice names which of its options are a yes, and a Request NEVER defaults to one, so an expiry
 * cannot answer yes for the owner.
 */
export function roundProblem(request: RequestFields, action: AgendaAction): string | undefined {
  const options = action.type === 'choice' ? action.options.map(option => option.id) : [];
  const yes = yesOf(request);
  if (request.default.startsWith('use-option:')) {
    const option = request.default.slice('use-option:'.length);
    if (!options.includes(option))
      return `the default ${request.default} is not an option of this round (${options.join(', ') || 'none'})`;
    if (request.match !== undefined) return 'a Request that needs a match cannot have an option as its default';
    if (yes.includes(option)) return `the default ${request.default} is a yes: a Request never says yes for the owner`;
  }
  if (request.match !== undefined && !options.includes(request.match.yes))
    return `the match guards the option ${request.match.yes}, which this round does not offer`;
  if (action.type !== 'choice')
    return yes.length === 0 ? undefined : 'yes names options of a choice, and this round is not one';
  if (yes.length === 0) return 'a choice Request names which options are a yes (yes: [...])';
  const missing = yes.find(option => !options.includes(option));
  if (missing !== undefined) return `the yes option ${missing} is not an option of this round (${options.join(', ')})`;
  if (request.match !== undefined && !yes.includes(request.match.yes))
    return `the match guards ${request.match.yes}, which is not in yes`;
  return undefined;
}

/** A Request only the owner answers: one in the Requests, or one whose default already ran (its waiting ferrets act on any answer). */
export const ownerOnly = (request: Pick<StoredRequest, 'place'>, expiredAt: string | null): boolean =>
  request.place === 'request' || expiredAt !== null;

/** What every other caller is told when it answers a Request. */
export const LEAD_CANNOT_ANSWER = 'A lead cannot answer a Request: only the owner can';

/** The problem keys several ferrets raise for one cause by design (a sign-in is one per place and account): any ferret may join them. */
export const sharedProblemKey = (key: string): boolean => key.startsWith('signin:');

/**
 * THE JOIN RULE of a keyed Request, said once: a daemon part (and the owner's own raise path) joins ONLY a row a daemon part raised
 * (`from_ferret` is null). A row a ferret raised, promoted by its lead or not, NEVER shares a yes with a part: problem keys are free text a
 * ferret (or its lead, in a promotion) chooses, `signin:` and `warden:npm-publish` alike, so the part always makes its OWN Request and
 * the owner's yes to a ferret's question never covers it. A promotion moves a ferret's row to the owner's Requests and nothing more.
 * The SQL of `planKeyed` spells this same predicate (`a.from_ferret IS NULL`) and the service calls this one on what it returns.
 */
export const daemonMayJoin = (raisedByFerret: string | null): boolean => raisedByFerret === null;

/** What a lead is told when it promotes a ferret's raise on a key only a daemon part may raise (a sign-in). */
export const SHARED_KEY_PROMOTION =
  'A sign-in key is raised by the logins part only: a lead cannot promote an agenda onto it';

/** The longest a ferret's own raise may wait for its expiry (24 hours): a stale row of its own cannot hold a key for months. */
export const FERRET_EXPIRY_MS = 24 * 60 * 60 * 1000;

/** The expiry a ferret's raise (or a lead's promotion) is kept at: what it asked, or {@link FERRET_EXPIRY_MS} from now when that is further out. */
export const ferretExpiry = (expiresAt: RequestExpiry, now: string): Instant => {
  const bound = new Date(Date.parse(now) + FERRET_EXPIRY_MS).toISOString() as Instant;
  return expiresAt > bound ? bound : (expiresAt as Instant);
};

/** What a lead is told when it closes a Request. */
export const LEAD_CANNOT_CLOSE = 'A lead cannot close a Request: only the owner can';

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

/** What a late press on a Request that ran out of time is told, by the daemon and by the page. */
export const REQUEST_ENDED = 'This request has ended: its time ran out. Nothing was done.';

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

/** What ending a Request answers: that it ended, or why nothing was (it was already answered or closed). */
export type RequestEnded = { readonly ended: true } | { readonly ended: false; readonly reason: string };

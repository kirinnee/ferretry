import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { MAX_AGENDA_FIELDS, type AgendaFormField } from '../snapshot/agenda.ts';
import { sha256Hex } from '../snapshot/sha256.ts';
import { AskIdSchema, RaiseKeySchema, type AskId } from './ids.ts';
import { type RequestRead, RequestInputSchema } from './requests.ts';
import { requireOwner } from './authority.ts';
import type { AskRow } from './find.ts';
import type { ItemPage } from './item-page.ts';
import type { HungAct } from './hung.ts';
import type { ShownRequest } from './request-end.ts';
import { UNSTORABLE_TEXT_MESSAGE, storableText } from './text.ts';
import {
  type AnswerInput,
  type CloseReason,
  AnswerInputSchema,
  MAX_CONTEXT,
  MAX_OPTION,
  MAX_OPTION_DETAIL,
  MAX_OPTIONS,
  MAX_TITLE,
  MAX_WHY,
  WrittenFormFieldSchema,
} from './input.ts';

/**
 * TWO OBJECTS (Work model, 16 Dec: ferretry-work.pages.dev /model#objects, /asks#agendas, /asks#topics).
 *
 * - A TOPIC is the long-running record: a premise, a context and free-form TABS. It has no type and no action.
 * - An AGENDA is one ask or one update: it names its topic, carries a thread of ROUNDS and always has an action.
 *
 * Both are ask-store items (kinds `topic` and `agenda`, so an `AskRef` already stored elsewhere stays valid) and both are
 * written WHOLE: the writer sends the whole document with the etag it read, never a fragment. All their prose is Durian Markdown.
 */

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\r\n]*$/u, 'one line')
    .refine(storableText, UNSTORABLE_TEXT_MESSAGE);

const SLUG = /^[a-z][a-z0-9-]{0,39}$/u;

/** The etag a whole write must carry: the id and version `show` printed (`A12.v3`). */
export const WriteEtagSchema = z
  .string()
  .regex(/^A[1-9][0-9]{0,14}\.v[1-9][0-9]{0,9}$/u, 'the etag is the one a read printed');

export const MAX_TOPIC_TABS = 24;
export const MAX_TAB_BODY = 200_000;
/** All the tabs of one topic together (the bound a raise gives an ask's tabs, doubled for the richer shape). */
export const MAX_TOPIC_TABS_TOTAL = 400_000;
/** The most a topic or agenda FILE may hold, in bytes: the tabs at four bytes a character, doubled for the YAML around them, rounded up. The CLI refuses a larger file before parsing. */
export const MAX_OBJECT_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_AGENDA_ROUNDS = 20;
export const MAX_AGENDA_TASKS = 50;
export const MAX_AGENDA_ARTIFACTS = 20;

/** A tab: `type` is free text (status, summary, history, explainer, …), never a fixed list. */
export const TopicTabSchema = z.strictObject({
  id: z.string().regex(SLUG, 'a tab id is lowercase letters, digits and - (up to 40)'),
  title: oneLine(80),
  type: oneLine(40),
  body: z.string().max(MAX_TAB_BODY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
});
export type TopicTab = z.infer<typeof TopicTabSchema>;

/** The longest goal of a topic. */
export const MAX_TOPIC_GOAL = 200;

export const TopicPinSchema = z.strictObject({
  id: z.string().regex(SLUG, 'a pin id is lowercase letters, digits and - (up to 40)'),
  text: oneLine(200),
});

/** What a topic says. No type, no action, no stage. */
export const TopicBodySchema = z
  .strictObject({
    title: oneLine(MAX_TITLE),
    /**
     * What the topic is for, in one line; none is fine. A whole write that leaves it out KEEPS the stored one (a file written before the field
     * was there cannot erase it), and an empty one takes it away.
     */
    goal: z
      .string()
      .trim()
      .max(MAX_TOPIC_GOAL)
      .regex(/^[^\r\n]*$/u, 'one line')
      .refine(storableText, UNSTORABLE_TEXT_MESSAGE)
      .optional(),
    premise: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
    context: z.string().max(MAX_CONTEXT).refine(storableText, UNSTORABLE_TEXT_MESSAGE).default(''),
    tabs: z.array(TopicTabSchema).max(MAX_TOPIC_TABS),
    /** Absent until the owner answers; readers treat absence as ask. */
    autonomy: z.enum(['own', 'ask']).optional(),
    pinned: z.array(TopicPinSchema).max(12).default([]),
  })
  .superRefine((topic, context) => {
    if (new Set(topic.pinned.map(pin => pin.id)).size !== topic.pinned.length)
      context.addIssue({ code: 'custom', path: ['pinned'], message: 'pin ids must be unique' });
    const ids = topic.tabs.map(tab => tab.id);
    if (new Set(ids).size !== ids.length)
      context.addIssue({ code: 'custom', path: ['tabs'], message: 'tab ids must be unique' });
    if (topic.tabs.reduce((sum, tab) => sum + tab.body.length, 0) > MAX_TOPIC_TABS_TOTAL)
      context.addIssue({
        code: 'custom',
        path: ['tabs'],
        message: `the tabs together hold at most ${MAX_TOPIC_TABS_TOTAL} characters`,
      });
  });
export type TopicBody = z.infer<typeof TopicBodySchema>;
export type TopicBodyInput = z.input<typeof TopicBodySchema>;

/** Owner shortcuts narrow the whole-write route to an owner, even when the requested value is unchanged. */
export const TOPIC_OWNER_WRITE_HEADER = 'x-fy-topic-owner-write';

type TopicPreferences = Pick<TopicBodyInput, 'autonomy' | 'pinned'>;

/** Effective autonomy is conservative until the owner answers. */
export const topicAutonomy = (body: TopicPreferences): 'own' | 'ask' => body.autonomy ?? 'ask';
export const autonomyAnswered = (body: TopicPreferences): boolean => body.autonomy !== undefined;

/** Whole writes may carry the owner's fields unchanged; only the owner may change them, including on create. */
export function requireTopicPreferences(by: string, written: TopicPreferences, stored: TopicPreferences = {}): void {
  if (
    written.autonomy !== stored.autonomy ||
    JSON.stringify(written.pinned ?? []) !== JSON.stringify(stored.pinned ?? [])
  )
    requireOwner(by, 'Changing topic autonomy or pinned suggestions');
}

/** A topic is created without an etag and replaced with the one it read: PUT the whole document. */
export const TopicCreateSchema = z.strictObject({
  topic: TopicBodySchema,
  urgency: z.number().int().min(0).max(3).default(1),
  /** `--new`, with or without `--reason "<why>"`: another one than those this ferret has, so nothing is compared. */
  newItem: z
    .strictObject({
      reason: z.string().trim().min(1).max(240).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
    })
    .optional(),
});
export type TopicCreate = z.input<typeof TopicCreateSchema>;

export const TopicReplaceSchema = z.strictObject({ etag: WriteEtagSchema, topic: TopicBodySchema });
export type TopicReplace = z.input<typeof TopicReplaceSchema>;

// ─── agenda ───────────────────────────────────────────────────────────────────────────────────────────────────

export const ChoiceOptionSchema = z.strictObject({
  id: z.string().regex(SLUG, 'an option id is lowercase letters, digits and - (up to 40)'),
  label: oneLine(MAX_OPTION),
  detail: oneLine(MAX_OPTION_DETAIL).optional(),
});
export type ChoiceOption = z.infer<typeof ChoiceOptionSchema>;

/** A form field an agenda carries: its id is the key of the answer's value, so it uses the answer's own key shape. */
export const AgendaFieldSchema = WrittenFormFieldSchema.refine(field => /^[a-z][a-z0-9_]{0,31}$/u.test(field.id), {
  path: ['id'],
  message: 'an agenda form field id is a lowercase letter, then letters, digits or _ (up to 32)',
});

/**
 * What the owner does. ALWAYS present: `got-it`, `later` (today's snooze), a `choice` that names its options (and the one
 * recommended with the reason, where the writer has one), or a `form`.
 */
export const AgendaActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('got-it') }),
  z.strictObject({ type: z.literal('later') }),
  z
    .strictObject({
      type: z.literal('choice'),
      options: z.array(ChoiceOptionSchema).min(2).max(MAX_OPTIONS),
      /** The option the writer would take, and why; left out where it has none. */
      recommended: z.string().regex(SLUG).optional(),
      why: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
    })
    .superRefine((action, context) => {
      const ids = action.options.map(option => option.id);
      if (new Set(ids).size !== ids.length)
        context.addIssue({ code: 'custom', path: ['options'], message: 'option ids must be unique' });
      const labels = action.options.map(option => option.label);
      if (new Set(labels).size !== labels.length)
        context.addIssue({ code: 'custom', path: ['options'], message: 'option labels must be unique' });
      if (action.recommended !== undefined && !ids.includes(action.recommended))
        context.addIssue({
          code: 'custom',
          path: ['recommended'],
          message: 'the recommended option must be one of the options',
        });
    }),
  z
    .strictObject({ type: z.literal('form'), fields: z.array(AgendaFieldSchema).min(1).max(MAX_AGENDA_FIELDS) })
    .superRefine((action, context) => {
      const ids = action.fields.map(field => field.id);
      if (new Set(ids).size !== ids.length)
        context.addIssue({ code: 'custom', path: ['fields'], message: 'field ids must be unique' });
    }),
]);
export type AgendaAction = z.infer<typeof AgendaActionSchema>;

/** One round of the thread, as a writer states it: its own action and what happens after the reply. */
export const AgendaRoundWriteSchema = z.strictObject({
  action: AgendaActionSchema,
  after: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
});
export type AgendaRoundWrite = z.infer<typeof AgendaRoundWriteSchema>;

/** What the owner replied in a round: frozen when the thread moves on, so no writer can edit what was said. */
export const AgendaReplySchema = z.strictObject({
  at: InstantSchema,
  by: z.string().min(1).max(256),
  answer: AnswerInputSchema,
});
export type AgendaReply = z.infer<typeof AgendaReplySchema>;

export const AgendaRoundSchema = AgendaRoundWriteSchema.extend({ reply: AgendaReplySchema.optional() });
export type AgendaRound = z.infer<typeof AgendaRoundSchema>;

export const AgendaArtifactSchema = z.strictObject({
  kind: z.enum(['spec', 'plan', 'result']),
  title: oneLine(120),
  ref: oneLine(512),
});

export const AgendaLinksSchema = z.strictObject({
  /** Tasks the agenda is about (`F12`; read as `&F12`). */
  tasks: z
    .array(z.string().regex(/^[BFIC][1-9][0-9]{0,8}$/u))
    .max(MAX_AGENDA_TASKS)
    .default([]),
  artifacts: z.array(AgendaArtifactSchema).max(MAX_AGENDA_ARTIFACTS).default([]),
});
export type AgendaLinks = z.infer<typeof AgendaLinksSchema>;

/** What a writer says of an agenda. The CURRENT action is the last round's; there is no second copy of it. */
export const AgendaBodySchema = z.strictObject({
  title: oneLine(MAX_TITLE),
  topic: AskIdSchema,
  premise: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
  context: z.string().max(MAX_CONTEXT).refine(storableText, UNSTORABLE_TEXT_MESSAGE).default(''),
  whereWeAre: z.string().trim().min(1).max(MAX_CONTEXT).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
  rounds: z.array(AgendaRoundWriteSchema).min(1).max(MAX_AGENDA_ROUNDS),
  links: AgendaLinksSchema.default({ tasks: [], artifacts: [] }),
});
export type AgendaBody = z.infer<typeof AgendaBodySchema>;
export type AgendaBodyInput = z.input<typeof AgendaBodySchema>;

/**
 * What a write may say: `topic` may be left out. A create then makes an agenda with NO topic (taken while topics are off, and from a
 * daemon part at any time; a ferret's or the owner's is refused while they are on), and a rewrite leaves the topic as it is. An agenda with no topic is stored
 * and read with its OWN id as `topic` (as an old item always was), so a read never lacks one and no reader meets a new shape.
 */
const AgendaWriteBodySchema = AgendaBodySchema.extend({ topic: AskIdSchema.optional() });

export const AgendaCreateSchema = z.strictObject({
  agenda: AgendaWriteBodySchema.refine(body => body.rounds.length === 1, {
    path: ['rounds'],
    message: 'a new agenda has one round; the next round is written after the reply',
  }),
  urgency: z.number().int().min(0).max(3).default(1),
  /** The Request fields (Work wiring E24): an agenda that carries them is a Request, in the place it names. Old rows have none. */
  request: RequestInputSchema.optional(),
  /** `--new`, with or without `--reason "<why>"`: another one than those this ferret has, so nothing is compared. */
  newItem: z
    .strictObject({
      reason: z.string().trim().min(1).max(240).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
    })
    .optional(),
});
export type AgendaCreate = z.infer<typeof AgendaCreateSchema>;

export const AgendaReplaceSchema = z.strictObject({
  etag: WriteEtagSchema,
  agenda: AgendaWriteBodySchema,
  /** Compared fields (premise, context, whereWeAre) the ferret says still hold; only a ferret's own put is checked. */
  stillTrue: z.array(z.string().min(1).max(40)).max(12).optional(),
});
export type AgendaReplace = z.infer<typeof AgendaReplaceSchema>;

/** The words in the message box, sent beside a press or a form. */
const beside = z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE);

/** The owner's reply to the CURRENT round, by the type of its action. `etag` makes a reply to a rewritten round refused. */
export const AgendaReplyInputSchema = z.strictObject({
  etag: WriteEtagSchema,
  reply: z.discriminatedUnion('type', [
    /** `text`: what stood in the message box when it was pressed; one send takes both. */
    z.strictObject({ type: z.literal('got-it'), text: beside.optional() }),
    /** The owner's own words instead of a press: they answer any round of an item a FERRET raised, and no other (a yes to a part needs its button). */
    z.strictObject({
      type: z.literal('words'),
      text: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
    }),
    /** `until` may be left out: the reply then returns after {@link LATER_DEFAULT_DAYS} days. */
    z.strictObject({ type: z.literal('later'), until: InstantSchema.optional() }),
    z.strictObject({
      type: z.literal('choice'),
      choice: z.string().regex(SLUG),
      text: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE).optional(),
      /** What the owner typed to confirm a risky yes (a Request's `match`); never kept with the answer. */
      match: z.string().max(200).optional(),
    }),
    z.strictObject({
      type: z.literal('form'),
      /** One string a field; a pick-many field lists the options it picked, one string each (never a joined string). */
      values: z.record(
        z.string().regex(/^[a-z][a-z0-9_]{0,31}$/u),
        z.union([
          z.string().max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
          z.array(z.string().max(MAX_OPTION).refine(storableText, UNSTORABLE_TEXT_MESSAGE)).max(MAX_OPTIONS),
        ]),
      ),
      /** What stood in the message box when the form (a to-do is one too) was sent; one send takes both. Words alone are a `words` reply. */
      text: beside.optional(),
      /** The fields sent as they were filled in from an earlier round, untouched by the owner: the ferret is told which. */
      fromBefore: AnswerInputSchema.shape.fromBefore,
    }),
  ]),
});
export type AgendaReplyInput = z.infer<typeof AgendaReplyInputSchema>;

/** The most letters one such line holds: a long reply that was spoken goes by it. Its ferret reads all of it; the item keeps the beginning. */
export const MORE_LIMIT = 16_000;
/**
 * ONE MORE LINE of the owner on an item, at the same door as the answer; it is no answer. With no `etag` it follows an answer given a moment ago (the item is
 * closed by then) to the item's ferret, on the same road, so the two arrive in the order they were written. With one it is written on an item that still WAITS
 * for a press: the words go to its ferret, whose turn it is then, and the question stays open with every button.
 */
export const AgendaMoreSchema = z.strictObject({
  more: z.string().trim().min(1).max(MORE_LIMIT).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
  etag: WriteEtagSchema.optional(),
});
export type AgendaMore = z.infer<typeof AgendaMoreSchema>;

/** What the answer door takes: a reply, or one more line. Told apart by the line's own key, so a wrong reply is refused with the reply's own words. */
export const AgendaAnswerBodySchema: z.ZodType<AgendaReplyInput | AgendaMore> = z
  .custom<unknown>()
  .transform((value, context) => {
    const line = typeof value === 'object' && value !== null && 'more' in value;
    const parsed = line ? AgendaMoreSchema.safeParse(value) : AgendaReplyInputSchema.safeParse(value);
    if (parsed.success) return parsed.data;
    for (const issue of parsed.error.issues)
      context.addIssue({ code: 'custom', message: issue.message, path: [...issue.path] });
    return z.NEVER;
  });

/**
 * What a fixed daemon part raises when work has stopped and only the owner can unblock it (Warden, the board, logins, detected prompts,
 * held changes, health checks): the agenda AND its Request fields in one call, on `topic` or, with none, on no
 * topic. One per problem: a raise with a problem key an open Request already holds joins it.
 */
export const RequestRaiseSchema = z.strictObject({
  title: oneLine(MAX_TITLE),
  premise: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
  context: z.string().max(MAX_CONTEXT).refine(storableText, UNSTORABLE_TEXT_MESSAGE).default(''),
  topic: AskIdSchema.optional(),
  round: AgendaRoundWriteSchema,
  urgency: z.number().int().min(0).max(3).default(3),
  request: RequestInputSchema.extend({ place: RequestInputSchema.shape.place.default('request') }),
  /** Who waits on it (a ferret id), when one does; the raiser itself otherwise. */
  waiting: z.string().min(1).max(256).optional(),
  /**
   * The raiser's own key for this Request: it names ONE Request for life (per raiser), so a producer finds it again after a restart with
   * `find({ key })` or `find({ keyPrefix })`. A raise that JOINS an open Request makes nothing, so the key is only set on a new one.
   */
  raiseKey: RaiseKeySchema.optional(),
});
export type RequestRaise = z.infer<typeof RequestRaiseSchema>;
export type RequestRaiseInput = z.input<typeof RequestRaiseSchema>;

/** The answer to a raise: the Request's id, and whether it joined one that was already there (and whether a yes already covers it). */
export interface RequestRaised {
  readonly id: AskId;
  readonly etag: string;
  readonly joined: boolean;
  readonly covered: boolean;
}

/** A `later` reply with no time returns after this many days (the owner's ruling, 17 Dec): the daemon sets the time and records it. */
export const LATER_DEFAULT_DAYS = 14;

// ─── a one-off request ────────────────────────────────────────────────────────────────────────────────────────

/** The longest key a one-off request is made under: the agenda's own raise key is `oneoff:` and the key, and a raise key is at most 192. */
export const MAX_ONE_OFF_KEY = 185;

/**
 * WHAT AN OLDER BUILD MADE; a request is said once now and no producer makes this; one that is left is an ordinary item the owner closes.
 * A one-off request that belongs to no work (a GitHub code, a sign-in, a full disk) got its OWN small topic and one agenda on it,
 * pruned like any other: `oneOff` makes both, once per `key`. The request itself stays with whoever owns it (a Vault input is
 * still typed on its own form): the agenda only says it is waiting, and the owner's `got-it` on it is that owner's to apply.
 */
export const OneOffSchema = z.strictObject({
  /**
   * The producer's own key for the request (its request id): one request is one topic and one agenda however often it is raised. The
   * agenda is raised under `oneOffKey(key)`, which spells the key out, so the producer can find every request of its own again by the
   * start of it (`find({ keyPrefix })`) and close the ones whose thing has ended, whatever became of its notice.
   */
  key: RaiseKeySchema.max(MAX_ONE_OFF_KEY),
  title: oneLine(MAX_TITLE),
  premise: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
  context: z.string().max(MAX_CONTEXT).refine(storableText, UNSTORABLE_TEXT_MESSAGE).default(''),
  /** What happens after the owner has seen it. */
  after: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
  urgency: z.number().int().min(0).max(3).default(1),
});
export type OneOff = z.infer<typeof OneOffSchema>;
export type OneOffInput = z.input<typeof OneOffSchema>;

/**
 * A STANDING topic: a topic that belongs to no one request and outlives every question on it (a project's owner approvals), made ONCE per
 * `key` by whoever needs a place to raise on. A second call for the same key answers the same topic and writes nothing; it never
 * rewrites the words the owner may have edited.
 */
export const StandingTopicSchema = z.strictObject({
  key: RaiseKeySchema.max(MAX_ONE_OFF_KEY),
  title: oneLine(MAX_TITLE),
  premise: z.string().trim().min(1).max(MAX_WHY).refine(storableText, UNSTORABLE_TEXT_MESSAGE),
  context: z.string().max(MAX_CONTEXT).refine(storableText, UNSTORABLE_TEXT_MESSAGE).default(''),
});
export type StandingTopicInput = z.input<typeof StandingTopicSchema>;

/** The raise key a standing topic is made under; it never starts with `oneoff:` or `oneoft:`, so no sweep of a one-off meets it. */
export const standingTopicKey = (key: string): string => `standing:${key}`;

/** The topic and the agenda a one-off request made. Made while topics were off it has no topic: `topic` is then the agenda's own id. */
export interface OneOffRef {
  readonly topic: AskId;
  readonly agenda: AskId;
}

const ONE_OFF_KEY_PREFIX = 'oneoff:';

/** The raise key an agenda of a one-off request is found by (`find` with `key`, by the producer that raised it). */
export const oneOffKey = (key: string): string => `${ONE_OFF_KEY_PREFIX}${key}`;

/**
 * The raise key the TOPIC of a one-off request is made under. It spells the producer's key out like {@link oneOffKey} but does not start
 * with `oneoff:`, so a producer's sweep (which reads the agendas by that start) never meets a topic. A create that stopped after the
 * topic finds it again by this key.
 */
export const oneOffTopicKey = (key: string): string => `oneoft:${key}`;

/** The producer's own key an agenda's raise key was made from, or `undefined` when that raise key is not a one-off's. */
export const oneOffProducerKey = (raiseKey: string | undefined): string | undefined =>
  raiseKey?.startsWith(ONE_OFF_KEY_PREFIX) === true ? raiseKey.slice(ONE_OFF_KEY_PREFIX.length) : undefined;

/**
 * A short, fixed-size name for a producer's key: the first 128 bits of its SHA-256. A producer's key may hold a slash and may be as long
 * as a raise key may be, so neither the lookup key nor a request id is built from it directly; they fit every limit and two keys never meet.
 */
export const oneOffHash = (key: string): string => sha256Hex(key).slice(0, 32);

// ─── what a read returns ──────────────────────────────────────────────────────────────────────────────────────

export const TOPIC_STATES = ['open', 'archived'] as const;

/**
 * The version a whole write replaced, announced by a read WITHOUT its body (E20b): the etag it had and when it was written. It exists
 * only when the object has been written more than once; `GET …/previous` returns the body. It is the stored version just before the
 * current one, not what any device last read.
 */
export interface PreviousVersion {
  readonly etag: string;
  readonly at: string;
}

export interface TopicRead {
  readonly id: AskId;
  readonly etag: string;
  /** The version this one replaced; absent until the topic has been rewritten. */
  readonly previous?: PreviousVersion;
  readonly state: 'open' | 'archived';
  readonly lead?: string;
  /** Set on a topic that was joined into another and still counts: the topic its number now leads to (the END of the chain). Its own words stay whole here. */
  readonly joinedInto?: AskId;
  /** What the topic is for. It stands BESIDE `topic`: an app of before reads `topic` strictly and would refuse the whole read for a key it does not know. */
  readonly goal?: string;
  readonly topic: Omit<TopicBody, 'goal'>;
  /** Its agendas, the open ones first (newest first), then the closed ones: "open agendas on top, then the tabs". */
  readonly agendas: readonly AgendaSummary[];
  /** When the topic last changed: the newest of its own write and the last change of any agenda listed (a rewrite, a new round, an answer). */
  readonly updatedAt: string;
  /** Set when more closed agendas exist than `agendas` lists: the place the list goes on from, read with `GET /v1/agendas?topic=…&state=closed&before=<this>` (see {@link ClosedCursorSchema}). */
  readonly moreClosed?: ClosedCursor;
}

/**
 * WHERE A PAGE OF CLOSED AGENDAS GOES ON FROM. Closed agendas are listed in the order a reader shows them, the one they ended in (newest
 * first, ties by id), so the cursor is the place of the last row of a page in THAT order: when it ended and its id, `<instant>~A12`. It is a
 * place, not a row: the row it names may reopen or be rewritten and the next page still starts in the same spot, and an agenda that closes
 * later never moves it (a late closure of a low id lands above the cursor, in the first page, where it belongs). `A12` alone is the cursor of
 * a page of any other state, which pages by id.
 */
export const ClosedCursorSchema = z
  .string()
  .regex(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+Z~A[1-9][0-9]{0,14}$/u, 'a closed cursor is <instant>~A and a number');
export type ClosedCursor = z.infer<typeof ClosedCursorSchema>;

/** The place of an ended agenda in the closed list: `endedAt` is its closing time (else the time it was raised). */
export const closedCursorOf = (endedAt: string, id: AskId): ClosedCursor => `${endedAt}~${id}`;

/** A closed cursor taken apart: when and which. */
export const parseClosedCursor = (cursor: ClosedCursor): { readonly at: string; readonly id: number } => {
  const split = cursor.lastIndexOf('~A');
  return { at: cursor.slice(0, split), id: Number(cursor.slice(split + 2)) };
};

/** Whether the place `left` is further down the closed list (ended earlier, or the same instant and a lower id) than `right`. */
export const closedCursorBefore = (left: ClosedCursor, right: ClosedCursor): boolean => {
  const l = parseClosedCursor(left);
  const r = parseClosedCursor(right);
  return l.at < r.at || (l.at === r.at && l.id < r.id);
};

/** How a closed agenda ended: the owner's reply, or no reply (dismissed by the owner, or withdrawn by its writer). */
export type AgendaClosedAs = 'answered' | 'dismissed';

export interface AgendaSummary {
  readonly id: AskId;
  readonly title: string;
  readonly state: string;
  readonly waiting: string;
  readonly action: AgendaAction['type'];
  readonly urgency: number;
  /** When the agenda was raised. What `at` means is the same on every list; closing has its own field. */
  readonly at: string;
  /** When it ended (answered, dismissed, withdrawn or archived); absent while it is open. */
  readonly closedAt?: string;
  /** Why it closed without an answer (`approved`, `refused`, `withdrawn`…); absent while it is open and when the owner answered it. */
  readonly closeReason?: CloseReason;
  /** The ferret whose item it is, when that is not the topic's lead: it waits on that ferret, never on the lead. */
  readonly from?: string;
  /** The ferret whose item it is, whoever leads the topic; absent when no ferret made it (the owner's own hand). What a reader marks "yours" by (`whose-mark.ts`). */
  readonly whose?: string;
}

export interface AgendaRead {
  readonly id: AskId;
  readonly etag: string;
  /** The version this one replaced; absent until the agenda has been rewritten. */
  readonly previous?: PreviousVersion;
  readonly state: string;
  readonly waiting: string;
  /** It is with its ferret after a reply of the owner: the list row's own field. */
  readonly reply?: AskRow['reply'];
  /** Set while the raiser is applying the owner's reply to the current round: no whole write of the agenda is taken until it is recorded. */
  readonly answering?: true;
  readonly lead?: string;
  /** It was given to its ferret after it was written: the program's one line that says why. Absent: its ferret wrote it. */
  readonly given?: string;
  /** Set on an item that was joined into another and still counts: the item its number now leads to (the END of the chain). Its own words stay whole here. */
  readonly joinedInto?: AskId;
  /** The items that closed into this one. Absent: none. */
  readonly joinedHere?: readonly AskId[];
  /** The items this one was joined with that wait for the owner by themselves: each stays as it is, and they name each other. Absent: none. */
  readonly beside?: readonly AskId[];
  /** Whose topic this is: the one it names (an existing item names itself). */
  readonly topic: AskId;
  readonly agenda: Omit<AgendaBody, 'rounds'> & { readonly rounds: readonly AgendaRound[] };
  /** The current round's action, restated so a reader needs no scan. */
  readonly action: AgendaAction;
  /** Set when the agenda is a Request (or carries the fields of one); absent on an agenda written before them. */
  readonly request?: RequestRead;
  /** The item's own page (type, parts left out, steps and his ticks), when the agenda was written as an item; absent on every other agenda. Beside `agenda`, never inside it. */
  readonly page?: ItemPage;
  /** The acts on the item (`hung.ts`): the ones that wait first, then the ones that are over. Absent: none ever stood on it. */
  readonly hung?: readonly HungAct[];
  /** There are more acts than came. */
  readonly hungMore?: true;
  /** The Requests the item shows (`from-request`), in its own order: their numbers and how they stand, never their words. Absent: it shows none. */
  readonly requests?: readonly ShownRequest[];
  /** It is an act itself, and this is the item it stands on. */
  readonly on?: AskId;
  /** It is an act that is seen on an item only (`RaiseMeta.onItemOnly`): without {@link on} nobody sees it now. */
  readonly onItemOnly?: true;
  /**
   * It is an act itself, and it rests, also where it stands alone now: a yes is refused until its button is shown (`POST /v1/agendas/:id/show-button`), so a page
   * draws that in its place.
   */
  readonly rests?: true;
  /** Once it is closed (answered, dismissed or archived afterwards): a real answer, or a dismissal that carries none. */
  readonly closedAs?: AgendaClosedAs;
  /** How many entries its talk has (`GET /v1/agendas/:id/talk`): the number on "History". Absent: nothing was said before. */
  readonly talk?: number;
  /** The answers of the current round that take the owner's typed words along, said by the part of the program that asks. Absent: it says of none. */
  readonly wordsWith?: readonly string[];
  /** Whether it may be answered in a chat, by the rule its reply is taken by (`answeredInChat`): said on a read over the MCP server only. */
  readonly answeredInChat?: boolean;
}

/** The body of the version a topic's last whole write replaced. `of` is the etag of the version it precedes (the one the reader holds). */
export interface TopicPreviousRead extends PreviousVersion {
  readonly id: AskId;
  readonly of: string;
  readonly goal?: string;
  readonly topic: Omit<TopicBody, 'goal'>;
}

/** The body of the version an agenda's last whole write replaced (its rounds as they stood, replies stamped). */
export interface AgendaPreviousRead extends PreviousVersion {
  readonly id: AskId;
  readonly of: string;
  readonly agenda: Omit<AgendaBody, 'rounds'> & { readonly rounds: readonly AgendaRound[] };
  /** The item page of that version (the same key and shape as on the current read), when it was written as an item; absent on an older version and on a daemon that does not send it yet. */
  readonly page?: ItemPage;
}

// ─── rules (pure) ─────────────────────────────────────────────────────────────────────────────────────────────

/** The current action of an agenda: its last round's. */
export const currentAction = (rounds: readonly { readonly action: AgendaAction }[]): AgendaAction =>
  (rounds.at(-1) as { readonly action: AgendaAction }).action;

/**
 * Why a reply does not fit the action it answers, or `undefined`. A `later` reply is the snooze: it fits ANY open round (the owner's
 * word of 2026-12-23: Later works on everything, and the round is not used up, it is the same question when it comes back), so it is
 * not compared with the action here; the open, etag and authority checks around it stay.
 */
export function replyProblem(action: AgendaAction, reply: AgendaReplyInput['reply']): string | undefined {
  if (reply.type === 'later' || reply.type === 'words') return undefined;
  if (reply.type !== action.type) return `this round asks for ${action.type}; the reply is ${reply.type}`;
  if (action.type === 'choice' && reply.type === 'choice') {
    if (!action.options.some(option => option.id === reply.choice))
      return `${reply.choice} is not one of the options (${action.options.map(option => option.id).join(', ')})`;
  }
  if (action.type === 'form' && reply.type === 'form') {
    const empty = (reply.fromBefore ?? []).find(id => !isFilled(reply.values, id));
    return (
      formProblem(action.fields, reply.values) ??
      (empty === undefined ? undefined : `field ${empty} is said to be from before, but it holds nothing`)
    );
  }
  return undefined;
}

type FormValues = Readonly<Record<string, string | readonly string[]>>;

/** Whether a field holds an answer: a blank one and an empty list are fields left empty. Own properties only. */
const isFilled = (values: FormValues, id: string): boolean => {
  const value = Object.hasOwn(values, id) ? values[id] : undefined;
  return value !== undefined && (typeof value === 'string' ? value.trim() !== '' : value.length > 0);
};

function formProblem(fields: readonly AgendaFormField[], values: FormValues): string | undefined {
  const known = new Set(fields.map(field => field.id));
  const stray = Object.keys(values).find(key => !known.has(key));
  if (stray !== undefined) return `the form has no field ${stray}`;
  for (const field of fields) {
    // Own properties only: a field named `constructor`, `toString` or `__proto__` is an ordinary field, absent when not sent.
    const value = Object.hasOwn(values, field.id) ? values[field.id] : undefined;
    // The SHAPE and every member are checked first, so an optional field's emptiness never excuses a value the field did not offer:
    // only an omitted field or an empty list is "no selection"; a blank member is a member, and is not an option.
    if (field.type === 'many') {
      if (value !== undefined && typeof value === 'string')
        return `field ${field.id} takes a list of the options picked`;
      const picked = value ?? [];
      const allowed = (field.options ?? []).map(option => option.label.trim());
      const unknown = picked.find(each => !allowed.includes(each.trim()));
      if (unknown !== undefined) return `${unknown} is not an option of field ${field.id} (${allowed.join(', ')})`;
      if (new Set(picked.map(each => each.trim())).size !== picked.length)
        return `field ${field.id} lists an option twice`;
      continue;
    }
    if (value !== undefined && typeof value !== 'string') return `field ${field.id} takes one answer, not a list`;
    // NOTHING is required (&F922): the owner may send any subset, so an omitted or blank field is simply left empty.
    if (value === undefined || value.trim() === '') continue;
    const allowed =
      field.type === 'yesno'
        ? ['Yes', 'No']
        : field.type === 'one'
          ? (field.options ?? []).map(option => option.label.trim())
          : undefined;
    if (allowed !== undefined && !allowed.includes(value.trim()))
      return `field ${field.id} is one of: ${allowed.join(', ')}`;
  }
  return undefined;
}

/** The store's answer for a reply that has passed {@link replyProblem}: got-it and a form are `done`, a choice is `choose` with the option id. */
export function answerOfReply(
  reply: Exclude<AgendaReplyInput['reply'], { type: 'later' }>,
  version: number,
): AnswerInput {
  switch (reply.type) {
    case 'got-it':
      return { effect: 'done', ...(reply.text === undefined ? {} : { text: reply.text }), version };
    case 'words':
      return { effect: 'clarify', text: reply.text, version };
    case 'choice':
      return {
        effect: 'choose',
        choice: reply.choice,
        ...(reply.text === undefined ? {} : { text: reply.text }),
        version,
      };
    case 'form':
      return {
        effect: 'done',
        // A pick-many stays the LIST of its picks (a label may hold a comma, so a join could not be read back); only a display joins them.
        values: reply.values,
        ...(reply.text === undefined ? {} : { text: reply.text }),
        ...(reply.fromBefore === undefined || reply.fromBefore.length === 0 ? {} : { fromBefore: reply.fromBefore }),
        version,
      };
  }
}

/**
 * Whether a whole write is a legal next state of the thread. The rounds before the last are history: the writer may not
 * change them. The last may be rewritten while it waits; once it is answered the writer adds ONE round (the thread
 * moves on); it never invents a reply (a write carries none).
 */
export function threadProblem(
  stored: readonly AgendaRound[],
  answered: boolean,
  written: readonly AgendaRoundWrite[],
): string | undefined {
  const frozen = answered ? stored.length : stored.length - 1;
  for (let index = 0; index < frozen; index += 1) {
    const before = stored[index] as AgendaRound;
    const now = written[index];
    if (now === undefined || JSON.stringify([before.action, before.after]) !== JSON.stringify([now.action, now.after]))
      return `round ${index + 1} was already answered or closed: it cannot change`;
  }
  if (written.length > stored.length + (answered ? 1 : 0) || written.length < stored.length)
    return answered
      ? 'add exactly one round after the reply, keeping the earlier ones'
      : 'the last round is still waiting: rewrite it in place, do not add or drop a round';
  return undefined;
}

/**
 * The thread to store. History keeps its replies; the last stored round is rewritten in place while it waits, or frozen with
 * the owner's reply once it was answered; a round past the stored ones is new.
 */
export function nextThread(
  stored: readonly AgendaRound[],
  reply: AgendaReply | undefined,
  written: readonly AgendaRoundWrite[],
): readonly AgendaRound[] {
  return written.map((round, index): AgendaRound => {
    const old = stored[index];
    if (old === undefined) return { action: round.action, after: round.after };
    if (index < stored.length - 1) return old;
    return reply === undefined ? { action: round.action, after: round.after } : { ...old, reply };
  });
}

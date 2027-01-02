import { z } from 'zod';
import { sha256Hex } from '../snapshot/sha256.ts';
import { type AskId, AskIdSchema, RaiseKeySchema } from './ids.ts';
import {
  ASK_KINDS,
  AskAboutSchema,
  AskKindSchema,
  AskStateSchema,
  AskUrgencySchema,
  AskWaitingSchema,
  CloseReasonSchema,
  RaisedBySchema,
} from './input.ts';

/** The Find limits (platform s02 §2.2: 50 by default, 200 at most, a page at most 256 KiB). */
export const FIND_DEFAULT_LIMIT = 50;
export const FIND_MAX_LIMIT = 200;
export const FIND_MAX_PAGE_BYTES = 256 * 1024;
/**
 * How far behind a store's version a `since` may be and still get a delta (L5). A `since` older than that, or AHEAD of
 * the store's version (one it never issued), answers `reset`: the caller re-reads page one. A store with no change log
 * (the train's bridge) always answers `reset`; the asks store serves deltas inside the window.
 */
export const FIND_SINCE_WINDOW = 1_000;
/** A row is a summary: at most this many bytes of JSON (F10). */
export const ASK_ROW_MAX_BYTES = 512;

/** `in`: whose asks. `machine-own` = asks about the machine raised by no ferret (a notice: the Warden's, the doctor's); `me` = what waits on the owner right now (open, not snoozed, not resting on its ferret). */
export const AskScopeSchema = z
  .string()
  .regex(
    /^(machine|machine-own|me|ferret:[^\s:]{1,128}|task:[BFIC][1-9][0-9]{0,8}|loop:L[1-9][0-9]*)$/u,
    'in is machine, machine-own, me, ferret:<id>, task:<ref> or loop:<ref>',
  );
export type AskScope = z.infer<typeof AskScopeSchema>;

export const ASK_SORTS = ['-at', 'at', '-urgency'] as const;

/** The Find query, for the `ask` entity. */
export const AskFindQuerySchema = z.strictObject({
  entity: z.literal('ask').default('ask'),
  type: z.array(AskKindSchema).max(ASK_KINDS.length).optional(),
  /** Default: `open`. */
  state: z.array(AskStateSchema).max(4).optional(),
  in: AskScopeSchema.optional(),
  /**
   * The raise key the ask was raised with: how a source finds the ask for a gate or a standing notice. Keys are the
   * raiser's (the store reads them per raiser), and the filter is the store's, like a WHERE.
   */
  key: RaiseKeySchema.optional(),
  /**
   * Every ask the CALLER raised under a key that starts with this (the same per-raiser reading as `key`): how a producer finds the
   * requests it made again without knowing their ids, such as the ones that outlived a restart.
   */
  keyPrefix: RaiseKeySchema.optional(),
  /** `only`: the owner's Requests and their twins; `none`: everything but them (`request-rows.ts`). Absent: both. */
  requests: z.enum(['only', 'none']).optional(),
  /** `only`: what is with its ferret after a reply of the owner (`AskRow.reply`), in the states asked for. */
  reply: z.literal('only').optional(),
  search: z.string().trim().min(1).max(200).optional(),
  sort: z.enum(ASK_SORTS).default('-at'),
  limit: z.number().int().min(1).max(FIND_MAX_LIMIT).default(FIND_DEFAULT_LIMIT),
  cursor: z.string().min(1).max(1_024).optional(),
  since: z.number().int().nonnegative().optional(),
});
export type AskFindQuery = z.input<typeof AskFindQuerySchema>;
export type AskFindParsed = z.output<typeof AskFindQuerySchema>;

/** One row of a list: a summary, never the body (`AskRow` JSON ≤ {@link ASK_ROW_MAX_BYTES}). */
export const AskRowSchema = z.strictObject({
  id: AskIdSchema,
  /** `^A12`. */
  ref: z.string().regex(/^\^A[1-9][0-9]*$/u),
  type: AskKindSchema,
  state: AskStateSchema,
  title: z.string().max(240),
  urgency: AskUrgencySchema,
  waiting: AskWaitingSchema,
  /** When a snoozed ask comes back (`waiting: 'snoozed'`). */
  snoozedUntil: z.string().optional(),
  about: AskAboutSchema,
  from: z.string().max(128).optional(),
  /** The ferret in whose chat an ask of the program ABOUT A TASK stands. It gives no right: who may answer goes by `from`. */
  chat: z.string().min(1).max(128).optional(),
  raisedBy: RaisedBySchema,
  /**
   * The caller that raised it: a plugin id, or a ferret id (what the store's raiser column holds; the actor a transport
   * carried). The store and the stub always fill it; only a hand-built row may leave it out.
   */
  raiser: z.string().min(1).max(128).optional(),
  at: z.string(),
  summary: z.string().max(200).optional(),
  /** Present (`true`) only on a ferret's wait on a permission prompt or harness dialog: its chat draws that card itself (`isHarnessPromptKey`). */
  harnessPrompt: z.literal(true).optional(),
  /** With `harnessPrompt`: which card its chat draws (`harnessPromptKindOfKey`). */
  harnessPromptKind: z.enum(['permission', 'dialog']).optional(),
  /** With `harnessPrompt`: the prompt's own id, the one the card's panel reports (`harnessPromptIdOfKey`); absent when the key names none. */
  harnessPromptId: z.string().max(200).optional(),
  /** Present only on a Request (`own`): `requestMark`. Absent: an item or a notice. */
  request: z.literal('own').optional(),
  /** Present (`true`) on a Request the owner may put away himself (an ended login, a signed-out GitHub account): `canPutAway`. */
  putAway: z.literal(true).optional(),
  /** With `request`: a short name of the Request's key; absent when it was raised with no key. */
  requestKey: z
    .string()
    .regex(/^[0-9a-f]{16}$/u)
    .optional(),
  /** Present only on an agenda item whose round is a Got it: `first` on one never answered, `again` on one that came back after an answer. */
  gotIt: z.enum(['first', 'again']).optional(),
  /** Present only on an item a yes waits on (a spec to approve): how many. They are read and pressed on the item (`hung.ts`), and are no rows of their own. */
  acts: z.number().int().positive().optional(),
  /** Present (`true`) only on a notice that only tells: nothing to do and nothing to press (`toldFlag`). Absent: an open one waits for a Got it. */
  told: z.literal(true).optional(),
  /** Present only on an open notice: the version of its words, which a look or a press names, so new words are never taken for the old ones. */
  version: z.number().int().positive().optional(),
  /** Present only on an open notice a ferret raised, when its words are newer than `at`: since when they say what they say (it was finished, or reworded). */
  saidAt: z.string().optional(),
  /** Present only on an ask that is over and was answered: who answered it, as {@link AskFull} says it (`host`, `device:<holder>`, or a ferret's id). A dismissal is no answer. */
  answeredBy: z.string().min(1).max(256).optional(),
  /**
   * Present exactly while the owner has replied (a press or words) and the ferret put nothing new on the item since: it is with that ferret, on no list of
   * what waits for the owner. `awaiting`: the reply has not arrived; `working`: a turn of the ferret holds it; `stopped`: the ferret was stopped or archived
   * since, or was already and could not be started, and the item is still open (an answered one has no `reply` then); with `waits` the reply has not reached it. An open item keeps its buttons meanwhile.
   */
  reply: z
    .strictObject({
      ferret: z.string().min(1).max(128),
      state: z.enum(['awaiting', 'working', 'stopped']),
      waits: z.literal(true).optional(),
      at: z.string(),
    })
    .optional(),
});
export type AskRow = z.infer<typeof AskRowSchema>;

/**
 * A page of rows (platform s02 §2.1). `version` is THIS store's write counter: the train's bridge counts only writes made
 * through it (a v1 raise, an engine-side answer or a sweep does not bump it), so a consumer there never reads it as "nothing
 * changed". A1's store counts every write.
 */
export interface Page<Row> {
  readonly v: 1;
  readonly entity: string;
  readonly rows: readonly Row[];
  readonly next: string | null;
  readonly version: number;
  readonly indexedAt: string;
  readonly total?: { readonly n: number; readonly exact: boolean };
  readonly stale?: { readonly reason: string };
  /** `since` was older than the tombstone window: the caller re-reads page one. */
  readonly reset?: true;
  /**
   * A `since=` delta only: the ids to remove from the list — the asks a tombstone removed after `since`, and the changed asks
   * that no longer match the query's `in: me` or its words (so a delta never adds to a list an ask that does not belong in
   * it). How a caller applies a delta: replace each row by its id (or drop it when its `state` is not one the caller's
   * query lists: a delta carries every change in the query's scope, in any state), drop every id in `gone`, and keep
   * `version` as the next `since`.
   *
   * A walk over SEVERAL states (`state: ['open', 'answered']`) lists one state after another, and a state can change while
   * it runs. So a caller applies every page's rows BY ID: an ask that moved to a later state after its page was read may
   * show again on that state's page (the second copy is the newer one), and one that moved to an earlier state behind the
   * walk is not shown again — the delta from the first page's `version` carries both moves, so a caller that wants an exact
   * list continues with `since` = page one's `version` after the walk.
   */
  readonly gone?: readonly AskId[];
}

/** The full ask (`show`): a point read, with the body. Tabs, messages and versions are child pages. */
export const AskFullSchema = AskRowSchema.extend({
  why: z.string(),
  recommendation: z.string().optional(),
  howToResolve: z.string().optional(),
  context: z.string().optional(),
  options: z.array(z.strictObject({ label: z.string(), description: z.string().optional() })).optional(),
  snoozedUntil: z.string().optional(),
  closedAt: z.string().optional(),
  /** Why a closed ask closed without an answer: the raiser's reason, or `dismissed` for the owner's own clear. */
  closeReason: CloseReasonSchema.optional(),
  /** The words its closer wrote with the reason (a closed ask only; what a page says beside "Closed"): one sentence. Absent when it wrote none. */
  closeNote: z.string().min(1).max(2_048).optional(),
  answer: z.unknown().optional(),
  /**
   * Who answered it (an answered ask): `host`, `device:<holder>`, or the lead's ferret id. A reader that acts only on the
   * OWNER's answer (the board's opt-in) tests `isOwner(answeredBy)`; a lead's answer over its sub-ferret is not the owner's.
   */
  answeredBy: z.string().min(1).max(256).optional(),
  /**
   * What the item says about its answer's delivery (an ask that was answered, also once it is archived): its OWN newest line after the latest answer ("<name> is stopped, so your
   * answer waits ...", "... has your answer now.", the gone line, the not-confirmed line). Derived from the item's messages when it is read, never
   * stored; absent for an ordinary answer, so a page draws nothing more than "Answered".
   */
  delivery: z.string().min(1).max(2_048).optional(),
  /** What the owner wrote last on an open question of the program that is theirs to answer again: its ferret asked anew since. Absent otherwise. */
  wrote: z.string().min(1).max(2_048).optional(),
  version: z.number().int().positive(),
  raiseKey: z.string().optional(),
});
export type AskFull = z.infer<typeof AskFullSchema>;

/** Child pages: `fy ask tabs|messages|versions <ref>`; same envelope, `in=<ask>`. */
export const AskChildSchema = z.enum(['tabs', 'messages', 'versions']);
export type AskChild = z.infer<typeof AskChildSchema>;
export interface AskChildQuery {
  readonly limit?: number;
  readonly cursor?: string;
}
/**
 * One tab of an ask, or one PART of a tab: a body too long for one page is served as consecutive rows of the same `tab`, each
 * at most one page of bytes, in order. `offset` is where the part starts in the tab's masked body (UTF-16 units); it is absent
 * on a whole tab and on the first part, so a reader joins the bodies of the rows that follow in the order they come.
 */
export interface AskTab {
  readonly tab: string;
  readonly body: string;
  readonly offset?: number;
}
export interface AskMessage {
  readonly seq: number;
  readonly who: string;
  readonly text: string;
  readonly at: string;
}
export interface AskVersion {
  readonly v: number;
  readonly at: string;
  readonly summary: string;
}

// ─── the cursor ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The query a cursor belongs to, without the cursor itself: two queries with the same hash have the same cursors. The page
 * size is part of it (L4, decided): a walk keeps its `limit`; changing it mid-walk is refused like any other query change,
 * and the caller re-reads page one.
 */
export const queryHash = (query: AskFindParsed): string =>
  sha256Hex(
    JSON.stringify([
      query.type,
      query.state,
      query.in,
      query.key,
      query.keyPrefix,
      query.search,
      query.sort,
      query.limit,
    ]),
  ).slice(0, 16);

/** The keyset a cursor holds: the last row's sort value and id, bound to the query hash (F3). */
export interface AskCursor {
  readonly h: string;
  readonly k: string | number;
  readonly id: string;
}

export const encodeCursor = (cursor: AskCursor): string => Buffer.from(JSON.stringify(cursor)).toString('base64url');

/** `undefined` when the cursor is malformed or belongs to another query: the caller answers 400. */
export function decodeCursor(text: string, hash: string): AskCursor | undefined {
  try {
    const parsed = z
      .strictObject({ h: z.string(), k: z.union([z.string(), z.number()]), id: z.string() })
      .parse(JSON.parse(Buffer.from(text, 'base64url').toString('utf8')));
    return parsed.h === hash ? parsed : undefined;
  } catch {
    return undefined;
  }
}

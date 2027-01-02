import { definePort, type RouteHandler } from '@ferretry/kernel/contract';
import type {
  AskChild,
  AskChildQuery,
  AskFindQuery,
  AskFull,
  AskMessage,
  AskRow,
  AskTab,
  AskVersion,
  Page,
} from './find.ts';
import type { AnswersScope, AskAnswerV2 } from './answers.ts';
import type { Deadline } from '@ferretry/std';
import type { AskSearchAnswer, AskSearchQuery } from './search.ts';
import type { AskId, AskRef, RaiseMeta, RequestMeta } from './ids.ts';
import type { RulesRead } from '../rules.ts';
import type { AgendaRaise } from './item-page.ts';
import type { OwnerDecision } from './questions.ts';
import type { OpenTaskLinks } from './task-link.ts';
import type { AskSourceV2 } from './sources.ts';
import type { AnswerInput, CloseInput, OwnerAction, RaiseInput, SnoozeInput } from './input.ts';
import type { EndReason, RequestEnded } from './requests.ts';
import type {
  AgendaRead,
  OneOffInput,
  OneOffRef,
  RequestRaiseInput,
  RequestRaised,
  StandingTopicInput,
  TopicRead,
} from './topics.ts';

/**
 * The routes of the topic object (`/v1/topics…`). The Topics plugin declares and mounts them; the handlers are Asks' own
 * (they act through the one service that holds the stored rows), so they reach the plugin through the view {@link AsksApiV2.topicRoutes}.
 */
export const TOPIC_ROUTE_KEYS = [
  'POST /v1/topics',
  'GET /v1/topics',
  'GET /v1/topic-overview',
  'GET /v1/topics/:id',
  'GET /v1/topics/:id/previous',
  'PUT /v1/topics/:id',
  'POST /v1/topics/:id/close',
  'POST /v1/topics/:id/open',
  'POST /v1/topics/:id/merge',
  'POST /v1/topics/:id/unmerge',
  'POST /v1/topics/:id/delete',
  'GET /v1/tidy',
] as const;
export type TopicRouteKey = (typeof TOPIC_ROUTE_KEYS)[number];

/**
 * Joining agenda items and taking a join back. The Agenda plugin declares and mounts them, for it is the one that shows items; the handlers are
 * Asks' own and reach that plugin through {@link AsksApiV2.itemJoinRoutes}.
 */
export const ITEM_JOIN_ROUTE_KEYS = ['POST /v1/agendas/:id/merge', 'POST /v1/agendas/:id/unmerge'] as const;
export type ItemJoinRouteKey = (typeof ITEM_JOIN_ROUTE_KEYS)[number];

/** What a notice is: a raise without a question's shape (no kind, options or fields). */
export type NoticeInput = Omit<RaiseInput, 'kind' | 'options' | 'fields'>;

/** The same request id with a different payload (or a different verb): the id is never mistaken for new. */
export class AskConflictError extends Error {
  override readonly name = 'AskConflictError';
  readonly code = 'request_id_reused';
  constructor(requestId: string) {
    super(`request ${requestId} was already used for a different request`);
  }
}

export class AskNotFoundError extends Error {
  override readonly name = 'AskNotFoundError';
  readonly code = 'not-found';
  constructor(ref: string) {
    super(`no ask ${ref}`);
  }
}

/** The caller may not do that: a ferret answering its own or an unrelated ferret's ask, a lead answering a Warden escalation, a plugin answering at all. */
export class AskForbiddenError extends Error {
  override readonly name = 'AskForbiddenError';
  readonly code = 'forbidden';
}

/** A query a reader got wrong (400): an unknown type, state or sort, or a cursor from another query. The message lists the valid values. */
export class AskQueryError extends Error {
  override readonly name = 'AskQueryError';
  readonly code = 'bad-query';
}

/** What the program knows of a ferret's result and the item leaves out (see {@link AsksApiV2.addFact}). */
export interface ItemFact {
  /** One line for the item's first words; left out when they say it already. */
  readonly line?: string;
  /** What an item that only wants to be read asks for from now on; any other item keeps its own question. */
  readonly offer?: {
    readonly need: string;
    /** Two or three presses, the first one recommended. */
    readonly options: readonly { readonly label: string; readonly detail: string }[];
    readonly why: string;
    readonly after: string;
  };
}

/** One item a ferret raised that still needs it: open, or answered by the owner and not closed with a result yet. */
export interface HeldItem {
  readonly id: AskId;
  readonly title: string;
  readonly state: 'open' | 'answered';
  /** Whom it waits for, as a row says it (`owner`, `ferret`, `snoozed`, …). */
  readonly waiting: string;
  /** When it was raised (open), or when the owner answered it. */
  readonly at: string;
}

/** One open topic a ferret raised or leads, as a row: no document is read for it. */
export interface HeldTopic {
  readonly id: AskId;
  readonly title: string;
  /** When it last changed: its own write, or a write or the end of an item on it. */
  readonly updatedAt: string;
  /** How many open items stand on it, other ferrets' too. */
  readonly openItems: number;
}

/** Everything a ferret holds in Asks, in one bounded read of rows. */
export interface HeldWork {
  readonly items: readonly HeldItem[];
  /** Its questions that are asked on another ferret's open item, and whose that is. */
  readonly standing: readonly { readonly id: AskId; readonly title: string; readonly of: string }[];
  /** Absent while topics are off. */
  readonly topics?: readonly HeldTopic[];
  /** There are more topics than one read lists. */
  readonly moreTopics?: true;
}

/**
 * AsksApi v2 (PLAN §1, §2.1, §4): one agenda per machine, machine-wide `A<n>` ids, Find-shaped reads, and exactly-once
 * mutations. Every mutation takes a request id; the same id from the same caller with the same payload returns the first
 * result, the same id with another payload is {@link AskConflictError}.
 *
 * **Who acts** (M2, in the contract so A1 inherits it): a call acts as `actorOf(caller, meta.by)`. `by` is believed only from a
 * transport plugin ({@link TRANSPORT_PLUGINS}); everyone else is pinned to their own caller id. The owner (`host`,
 * `device:<holder>`) answers, snoozes or dismisses, and so does a LEAD over its own sub-ferret's ask (lineage from the
 * Ferrets port, {@link AskLineage}; the rule of today's `overSubFerret`); a Warden escalation (raiser
 * {@link WARDEN_RAISER}) stays the owner's alone, and a ferret never answers its own or an unrelated ferret's ask.
 * `close`, whatever its reason, is the owner's or the raiser's (a lead may also close `dismissed`); owner actions are the
 * owner's through a transport; an `agent` raise names the caller's own ferret as `from`. A refusal is {@link AskForbiddenError}.
 *
 * Reads are never "everything": {@link AsksApiV2.find} is one page of summary rows (≤ 200, ≤ 512 B each), {@link AsksApiV2.show}
 * is one ask, and tabs, messages and versions are child pages.
 */
export interface AsksApiV2 {
  /**
   * Raises an ask. Idempotent twice over: by `requestId` (a retry) and by `raiseKey` (a second request for the same
   * escalation). Both return the same {@link AskRef}. With `mode: 'standing'` the raise keeps ONE notice or task current
   * (see {@link RaiseMeta}): the wording is replaced in place while the ask is open, and a closed one makes a new ask.
   */
  raise(input: RaiseInput, meta: RaiseMeta): Promise<AskRef>;
  /** A notice: something the owner should know; no answer. Exactly like a `notice` raise (and standing with `mode: 'standing'`). */
  notify(input: NoticeInput, meta: RaiseMeta): Promise<AskRef>;
  /**
   * The owner's answers to the asks THE CALLER raised, oldest first by `sequence`, narrowed by `scope`; `after` is a
   * cursor from {@link answerCursor}. A consumer applies each answer once, by `answerId`, and learns of one from
   * {@link AskAnsweredV2} (a wake-up, never the truth). An `input` ask's value never rides here (the Vault holds it).
   */
  answers(scope: AnswersScope, after?: string): Promise<Page<AskAnswerV2>>;
  /**
   * Registers this caller's `apply` hook (see {@link AskSourceV2}): the store runs it BEFORE it marks an ask THIS caller
   * raised as answered. One registration per caller; a later one replaces the earlier. Called at build time, never per ask.
   */
  registerSource(source: AskSourceV2): void;
  /** Reserves a durable owner-order barrier: a number greater than every owner answer given so far. */
  ownerAnswerBarrier(): Promise<number>;
  /**
   * The owner's verbs on the machine's own asks (dismiss, resolve, snooze, unsnooze), applied once by `requestId`. Only a
   * transport (the Agenda plugin) speaks for the owner here; the ask must be one the machine agenda holds. Returns the ask after.
   */
  ownerAction(action: OwnerAction, meta: RequestMeta): Promise<AskFull>;
  /** Which of these asks are open notices their ferret finished (they wait for the owner's Got it). Tidy's port; no wire shape carries it. */
  finishedAmong?(refs: readonly AskRef[]): Promise<readonly AskRef[]>;
  /**
   * Tells a ferret something in its own terminal, once per `sendId` (`'known'`: already queued, sent or delivered). ONLY the
   * Vault's, Accounts', Git accounts' and Board's views have this (Board tells a task's lead what the owner decided about its plan); every
   * other caller's view has no `tell`. The text is the caller's and never a secret.
   */
  tell?(ferret: string, text: string, sendId: string, options?: { readonly hold?: true }): Promise<'queued' | 'known'>;
  /**
   * NOT FOR A REQUEST, which is said once: no producer calls this any more. It makes what an older build made beside one, so a test can stand on
   * such a home.
   *
   * A one-off request's own small topic and its agenda (a code, a sign-in, a full disk), made once per `key` (a repeat answers the same
   * two ids). The agenda is found again by `find({ key: oneOffKey(key) })` and closed with `close` when the request ends.
   * While topics are off it makes the agenda alone, with no topic.
   */
  oneOff?(input: OneOffInput): Promise<OneOffRef>;
  /**
   * ONLY a fixed daemon part (Warden, the board, logins, detected prompts, held changes, health checks) raises a Request: an agenda that
   * blocks work, with its expiry and default (never an implicit yes). One per problem: a raise with the key an open Request holds JOINS it
   * (`joined`; `covered` when a yes already given covers the late joiner). Any other caller is refused. While topics are off it has no topic.
   */
  raiseRequest?(input: RequestRaiseInput, meta: RequestMeta): Promise<RequestRaised>;
  /** A Request ends because its cause did (a reset, a signed-in-elsewhere): closed by its raiser with the reason written on it. */
  endRequest?(ref: AskRef, reason: EndReason, meta: RequestMeta): Promise<RequestEnded>;
  /**
   * May an urgent push about this Request go out now? At most one per cause per 10 minutes; codes and the four loudest kinds skip the cap;
   * an ended Request is never pushed. A push the cap holds back is written on the agenda (the Log), never dropped silently.
   */
  requestPush?(
    ref: AskRef,
  ): Promise<
    { readonly push: true } | { readonly push: false; readonly reason: 'ended' | 'capped'; readonly again?: string }
  >;
  /**
   * The rules in force the owner gave this ferret (`contract/rules.ts`), whether the agenda is on or off: Ferrets hands them to a ferret that lost its
   * context. Read-only.
   */
  rulesOf?(ferret: string): Promise<RulesRead>;
  /**
   * A STANDING topic (a project's owner approvals): made once per `key`, the same topic back on every later call. ABSENT while topics are off
   * (asked at each call): the caller then raises with no topic.
   */
  standingTopic?: ((input: StandingTopicInput) => Promise<AskId>) | undefined;
  /**
   * An AGENDA on a topic (a question for the owner with its options, linked to the tasks it is about), raised ONCE per `meta.raiseKey`:
   * a second raise under the same key answers the agenda the first made, so the same question is never asked twice. The owner's reply
   * reaches this caller's `apply` and `answers` like any ask's. `tabs` hold the long words (a whole plan) as pages of the item, and its
   * `context` is then what the item needs from the owner. An agenda that names no topic has none, whether topics are on or off: a plugin's
   * question is never refused for it.
   */
  raiseAgenda?(
    agenda: AgendaRaise,
    meta: RaiseMeta,
    /**
     * The ferret whose work it is about: the question is in that ferret's list and chat, and stays the owner's alone to answer. It is asked ON that
     * ferret's open item, when one shows the thing (`hung.ts`: the raise key says which), now or later, and is a row of its own whenever none does.
     */
    ferret?: string,
  ): Promise<AskId>;
  /**
   * Another ferret leads the work an open question is about: from now on the question stands on an item of `leads.ferret`, else on one of `leads.alsoOn`
   * (nearest first, as when it was raised), and leaves the item of whoever led it before, in one write. It is found by the raiser's own key. Nothing is asked and
   * nothing is closed, and saying it again changes nothing, so a clock may call it. Answers whether anything changed: not for a question that is over.
   */
  leadsNow?(
    raiseKey: string,
    leads: { readonly ferret: string; readonly alsoOn?: readonly string[] },
  ): Promise<boolean>;
  /**
   * A task, a watch or an agenda has been put on this topic: a topic that was archived is open again (nothing was deleted), and any
   * other topic, or an id that is no topic, is left as it is. Owners of work call it AFTER the thing is stored. Absent on a build with no topics.
   */
  touchTopic?(topic: AskRef): Promise<void>;
  /**
   * A topic as Asks reads it (its words, lead, state and agendas), or `undefined` when the id is no topic. Read-only: a plugin that
   * lays work out by topic (Board's topic page and its ranked decisions) asks here and writes nothing. Absent on a build with no topics.
   */
  readTopic?(topic: AskRef): Promise<TopicRead | undefined>;
  /** An agenda as Asks reads it (its tasks, thread and replies), or `undefined` when the id is no agenda. Read-only. Absent on a build with no topics. */
  readAgenda?(agenda: AskRef): Promise<AgendaRead | undefined>;
  /**
   * ONE read of every open agenda an agent raised, as (question, task) pairs with their mark (`markOf`), `limit` at a time after the
   * pair last read (`undefined` starts; `next` says where to go on). Read-only; no document or word is handed out. Absent on an older Asks:
   * the caller then reads only the asks ABOUT a task, as before.
   */
  openTaskLinks?(
    after: { readonly id: number; readonly task: string } | undefined,
    limit: number,
  ): Promise<OpenTaskLinks>;
  /**
   * The items of a ferret that are asked with another ferret's open one (an older build joined them): none is open itself, and each waits for the owner until
   * they answer there. Whoever asks whether a ferret has something open asks this too. Absent on a build that knows no such join.
   */
  standingItems?(ferret: string): Promise<readonly AskId[]>;
  /**
   * Ends that an item of a ferret is asked with another ferret's: the owner put away all the ferret has. What is said on the other item is not told to it
   * any more, and nothing starts it. `false`: it does not stand with one, or was answered in that moment. ONLY the Agenda plugin's view has this.
   */
  endStanding?(ref: AskRef): Promise<boolean>;
  /**
   * What a ferret holds open, as rows (the map it reads after a compaction). Read-only, and no document is opened. Absent on a build with no topics.
   */
  heldWork?(ferret: string): Promise<HeldWork>;
  /** Whether work waits on this ask: an open item of a plugin's in which the owner decides about a task. `undefined` for every other ask, one that is seen on a ferret's item only too. */
  decisionOf?(ref: AskRef): Promise<OwnerDecision | undefined>;
  /**
   * Puts a fact on the item in which `by` (the ferret that raised it) told a result: the line stands before its words, and a Got it
   * (with its `after` and the sentence that asks for it) becomes the offered choice, whose answer reaches the ferret like any other. One he already put away with Got it comes back with it; never one he
   * answered otherwise, dismissed, or a Request. `false`: nothing was written. ONLY the Board's view has this. Absent on a build with no topics.
   */
  addFact?(ref: AskRef, fact: ItemFact, meta: RequestMeta & { readonly by: string }): Promise<boolean>;
  /** The handlers of {@link TOPIC_ROUTE_KEYS}: ONLY the Topics plugin's view has them (it mounts them under its own manifest). */
  topicRoutes?: { readonly [K in TopicRouteKey]: RouteHandler };
  /** The handlers of {@link ITEM_JOIN_ROUTE_KEYS}: ONLY the Agenda plugin's view has them (it mounts them under its own manifest). */
  itemJoinRoutes?: { readonly [K in ItemJoinRouteKey]: RouteHandler };
  /** Live topic fields, readable by any plugin. Absence of autonomy means the owner has not answered. */
  topicFields?(
    topic: AskRef,
  ): Promise<
    { autonomy: 'own' | 'ask' | undefined; pinned: readonly { id: string; text: string }[]; title: string } | undefined
  >;
  /**
   * Where a topic number leads through joins: the END of the chain (a topic joined into one joined into another is the last), the number itself
   * for a topic that was never joined. The ONE function a reader of a topic's tasks, word, pins and place for the next plan question asks.
   */
  topicEnd?(topic: AskRef): Promise<AskRef>;
  /** Every topic that leads to this one through joins, this one first: the numbers whose tasks a list of this topic also holds. */
  topicsJoinedAll?(topic: AskRef): Promise<readonly AskRef[]>;
  /**
   * Whether topics are on for ONE ferret, read for a RIGHT (a merge, a plan): off, or a switch that cannot be read, is false, so the stored word counts as "ask".
   * Absent while the Topics plugin is not live (then no topic has a stored word to read at all).
   */
  topicsOnFor?(ferret: string): Promise<boolean>;
  /** Applies the owner's matching board.autonomy answer once by answerId; a caller cannot assert a grant. */
  setTopicAutonomy?:
    | ((topic: AskRef, autonomy: 'own' | 'ask', proof: { answerId: string }, meta: RequestMeta) => Promise<void>)
    | undefined;
  /** The owner's (or a lead's, over its sub-ferret's ask) answer, applied once by `requestId`; the raiser's `apply` runs first. */
  answer(ref: AskRef, answer: AnswerInput, meta: RequestMeta): Promise<void>;
  /** Closes without an answer (`dismissed` is the owner's own clear, or a lead's over its sub-ferret). Owner or raiser only. A closed ask closes again as a no-op. */
  close(ref: AskRef, input: CloseInput, meta: RequestMeta): Promise<void>;
  /**
   * Closes ONLY IF the ask is open at exactly `revision` (the `version` the caller read with `show`), and says whether THIS
   * call consumed that revision. The check and the close are one step: an edit in between (an agenda patch, a standing re-word)
   * moves the version, so the stale close is `{ consumed: false }` and the ask stays open. Same authority as {@link close}.
   */
  closeIfRevision(
    ref: AskRef,
    revision: number,
    input: CloseInput,
    meta: RequestMeta,
  ): Promise<{ readonly consumed: boolean }>;
  /** Snooze until a future instant; `until: null` brings it back. The owner's, or a lead's over its sub-ferret's ask. */
  snooze(ref: AskRef, input: SnoozeInput, meta: RequestMeta): Promise<void>;
  /** One page of summary rows. `key` finds the ask a raise key made. */
  find(query: AskFindQuery): Promise<Page<AskRow>>;
  /**
   * The candidates of a word search over titles, bodies and tabs, from the store's full-text index, in a bounded read: best
   * first, visible to the caller and projected for it, masked, and judged again on the masked text. `options.deadline` is the
   * one budget every read of the search shares. Optional: a view without an index (a stub) has none, and its caller lists.
   */
  search?(query: AskSearchQuery, options?: { readonly deadline?: Deadline }): Promise<AskSearchAnswer>;
  /** The full ask, or `undefined`. */
  show(ref: AskRef): Promise<AskFull | undefined>;
  /** A child page of one ask; `limit` and `cursor` page it like any other. */
  child(ref: AskRef, which: 'tabs', query?: AskChildQuery): Promise<Page<AskTab>>;
  child(ref: AskRef, which: 'messages', query?: AskChildQuery): Promise<Page<AskMessage>>;
  child(ref: AskRef, which: 'versions', query?: AskChildQuery): Promise<Page<AskVersion>>;
  child(ref: AskRef, which: AskChild, query?: AskChildQuery): Promise<Page<AskTab | AskMessage | AskVersion>>;
}

export const AsksPortV2 = definePort<AsksApiV2>('asks.v2');

/** The engine read the request and said no, in its own sentence (the ask changed, the board is full, …). Asking again is refused again. */
export class AskRefusedError extends Error {
  override readonly name = 'AskRefusedError';
  constructor(
    message: string,
    readonly code: string = 'refused',
  ) {
    super(message);
  }
}

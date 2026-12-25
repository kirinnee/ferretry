import { definePort } from '@ferretry/kernel/contract';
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
import type { AgendaRaise } from './item-page.ts';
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
 * MAY THIS FERRET REACH THE OWNER ITSELF. A ferret that works by itself (mode `auto`, with or without a lead) never asks the owner: it
 * tells its lead, with the whole question. Every door that is a ferret's OWN ask (the agenda, a notice, a terminal or browser question, a
 * request for a value) asks this first. What the PROGRAM holds for a ferret (a permission prompt, a spend limit, a sign-in stop) is not asked.
 *
 * Mode `interactive` is allowed. Anything else is refused: mode `auto`, a mode that is missing, a ferret nobody can read.
 */
export type OwnerReach =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      /** The one sentence the ferret reads (its lead's address filled in). */
      readonly sentence: string;
      /**
       * What `fy send` takes to reach the NEAREST ferret above that still runs: its lead, or the lead's lead when the lead has stopped (a
       * message to a stopped ferret starts it again, which costs money). Absent when nothing above runs or can be read.
       */
      readonly lead?: string;
      /** The id of that same ferret: what `tell` takes (the call name above is for the sentence, `fy send` and nothing else). */
      readonly leadId?: string;
      /**
       * Whether a LIVE interactive ferret stands above it, at any height: the lead chain reaches a ferret the owner drives that still runs.
       * `false` means no one above can pass the question on, so Ferretry itself must (the standing item of Ferretry's own).
       */
      readonly interactiveAbove: boolean;
      /** Present (`true`) when the ferret itself could not be read: nobody knows whether it works by itself, so a door raises nothing for it. */
      readonly unreadable?: true;
    };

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
  /**
   * May this ferret reach the owner itself ({@link OwnerReach})? Read-only, on every caller's view; the answer is the daemon's, from the
   * ferret's own record, never from what the caller says about it.
   */
  ownerReach?(ferret: string): Promise<OwnerReach>;
  /**
   * Who a ferret is for the owner's eyes, from the facts the program holds and never from the ferret's words: its callsign (not the session
   * id) and the task it works on (`task F12`) when it has one. Read-only, on every caller's view. A ferret nobody can read answers its id.
   */
  describeFerret?(ferret: string): Promise<{ readonly name: string; readonly job?: string }>;
  /**
   * Ferretry's own ONE item for a ferret that works by itself and has nobody above it to pass a question on (or, for a value or a code,
   * always): the ferret's whole `question`, under a title that names it. A second question while the item is open JOINS it (`joined`;
   * nothing of the first is lost). The owner's answer is typed into the ferret like any answer. Throws for a ferret
   * {@link AsksApiV2.ownerReach} allows. It tells nobody: a door that must tell the lead calls `tell` itself. For QUESTIONS in words ONLY: the answer is
   * typed into the ferret as text, so it lands in its transcript, and the item says never to type a password or code there. A value, a code or a phone
   * approval is asked through its own input ask, never through this.
   */
  passToOwner?(ferret: string, question: string): Promise<{ readonly ref: AskRef; readonly joined: boolean }>;
  /** Which of these asks are open notices their ferret finished (they wait for the owner's Got it). Tidy's port; no wire shape carries it. */
  finishedAmong?(refs: readonly AskRef[]): Promise<readonly AskRef[]>;
  /**
   * Tells a ferret something in its own terminal, once per `sendId` (`'known'`: already queued, sent or delivered). ONLY the
   * Vault's, Accounts' and Board's views have this (Board tells a task's lead what the owner decided about its plan); every
   * other caller's view has no `tell`. The text is the caller's and never a secret.
   */
  tell?(ferret: string, text: string, sendId: string, options?: { readonly hold?: true }): Promise<'queued' | 'known'>;
  /**
   * A one-off request's own small topic and its agenda (a code, a sign-in, a full disk), made once per `key` (a repeat answers the same
   * two ids). The agenda is found again by `find({ key: oneOffKey(key) })` and closed with `close` when the request ends.
   * Absent on a build with no topics.
   */
  oneOff?(input: OneOffInput): Promise<OneOffRef>;
  /**
   * ONLY a fixed daemon part (Warden, the board, logins, detected prompts, held changes, health checks) raises a Request: an agenda that
   * blocks work, with its expiry and default (never an implicit yes). One per problem: a raise with the key an open Request holds JOINS it
   * (`joined`; `covered` when a yes already given covers the late joiner). Any other caller is refused. Absent on a build with no topics.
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
   * A STANDING topic (a project's owner approvals): made once per `key`, the same topic back on every later call. Absent on a build with no topics.
   */
  standingTopic?(input: StandingTopicInput): Promise<AskId>;
  /**
   * An AGENDA on a topic (a question for the owner with its options, linked to the tasks it is about), raised ONCE per `meta.raiseKey`:
   * a second raise under the same key answers the agenda the first made, so the same question is never asked twice. The owner's reply
   * reaches this caller's `apply` and `answers` like any ask's. `tabs` hold the long words (a whole plan) as pages of the item, and its
   * `context` is then what the item needs from the owner. Absent on a build with no topics.
   */
  raiseAgenda?(agenda: AgendaRaise, meta: RaiseMeta): Promise<AskId>;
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
   * Puts a fact on the item in which `by` (the ferret that raised it) told a result: the line stands before its words, and a Got it
   * (with its `after` and the sentence that asks for it) becomes the offered choice, whose answer reaches the ferret like any other. One he already put away with Got it comes back with it; never one he
   * answered otherwise, dismissed, or a Request. `false`: nothing was written. ONLY the Board's view has this. Absent on a build with no topics.
   */
  addFact?(ref: AskRef, fact: ItemFact, meta: RequestMeta & { readonly by: string }): Promise<boolean>;
  /** Live topic fields, readable by any plugin. Absence of autonomy means the owner has not answered. */
  topicFields?(
    topic: AskRef,
  ): Promise<
    { autonomy: 'own' | 'ask' | undefined; pinned: readonly { id: string; text: string }[]; title: string } | undefined
  >;
  /** Applies the owner's matching board.autonomy answer once by answerId; a caller cannot assert a grant. */
  setTopicAutonomy?(
    topic: AskRef,
    autonomy: 'own' | 'ask',
    proof: { answerId: string },
    meta: RequestMeta,
  ): Promise<void>;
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

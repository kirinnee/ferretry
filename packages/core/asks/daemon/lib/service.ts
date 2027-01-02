import { requireTopicPreferences } from '../../contract/v2/topics.ts';
import { clipText, storableText, UNSTORABLE_TEXT_MESSAGE } from '../../contract/v2/text.ts';
import { randomUUID } from 'node:crypto';
import { type Instant, InstantSchema } from '@ferretry/std';
import type { Redaction } from '@ferretry/kernel/contract';
import {
  type ChangeMark,
  type MutationAnswer,
  SELF_CALLER,
  type Statement,
  requestDigest,
} from '@ferretry/kernel/worker-db';
import {
  actorOf,
  type AnswerId,
  type AnswerInput,
  AnswerInputSchema,
  type AnswersScope,
  AnswersScopeSchema,
  type ApplyingAnswer,
  type AskAnswerV2,
  type AskChild,
  type AskChildQuery,
  AskConflictError,
  type AskDocument,
  type AskDocumentRead,
  documentWords,
  etagOf,
  type AskFindQuery,
  AskForbiddenError,
  type AskFull,
  type AskId,
  AskIdSchema,
  type AskLineage,
  type AskMessage,
  AskNotFoundError,
  AskQueryError,
  type AskRef,
  hungThingOf,
  AskRefusedError,
  type AskRow,
  type AppliedAnswer,
  type AskSourceV2,
  type AskTab,
  type AskTarget,
  type AskVersion,
  type AsksApiV2,
  type CloseInput,
  CloseInputSchema,
  OUTCOME_REASONS,
  type NoticeInput,
  type OwnerAction,
  OwnerActionSchema,
  type Page,
  type RaiseInput,
  type RaiseMeta,
  RaiseInputSchema,
  RaiseMetaSchema,
  type RaiseParsed,
  type RequestMeta,
  RequestMetaSchema,
  type SnoozeInput,
  SnoozeInputSchema,
  type StoredRequest,
  FIND_DEFAULT_LIMIT,
  FIND_MAX_LIMIT,
  InMemoryReceipts,
  LATER_DEFAULT_DAYS,
  answerCursor,
  checkRaiseAuthority,
  digestOf,
  HUNG_ACTS_READ,
  type HungAct,
  PRESS_FIRST,
  isOwner,
  isOwnerOrLead,
  LEAD_CANNOT_CLOSE,
  oneOffProducerKey,
  ownerOnly,
  parseAnswerCursor,
  requireDeviceForRight,
  requireOwner,
  requireOwnerOrLead,
  requireOwnerOrRaiser,
  requireRaiserForRight,
  requireVersionForRight,
  WARDEN_RAISER,
  doneStepsOf,
  aboutItemText,
  agendaAnswerId,
  answerSendId,
  requestAnswerId,
  deliveryText,
  moreSendId,
  moreText,
  itemOfAsk,
  itemOfRound,
  type ReplyItem,
  type StepsNote,
  toldFerret,
  tookAnswer,
} from '../../contract/v2/index.ts';
import { AskSearch, FindReader } from '../find/index.ts';
import { planItemFacts } from '../find/plans.ts';
import { planChatOf } from './chats/statements.ts';
import {
  ARRIVED_FIXED,
  askedAnew,
  givenUp,
  GONE_FIXED,
  keptWords,
  LOST_FIXED,
  planFerretsReplied,
  planWithFerret,
  planWrote,
  readerOf,
  readsWords,
  WAITS_FIXED,
} from './replies.ts';
import { planAllStopped, planStopped, writeStopped } from './stopped.ts';
import { patchedWords, readDocument } from './document.ts';
import { decidedLine, finishedOf, finishedWords } from './finished.ts';
import {
  offerAnew,
  type HeldDb,
  planHeld,
  planHeldOpen,
  planItemOf,
  planOpenActs,
  planHomeless,
  planOffersOf,
  planSpentOffers,
  planStray,
  settleHung,
} from './hung/statements.ts';
import { actsRead } from './hung/reads.ts';
import { KeyedQueue } from './keyed-queue.ts';
import { type NearCandidate, NEW_ITEM_REASON, openTwin } from './near.ts';
import type { FerretReach } from './routes/visibility.ts';
import { type AsksStorePort, unwrap } from './store/ports.ts';
import {
  type FeedScope,
  planBoard,
  planCloseNotes,
  planClosers,
  planDismissers,
  planFeed,
  planLastVersion,
  planNearOwn,
  planVersion,
} from './store/queries.ts';
import { type AskDb, idNumber, idText, type ItemFacts, toFull } from './store/rows.ts';
import {
  type NewAct,
  insertAct,
  insertAsk,
  insertKey,
  insertMessage,
  insertTabs,
  insertVersion,
  moveAsk,
  settleAnswered,
  repointKey,
  replaceWording,
  deleteTabs,
  backfillVersionShape,
  finishAsk,
  MAX_OPEN_PER_FERRET,
  wordingOf,
} from './store/statements.ts';
import {
  clearAnswering,
  markAnswering,
  planObject,
  type ObjectDb,
  type TopicProjection,
  projectionOf,
  writeProjection,
} from './topics/statements.ts';
import {
  type PendingAnswer,
  etagTarget,
  pendingOf,
  pendingRefusal,
  receiptKey,
  recordedRefusal,
  replyPayload,
  roundsIn,
  sameReply,
} from './agenda-answers.ts';
import { besideTheAnswer } from './topics/standing-items.ts';
import type { AgendaFormField } from '../../contract/snapshot/agenda.ts';

/** What the service needs from the daemon: a clock, the wake-ups it publishes, and who may `tell`. */
export interface AsksServiceDeps {
  readonly store: AsksStorePort;
  /** The vault's read-scoped redaction: every title, summary and child text a Find read serves leaves it masked. */
  readonly redaction: Pick<Redaction, 'read'>;
  readonly lineage: AskLineage;
  /** Who is in whose lineage and who the Warden started: what a ferret's SEARCH is judged by (the per-ferret board reads' rule). Absent: a ferret's search finds nothing. */
  readonly reach?: FerretReach;
  /** `after` is the kernel clock's timer (a cancel is returned): the apply deadline never reads a global timer. */
  readonly clock: {
    now(): string;
    nowMs(): number;
    after(delayMs: number, fn: () => void): () => void;
    yieldToLoop?(): Promise<void>;
  };
  readonly publish: {
    answered(payload: { readonly ask: AskId; readonly answerId: AnswerId; readonly raiser: string }): void;
    changed(payload: { readonly ask: AskId }): void;
  };
  /** The call name of a ferret, for a sentence that names one; none: the sentence says "another ferret". */
  readonly nameOf?: (ferret: string) => Promise<string | undefined>;
  /** The plugins whose view has `tell` (the Vault, Accounts). */
  readonly tellers: ReadonlySet<string>;
  /** How long a raiser's `apply` may take before the answer is refused `source_timeout` (M6); default {@link APPLY_DEADLINE_MS}. */
  readonly applyDeadlineMs?: number;
  /** One-line warnings for the daemon's log; default none. */
  readonly warn?: (message: string) => void;
}

/** How many items are named when a ferret stops or starts. */
const ITEMS_TOLD = 10;
/** How long an item its ferret never came back to keeps the acts on it, once the person answered the item itself. */
const ACT_WAITS_MS = 24 * 60 * 60 * 1_000;
/** A raiser that has not answered `apply` by then is stuck: the ask is freed, the answer stays owed (M6). */
const APPLY_DEADLINE_MS = 30_000;
/** How much longer than the apply deadline a round may be answering before an expiry settles it with its raiser itself. */
const SETTLE_MARGIN_MS = 30_000;
/** The longest the expiry sweep waits for one raiser's `apply` of an overdue round: short, so one dead raiser costs a sweep seconds, not a minute. */
const SETTLE_DEADLINE_MS = 5_000;

/** What a decision wants committed: the statements, the marks and effects that ride in the same transaction, and what to publish afterwards. */
interface Decision {
  readonly statements: readonly Statement[];
  readonly changes?: readonly ChangeMark[];
  readonly outbox?: readonly { readonly effectId: string; readonly kind: string; readonly payload: string }[];
  readonly result?: unknown;
  readonly answered?: { readonly answerId: AnswerId; readonly raiser: string };
  /** The item was closed with all its ferret had: what the owner did was not about this one. */
  readonly withItsFerret?: true;
}

/** What came of an answer, in the raiser's one line for the person who gave it. */
export interface Did {
  readonly did?: string;
}

/** What the giver of a reply hears back: the ferret its words go to, `null` when they go to none. An older machine says nothing. */
export interface Told {
  readonly told?: string | null;
}

/** The decision with whom its words go to as its answer, so a repeat of the request hears the same. */
const sayingWhom = (decision: Decision): Decision => {
  const [effect] = decision.outbox ?? [];
  const told = effect === undefined ? null : (JSON.parse(effect.payload) as { readonly ferret: string }).ferret;
  return { ...decision, result: { told } satisfies Told };
};

/** How many times a decision is remade when another writer moved the ask between the read and the guarded write. */
const ATTEMPTS = 5;
const MAX_MESSAGE = 2_048;

const raisedOf = (row: AskDb) => ({ raisedBy: row.raised_by, from: row.from_ferret, kind: row.kind });

const targetOf = (row: AskDb): AskTarget => ({
  ferret: row.from_ferret ?? undefined,
  ownerOnly: row.raiser === WARDEN_RAISER,
});

/** Who may write an item's words: the owner or its raiser, and of a question for a right its raiser alone. */
const requireWriter = (by: string, row: AskDb): void => {
  requireOwnerOrRaiser(by, row.raiser);
  requireRaiserForRight(by, { raiser: row.raiser, raiseKey: row.raise_key });
};

const askNumber = (ref: string): number => {
  const parsed = AskIdSchema.safeParse(ref);
  if (!parsed.success) throw new AskNotFoundError(ref);
  return idNumber(parsed.data);
};

const mark = (id: number): ChangeMark => ({ entity: 'ask', id: idText(id), tombstone: false });

/**
 * The verbs of the ask API that do NOT reach the two objects (the Work model): a topic is only ever written WHOLE (`PUT /v1/topics/:id`)
 * and has no turn, no type and no action, so no verb here moves one; an agenda is replied to only through
 * `POST /v1/agendas/:id/answer`, which checks the reply against the round it answers, and rewritten only through `PUT /v1/agendas/:id`.
 * What an agenda may still take here is the raiser's or the owner's clear (`close`, a dismissal), its `say`, and the OWNER putting it off and
 * bringing it back (`fy agenda snooze`): the same time a Later in the app sets, so it needs no reply to the round ({@link requireToPutOff}).
 */
const TOPIC_REFUSES: ReadonlySet<string> = new Set([
  'answer',
  'close',
  'snooze',
  'patch',
  'say',
  'owner-dismiss',
  'owner-resolve',
  'owner-snooze',
  'owner-unsnooze',
]);
/** What a round says to a reply (see {@link AsksService.#roundGate}). */
type RoundGate = { readonly kind: 'fresh'; readonly answerId: AnswerId } | { readonly kind: 'recorded' };

/** The verbs that are refused while an answer to the item is out with its raiser. */
const WAITS_FOR_ANSWER: ReadonlySet<string> = new Set(['close', 'owner-dismiss', 'snooze', 'owner-snooze']);
const AGENDA_REFUSES: ReadonlySet<string> = new Set(['answer', 'patch', 'owner-resolve']);

/** Refuses a verb of the ask API on a topic or an agenda (see above); the agenda's own reply path (`via: 'agenda'`) is let through for an agenda only. */
function refuseObject(row: AskDb, verb: string, via: 'agenda' | undefined): void {
  const ref = idText(row.id);
  if (via === 'agenda') {
    if (row.kind !== 'agenda') throw new AskNotFoundError(ref);
    return;
  }
  if (row.kind === 'topic' && TOPIC_REFUSES.has(verb))
    throw new AskRefusedError(
      `${ref} is a topic: it has no answer and no turn, and is written whole (PUT /v1/topics/${ref}, fy topic put)`,
      'invalid',
    );
  if (row.kind === 'agenda' && AGENDA_REFUSES.has(verb))
    throw new AskRefusedError(
      `${ref} is an agenda: reply through POST /v1/agendas/${ref}/answer (fy agenda doc answer), which checks the reply against the round`,
      'invalid',
    );
}

/** Who may put an ITEM off and bring it back by the plain verb: the owner, and off only while it is open. A lead's Later answers a round that asks for one, in the app's road. */
function requireToPutOff(by: string, row: AskDb, until: string | null): void {
  if (row.kind !== 'agenda') return;
  requireOwner(by, 'putting an item off');
  if (until !== null && row.state !== 'open') throw new AskRefusedError('that ask is closed', 'closed');
}

/**
 * AsksApiV2 over `asks.sqlite` (PLAN §2.1, §4). One service per machine; {@link AsksService.view} is one caller's AsksApiV2.
 *
 * Exactly once: every write is ONE worker transaction that also stamps `requests(caller, request id, digest)`; a retry
 * reads the stamp first and answers the first result, another payload under the same id is `AskConflictError`. The
 * in-memory receipts in front only keep two concurrent copies of one request from both reaching `apply`.
 * Side effects (typing an answer into a ferret) are outbox rows in the same transaction, drained once under a lease.
 */
export class AsksService {
  readonly #deps: AsksServiceDeps;
  /** The looks at whether a ferret stands, one after another ({@link ferretStands}). */
  #standing: Promise<void> = Promise.resolve();
  readonly #receipts = new InMemoryReceipts<unknown>();
  readonly #sources = new Map<string, AskSourceV2>();
  /** The tail of each ask's queue of acts in this process (see {@link AsksService.#single}). */
  readonly #flights = new Map<number, Promise<unknown>>();
  readonly #raises = new KeyedQueue();
  /** The answers already warned about (M6); an entry goes when its apply settles, so the set holds only what is stuck now. */
  readonly #warned = new Set<string>();
  /**
   * M3: the raiser's `apply` that outlived its deadline, per ask. The ask's queue is free after the deadline, but a DIFFERENT
   * answer must not reach the raiser while this one may still land in its world. It is refused `source_busy` (and stays owed:
   * nothing was written) until the stuck one settles; the SAME answer asked again may repeat (its id makes `apply` safe to repeat).
   */
  readonly #late = new Map<number, { readonly answerId: string; readonly running: Promise<unknown> }>();
  /**
   * The attempt (per agenda) whose outcome THIS process still owes to the durable round: set when its `apply` outlives the deadline,
   * cleared only once `#landed` has committed (or refused to commit) that outcome under the agenda's queue. The durable
   * `answering` mark is the gate, and this only says which attempt a live process is already finishing, so an act that reaches the
   * head of the queue before the landing never re-applies it as if it were left over from a restart.
   */
  readonly #owned = new Map<number, string>();

  readonly #reader: FindReader;
  readonly #search: AskSearch;

  constructor(deps: AsksServiceDeps) {
    // A change that landed marks its ask for the search index; the index job (never waited for) masks and writes it now.
    this.#deps = {
      ...deps,
      publish: {
        ...deps.publish,
        changed: payload => {
          deps.publish.changed(payload);
          this.#search.kick();
        },
      },
    };
    this.#reader = new FindReader({ store: deps.store, clock: deps.clock, redaction: deps.redaction });
    this.#search = new AskSearch({
      store: deps.store,
      clock: deps.clock,
      redaction: deps.redaction,
      ...(deps.reach === undefined ? {} : { reach: deps.reach }),
      ...(deps.warn === undefined ? {} : { warn: deps.warn }),
    });
  }

  /**
   * A change the topic service made to an ask (a topic or an agenda written whole): announced like every other change, and the search
   * index job started, because the write marked the ask. Without the start the first search after the write is a firm miss.
   */
  changed(payload: { readonly ask: AskId }): void {
    this.#deps.publish.changed(payload);
  }

  /** Starts the search index job (never waited for): once when the plugin starts, so marks left from before a restart are taken with no write and no search. */
  kickSearchIndex(): void {
    this.#search.kick();
  }

  /** Stops the search index job (its retry timer) and waits for the one in flight, on shutdown. */
  async closeSearchIndex(): Promise<void> {
    await this.#search.close();
  }

  /** Waits for this service's index job before shutdown or a fixture starts measuring ready searches. */
  async settled(): Promise<void> {
    await this.#search.settled();
  }

  /** The answers of a raiser's question that take the owner's words along ({@link AskSourceV2.wordsWith}). */
  wordsWith(raiser: string, raiseKey: string): readonly string[] {
    return this.#sources.get(raiser)?.wordsWith?.(raiseKey) ?? [];
  }

  /** Hands an answer of the owner's to the raiser of a question that was withdrawn before it came ({@link AskSourceV2.late}). */
  async lateAnswer(
    caller: string,
    ref: AskRef,
    input: AnswerInput,
    meta: RequestMeta,
  ): Promise<'applied' | { readonly ask: AskRef; readonly version: number } | undefined> {
    const by = actorOf(caller, meta.by, 'answer');
    const row = await this.#deps.store.ask(idNumber(ref));
    if (!isOwner(by) || row === undefined || row.state === 'open' || row.close_reason !== 'withdrawn') return undefined;
    const taken = await this.#sources.get(row.raiser)?.late?.({
      answerId: requestAnswerId(by, meta.requestId),
      ask: ref,
      by,
      answer: input,
      at: this.#deps.clock.now() as Instant,
      ...(row.raise_key === null ? {} : { raiseKey: row.raise_key }),
    });
    if (taken === undefined || taken === 'applied') return taken;
    const ask = AskIdSchema.parse(taken.ask);
    const again = await this.#deps.store.ask(idNumber(ask));
    return again?.state === 'open' ? { ask, version: again.version } : undefined;
  }

  /** One caller's view of the machine: the id of the plugin (or transport) the kernel handed the port to. */
  view(caller: string): AsksApiV2 {
    const api: AsksApiV2 = {
      raise: (input, meta) => this.raise(caller, input, meta),
      notify: (input, meta) => this.notify(caller, input, meta),
      answers: (scope, after) => this.answers(caller, scope, after),
      registerSource: source => void this.#sources.set(caller, source),
      ownerAnswerBarrier: () => this.#deps.store.barrier(),
      ownerAction: (action, meta) => this.ownerAction(caller, action, meta),
      answer: async (ref, answer, meta) => void (await this.answer(caller, ref, answer, meta)),
      close: (ref, input, meta) => this.close(caller, ref, input, meta),
      closeIfRevision: (ref, revision, input, meta) => this.closeIfRevision(caller, ref, revision, input, meta),
      snooze: (ref, input, meta) => this.snooze(caller, ref, input, meta),
      find: query => this.find(caller, query),
      // read-scoped: none — AskSearch opens the vault's read scope itself and answers masked text only
      search: (query, options) => this.#search.search(query, options),
      show: ref => this.show(ref),
      finishedAmong: refs => this.finishedAmong(refs),
      askedAgain: ref => this.askedAgain(caller, ref),
      child: ((ref: AskRef, which: AskChild, query?: AskChildQuery) =>
        this.child(ref, which, query)) as AsksApiV2['child'],
    };
    return this.#deps.tellers.has(caller)
      ? {
          ...api,
          // `from` is Asks' own: no plugin speaks as a ferret.
          tell: (ferret, text, sendId, options) =>
            this.tell(caller, ferret, text, sendId, options?.hold === true ? { hold: true } : undefined),
        }
      : api;
  }

  // ─── writes ───────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * `near` (a ferret's question or update): refuse it when it repeats an open item of its own unless it
   * names a `reason`, which is then stored as the item's first message in the SAME transaction and is part of the request's digest.
   * The check runs after a replay of the same request id and one ferret's raises go one at a time, so a lost response is replayed and two
   * at once cannot both pass.
   */
  async raise(
    caller: string,
    input: RaiseInput,
    meta: RaiseMeta,
    near?: { readonly isNew: boolean; readonly reason?: string | undefined },
  ): Promise<AskRef> {
    const parsed = RaiseInputSchema.parse(input);
    const { requestId, raiseKey, mode } = RaiseMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'raise');
    checkRaiseAuthority(parsed, by, caller);
    if (mode === 'standing' && parsed.kind !== 'notice' && parsed.kind !== 'task')
      throw new AskRefusedError('a standing ask is a notice or a task', 'invalid');
    if (near?.reason !== undefined && !storableText(near.reason))
      throw new AskRefusedError(UNSTORABLE_TEXT_MESSAGE, 'invalid');
    // The digest of a raise with no reason is exactly the one the program of today wrote, so a retry of a lost response still matches it.
    const digest = digestOf(
      'raise',
      near?.reason === undefined
        ? [parsed, raiseKey ?? null, mode ?? null]
        : [parsed, raiseKey ?? null, mode ?? null, near.reason],
    );
    const run = async (): Promise<AskRef> =>
      (await this.#once(by, requestId, digest, () =>
        this.#raise(by, requestId, digest, parsed, raiseKey, mode, near),
      )) as AskRef;
    if (near === undefined) return await run();
    // One at a time per ferret, so two equal ones at once make one.
    return await this.#raises.run(`ferret:${by}`, run);
  }

  notify(caller: string, input: NoticeInput, meta: RaiseMeta): Promise<AskRef> {
    return this.raise(caller, { ...input, kind: 'notice' } as RaiseInput, meta);
  }

  async #raise(
    by: string,
    requestId: string,
    digest: string,
    parsed: RaiseParsed,
    raiseKey: string | undefined,
    mode: 'standing' | undefined,
    near?: { readonly isNew: boolean; readonly reason?: string | undefined },
  ): Promise<AskRef> {
    const { store, clock } = this.#deps;
    const replay = await this.#replayed(by, requestId, digest);
    if (replay !== undefined) return (replay as { ask: AskRef }).ask;
    // The very same question of this ferret is open already: that one is the answer, and nothing new is made.
    if (near?.isNew === false) {
      const twin = await this.openTwin(by, parsed);
      if (twin !== undefined) return twin.id as AskRef;
    }
    const stamp = (ask: AskRef) => ({ caller: by, requestId, digest, result: JSON.stringify({ ask }) });
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const known = raiseKey === undefined ? undefined : await store.keyed(by, raiseKey);
      const at = clock.now();
      // A plain key names its ask for life; a standing key keeps ONE ask current while it is open.
      if (known !== undefined && (mode !== 'standing' || known.state === 'open')) {
        const ref = idText(known.id);
        const same = mode !== 'standing' || known.wording === wordingOf(parsed);
        const statements = same
          ? []
          : [
              replaceWording(known.id, known.version, parsed, parsed.kind !== 'notice'),
              deleteTabs(known.id),
              ...insertTabs(known.id, parsed),
              ...insertVersion(known.id, known.version + 1, at, parsed),
            ];
        // M5: the same single-flight as an answer, so a re-word never bumps the version under an `apply` in flight.
        const done = await this.#single(
          known.id,
          async () =>
            await store.commit({
              request: stamp(ref),
              statements,
              ...(same ? {} : { changes: [mark(known.id)] }),
            }),
        );
        if (!done.ok && done.error.kind === 'stale') continue;
        const answer = unwrap(done);
        if (!answer.replayed && !same) this.#deps.publish.changed({ ask: ref });
        return ref;
      }
      const id = await store.nextId();
      const ref = idText(id);
      const statements: Statement[] = [
        insertAsk({ id, input: parsed, raiser: by, raiseKey: raiseKey ?? null, at }),
        ...(raiseKey === undefined
          ? []
          : [known === undefined ? insertKey(by, raiseKey, id) : repointKey(by, raiseKey, known.id, id)]),
        ...insertTabs(id, parsed),
        ...insertVersion(id, 1, at, parsed),
        ...(near?.reason === undefined
          ? []
          : [insertMessage(id, by, clipText(`${NEW_ITEM_REASON}${near.reason}`, MAX_MESSAGE), at)]),
      ];
      const done = await store.commit({ request: stamp(ref), statements, changes: [mark(id)] });
      if (!done.ok && done.error.kind === 'stale') {
        // Statement 0 is the insert (a ferret already holding the most open asks); any other is the key (somebody raised it first): read again.
        if (done.error.statement === 0)
          throw new AskRefusedError(
            `${parsed.from ?? 'that ferret'} already has the most open asks it may (${String(MAX_OPEN_PER_FERRET)}): answer or close one first`,
            'full',
          );
        continue;
      }
      const answer = unwrap(done);
      if (!answer.replayed) this.#deps.publish.changed({ ask: ref });
      return (JSON.parse(answer.result) as { ask: AskRef }).ask;
    }
    throw new AskRefusedError('the ask kept changing while it was raised; try again', 'busy');
  }

  async answer(caller: string, ref: AskRef, input: AnswerInput, meta: RequestMeta): Promise<Did> {
    const answer = AnswerInputSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'answer');
    return (await this.#act(by, requestId, 'answer', ref, answer, {
      authorize: async row => await requireOwnerOrLead(by, targetOf(row), this.#deps.lineage, 'answering'),
      decide: async row => await this.#decideAnswer(by, requestId, row, answer, { ref, durable: false }),
    })) as Did;
  }

  /**
   * The answer to an AGENDA, the one path an agenda is answered by (`TopicsService.answerAgenda`). It is {@link AsksService.answer}'s
   * own act, in the ask's own queue, with `check` run on the row AS THE QUEUE HOLDS IT (so the round the reply answers is the
   * round the answer then applies to); a reply that does not fit is refused before the raiser's `apply` is reached.
   */
  async answerAgenda(
    caller: string,
    ref: AskRef,
    input: AnswerInput,
    etag: string,
    meta: RequestMeta,
    check: (row: AskDb) => void | Promise<void>,
  ): Promise<Told> {
    const answer = AnswerInputSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'answer');
    let round: RoundGate = { kind: 'fresh', answerId: agendaAnswerId(ref, 0) };
    return (await this.#act(by, requestId, 'answer', ref, replyPayload(answer, etag), {
      via: 'agenda',
      authorize: async row => {
        await requireOwnerOrLead(by, targetOf(row), this.#deps.lineage, 'answering');
        // ONE ATTEMPT AT A TIME: the whole etag and the round's own state decide before the reply is looked at (see agenda-answers.ts).
        round = await this.#roundGate(row, etag, answer);
        if (round.kind !== 'recorded') await check(row);
      },
      // An agenda's round holds its attempt (open, answering, answered) in the same document the rewrite reads.
      decide: async row =>
        round.kind === 'recorded'
          ? // The round has this very reply already: its words went to the ferret this item has.
            { statements: [], result: { told: toldFerret(raisedOf(row), answer) ?? null } satisfies Told }
          : sayingWhom(
              await this.#decideAnswer(by, requestId, row, answer, {
                ref,
                etag,
                durable: true,
                answerId: round.answerId,
              }),
            ),
    })) as Told;
  }

  /**
   * One more line of the owner on an item ({@link AgendaMoreSchema}): kept with the item and told to the ferret by the answer's own outbox, never by a
   * message of the chat, which would arrive before an answer that still waits there. On an item they answered it moves nothing. With `etag` the item still
   * waits for a press: it goes to the ferret that reads the words, and its version stays, so a press sent at the same moment still counts.
   */
  async addWords(
    caller: string,
    ref: AskRef,
    words: string,
    meta: RequestMeta,
    /** Asked in the item's own queue, on the row as it stands: an item that was joined refuses here, and the caller takes the words to where it went. */
    check?: (row: AskDb) => Promise<void>,
    etag?: string,
  ): Promise<Told> {
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'answer');
    if (etag !== undefined) return await this.#wordsBeside(by, requestId, ref, words, etag, check);
    return (await this.#act(
      by,
      requestId,
      'more',
      ref,
      { words },
      {
        authorize: async row => {
          requireOwner(by, 'A line on an answered item');
          await check?.(row);
          // A topic answers nothing, and a secret is never typed as words.
          if (row.raised_by !== 'agent' || row.from_ferret === null || row.kind === 'topic' || row.kind === 'input')
            throw new AskRefusedError('no ferret reads words on this item: they stay yours', 'invalid');
          // The answer it followed did not count, or the ferret asks anew: a line that goes alone would answer nothing and tell half of it.
          if (row.state === 'open')
            throw new AskRefusedError(
              'This item waits for an answer again, so this line did not go. Send answers it.',
              'not_answered',
            );
        },
        decide: row => {
          const at = this.#deps.clock.now();
          return sayingWhom({
            statements: [insertMessage(row.id, by, keptWords(words), at)],
            changes: [mark(row.id)],
            outbox: [
              {
                effectId: moreSendId(ref, requestId),
                kind: 'deliver',
                // `at`: a stop that came after these words is not undone by them (the drainer compares it), as for a `tell`.
                payload: JSON.stringify({ ferret: row.from_ferret, text: moreText(idText(row.id), words), at }),
              },
            ],
          });
        },
      },
    )) as Told;
  }

  async #wordsBeside(
    by: string,
    requestId: string,
    ref: AskRef,
    words: string,
    etag: string,
    check: ((row: AskDb) => Promise<void>) | undefined,
  ): Promise<Told> {
    let reader: string | undefined;
    return (await this.#act(
      by,
      requestId,
      'more',
      ref,
      { words, etag },
      {
        authorize: async row => {
          requireOwner(by, 'Words on an item');
          await check?.(row);
          if (row.state !== 'open') throw new AskRefusedError('that ask is closed', 'closed');
          if (etag !== etagOf(idText(row.id), row.version))
            throw new AskRefusedError('the ask changed since you read it', 'ask_changed');
          const chat = await this.#deps.store.one<{ ferret: string | null }>(planChatOf(row.id));
          reader = readsWords(row) ? readerOf({ ...row, chat: chat?.ferret ?? null }) : undefined;
          if (reader === undefined)
            throw new AskRefusedError('no ferret reads words on this item: they stay yours', 'invalid');
        },
        decide: async row => {
          const at = this.#deps.clock.now();
          const item = (await this.#itemOf(row)) ?? { id: idText(row.id), title: row.title, questions: [] };
          return sayingWhom({
            statements: [
              {
                sql: "UPDATE asks SET waiting = 'ferret', snoozed_until = NULL WHERE id = ? AND state = 'open' AND version = ?",
                params: [row.id, row.version],
                expectChanges: 1,
              },
              insertMessage(row.id, by, keptWords(words), at),
            ],
            changes: [mark(row.id)],
            outbox: [
              {
                effectId: moreSendId(idText(row.id), requestId),
                kind: 'deliver',
                payload: JSON.stringify({ ferret: reader, text: aboutItemText(item, words, { needsPress: true }), at }),
              },
            ],
          });
        },
      },
    )) as Told;
  }

  /**
   * What a ferret is told of a reply to an item that is over by now (it was joined into another): the ordinary text of a reply about THAT item, so
   * every reader finds what the owner typed. `title`: the item's own and where it went.
   */
  async replyText(
    row: AskDb,
    said: { readonly words: string } | { readonly answer: AnswerInput },
    by: string,
    title: string,
  ): Promise<string> {
    const item = { ...((await this.#itemOf(row)) ?? { id: idText(row.id), questions: [] }), title };
    const words = 'words' in said ? said.words : said.answer.effect === 'clarify' ? said.answer.text : undefined;
    if (words !== undefined) return aboutItemText(item, words);
    const { answer } = said as { readonly answer: AnswerInput };
    return deliveryText(
      `^${idText(row.id)}`,
      title,
      answer,
      by,
      await this.#formFields(row, answer),
      await this.#stepsNote(row, answer),
      await this.#choiceLabel(row, answer),
      item,
    );
  }

  /**
   * The owner's answer on an item that had no ferret, for the one that gets it at `at`: the message it would have got then. Nothing where no answer stands.
   * `hold`: it waits until that ferret runs, and does not start it.
   */
  async handedOver(
    id: number,
    ferret: string,
    at: string,
    hold: boolean,
  ): Promise<NonNullable<Decision['outbox']>[number][]> {
    const row = await this.row(idText(id));
    if (row === undefined || (row.state !== 'answered' && row.waiting !== 'ferret')) return [];
    const act = await this.#deps.store.one<{ answer_id: string; answer_json: string; by: string }>({
      sql: 'SELECT answer_id, answer_json, by FROM ask_acts WHERE ask_id = ? ORDER BY seq DESC LIMIT 1',
      params: [id],
    });
    if (act == null) return [];
    const answer = JSON.parse(act.answer_json) as AnswerInput;
    const its: AskDb = { ...row, from_ferret: ferret, raised_by: 'agent' };
    const [told] = this.#deliver(
      its,
      act.by,
      act.answer_id as AnswerId,
      answer,
      await this.#formFields(row, answer),
      await this.#stepsNote(row, answer),
      await this.#choiceLabel(row, answer),
      await this.#itemOf(row),
    );
    if (told === undefined) return [];
    return [{ ...told, payload: JSON.stringify({ ...JSON.parse(told.payload), at, ...(hold ? { hold: true } : {}) }) }];
  }

  /** An agenda's `later` reply: {@link AsksService.snooze} with the same `check` inside the ask's queue as {@link AsksService.answerAgenda}. */
  async snoozeAgenda(
    caller: string,
    ref: AskRef,
    input: { readonly until?: string; readonly version?: number },
    etag: string,
    meta: RequestMeta,
    check: (row: AskDb) => void | Promise<void>,
  ): Promise<{ readonly until: string }> {
    // The version the reply was read at is part of the request (its digest), so the same id with another etag is another request.
    const snoozing = SnoozeInputSchema.extend({
      until: InstantSchema.optional(),
      version: AnswerInputSchema.shape.version,
    }).parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'snooze');
    return (await this.#act(
      by,
      requestId,
      'snooze',
      ref,
      { snoozing, etag },
      {
        via: 'agenda',
        authorize: async row => {
          await requireOwnerOrLead(by, targetOf(row), this.#deps.lineage, 'snoozing');
          await this.#roundGate(row, etag, undefined);
          await check(row);
        },
        // No time given: the agenda returns after LATER_DEFAULT_DAYS, counted from this clock at the moment it is parked
        // (decided here, not before the queue, so a retry of the same request is the same request and the recorded time is the first).
        decide: row => {
          const until = snoozing.until ?? this.#laterDefault();
          // The time recorded is the answer: a replay of this request returns it from the receipt, whatever the ask says later.
          return { ...this.#decideSnooze(row, until), result: { until } };
        },
      },
    )) as { readonly until: string };
  }

  #laterDefault(): string {
    return new Date(Date.parse(this.#deps.clock.now()) + LATER_DEFAULT_DAYS * 86_400_000).toISOString();
  }

  /**
   * Runs `run` alone on one ask: after every act already queued on it and before the next (the queue an answer's `apply` holds).
   * The agenda's whole writes run here, so a rewrite and a reply to the same agenda are never both half way through.
   */
  async exclusive<T>(ref: string, run: () => Promise<T>): Promise<T> {
    const id = askNumber(ref);
    return await this.#single(id, async () => {
      // A round whose answer was left out (a restart) is settled with its raiser before anything rewrites the agenda.
      const row = await this.#deps.store.ask(id);
      if (row !== undefined) await this.#settle(row);
      return await run();
    });
  }

  async close(caller: string, ref: AskRef, input: CloseInput, meta: RequestMeta): Promise<void> {
    await this.#close(caller, ref, input, meta, undefined);
  }

  /**
   * Closes the ask ONLY IF it is open at exactly `revision` (the `version` a reader saw), and says whether THIS call did it.
   * The check and the close are one decision inside the ask's own queue and one commit, so an edit that moved the version
   * (an agenda patch, a standing re-word) makes the stale close `consumed: false` and leaves the ask open. A replay of the
   * same request answers `false` too (its first result is not kept): the caller reads the ask, never assumes.
   */
  async closeIfRevision(
    caller: string,
    ref: AskRef,
    revision: number,
    input: CloseInput,
    meta: RequestMeta,
  ): Promise<{ readonly consumed: boolean }> {
    const { consumed } = await this.closeIfRevisionOutcome(caller, ref, revision, input, meta);
    return { consumed };
  }

  /** As {@link closeIfRevision}, and whether the request took effect (this call, or the first time it came: a retry's receipt). Only the route reads `landed`. */
  async closeIfRevisionOutcome(
    caller: string,
    ref: AskRef,
    revision: number,
    input: CloseInput,
    meta: RequestMeta,
  ): Promise<{ readonly consumed: boolean; readonly landed: boolean }> {
    const state = { consumed: false };
    const answer = (await this.#close(caller, ref, input, meta, { revision, state })) as
      | { consumed?: boolean }
      | undefined;
    // `consumed`: THIS call took the revision. `landed`: the request took effect, this time or when it first came (a retry's receipt).
    return { consumed: state.consumed, landed: answer?.consumed === true };
  }

  async #close(
    caller: string,
    ref: AskRef,
    input: CloseInput,
    meta: RequestMeta,
    only: { readonly revision: number; readonly state: { consumed: boolean } } | undefined,
  ): Promise<unknown> {
    const { withItsFerret, ...words } = input;
    const closing = CloseInputSchema.parse(words);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'close');
    return await this.#act(
      by,
      requestId,
      only === undefined ? 'close' : `close-if:${String(only.revision)}`,
      ref,
      closing,
      {
        authorize: async row => {
          // A lead may also dismiss its sub-ferret's ask (never a Request the owner is asked, or one whose default ran: that is the owner's to
          // answer or close, its raiser ends it with `end`); every other reason is the owner's or the raiser's.
          if (closing.reason === 'dismissed' && (await isOwnerOrLead(by, targetOf(row), this.#deps.lineage))) {
            if (!isOwner(by) && (await this.#ownerHolds(row))) throw new AskForbiddenError(LEAD_CANNOT_CLOSE);
            return;
          }
          requireOwnerOrRaiser(by, row.raiser);
        },
        decide: async row => {
          // Reset on every attempt: a commit that lost to another writer is decided again from the row it now sees.
          if (only !== undefined) only.state.consumed = false;
          // An agenda the owner answered gains how it came out (once): the answer and the time it ended are the owner's and stay.
          if (
            only === undefined &&
            row.kind === 'agenda' &&
            row.state === 'answered' &&
            row.close_reason === null &&
            OUTCOME_REASONS.includes(closing.reason)
          )
            return { statements: [settleAnswered(row.id, row.version, closing.reason)], changes: [mark(row.id)] };
          // An item the owner answered stays as it was recorded, but its raiser is through with it: what still waits on it stands alone again, now.
          if (only === undefined && row.kind === 'agenda' && row.state === 'answered') {
            const freed = (await this.#deps.store.rows<{ id: number }>(planHeldOpen(row.id))).map(each => each.id);
            if (freed.length > 0)
              return {
                statements: settleHung(row.id, freed, true),
                changes: [mark(row.id)],
              };
          }
          if (row.state !== 'open') return { statements: [], result: { consumed: false } };
          // A finished item waits for the owner's Got it: the ferret's own withdraw (a retry of done, a stale Tidy plan) never removes it.
          if (closing.reason === 'withdrawn' && row.kind === 'notice') {
            const last = await this.#deps.store.rows<{ content_json: string }>(planLastVersion(row.id));
            if (finishedOf(last[0]?.content_json) !== undefined) return { statements: [], result: { consumed: false } };
          }
          // An agenda finished through the one door waits the same way: a Got it round that begins with the daemon's own lead.
          if (closing.reason === 'withdrawn' && row.kind === 'agenda') {
            const found = await this.#deps.store.rows<{ w: string | null; t: string | null }>({
              sql: "SELECT json_extract(body_json, '$.whereWeAre') AS w, json_extract(body_json, '$.rounds[#-1].action.type') AS t FROM ask_objects WHERE ask_id = ? LIMIT 1",
              params: [row.id],
            });
            const w = found[0]?.w ?? '';
            if (found[0]?.t === 'got-it' && (w.startsWith('Finished: ') || w.startsWith('You did not answer this: ')))
              return { statements: [], result: { consumed: false } };
          }
          if (only !== undefined && row.version !== only.revision)
            return { statements: [], result: { consumed: false } };
          if (only !== undefined) only.state.consumed = true;
          const at = this.#deps.clock.now();
          const statements: Statement[] = [
            moveAsk(row.id, row.version, {
              state: 'dismissed',
              closedAt: at,
              closeReason: closing.reason,
            }),
            // The reason the closer gave is a message stamped with the close, last in it: history reads it back (`planCloseNotes`).
            // Never on an input card: what a person types beside it may be the secret (I109).
            ...(closing.note === undefined || closing.note.trim() === '' || row.kind === 'input'
              ? []
              : [insertMessage(row.id, by, clipText(closing.note.trim(), MAX_MESSAGE), at)]),
          ];
          const outbox: NonNullable<Decision['outbox']>[number][] = [];
          // The owner's (or lead's) own clear is an act in the feed with its effect, never an answer.
          if (closing.reason === 'dismissed' && (await isOwnerOrLead(by, targetOf(row), this.#deps.lineage))) {
            const answer: AnswerInput = { effect: 'dismiss' };
            const act = this.#act0(by, requestId, row, answer, at);
            statements.push(...insertAct(act));
            outbox.push(
              ...this.#deliver(row, by, act.answerId, answer, undefined, undefined, undefined, await this.#itemOf(row)),
            );
          }
          // The receipt keeps whether this request took effect, so an identical retry answers the same and a different request never borrows it.
          return {
            statements,
            changes: [mark(row.id)],
            outbox,
            result: { consumed: true },
            ...(withItsFerret === undefined ? {} : { withItsFerret }),
          };
        },
      },
    );
  }

  async snooze(caller: string, ref: AskRef, input: SnoozeInput, meta: RequestMeta): Promise<void> {
    const snoozing = SnoozeInputSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'snooze');
    await this.#act(by, requestId, 'snooze', ref, snoozing, {
      authorize: async row => {
        await requireOwnerOrLead(by, targetOf(row), this.#deps.lineage, 'snoozing');
        requireToPutOff(by, row, snoozing.until);
      },
      decide: row => this.#decideSnooze(row, snoozing.until),
    });
  }

  /**
   * The ask as the one document its raiser or the owner edits (`fy agenda show --yaml`). Raw words, so only those two read it
   * (`requireOwnerOrRaiser`): a Vault value in a tab is the raiser's own and is never masked into a file that is written back.
   */
  async document(by: string, ref: AskRef): Promise<AskDocumentRead | undefined> {
    const parsed = AskIdSchema.safeParse(ref);
    const found = parsed.success ? await readDocument(this.#deps.store, idNumber(parsed.data)) : undefined;
    if (found === undefined) return undefined;
    requireOwnerOrRaiser(by, found.row.raiser);
    // An agenda has its own document (`fy agenda show --yaml` reads the item, `fy agenda doc show` the old shape): this one is for the other asks.
    if (found.row.kind === 'agenda')
      throw new AskRefusedError(
        `${ref} is an agenda made the old way (no about, where or need): read it with \`fy agenda doc show ${ref} --yaml\``,
        'invalid',
      );
    return found.read;
  }

  /**
   * Replaces the open ask's words with the document, once per request id. A document that says what the ask already says is
   * a no-op (no version, whatever its etag); otherwise its etag must be the ask's current one (`stale`), and the words, the
   * tabs and a new version row go in ONE transaction (the standing re-raise's own statements). `projection` (a topic written whole onto
   * an old item) is the id, title and type each tab was written with: it is recorded in that same transaction, and a write that changes
   * only it is a change too.
   */
  async patch(
    caller: string,
    ref: AskRef,
    document: AskDocument,
    meta: RequestMeta,
    projection?: TopicProjection,
    /** A ferret's own `put` is checked for fields left as they were; a plugin, the machine and a topic written onto an item are not. */
    options: { readonly ferret?: boolean } = {},
  ): Promise<{ readonly etag: string; readonly changed: boolean }> {
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'patch');
    let changed = false;
    await this.#act(by, requestId, 'patch', ref, document, {
      authorize: row => requireWriter(by, row),
      decide: async row => {
        if (row.state !== 'open')
          throw new AskRefusedError(
            'that ask is closed: it stays as it was; put what is new on a new item (`agenda add`)',
            'closed',
          );
        if (projection !== undefined)
          requireTopicPreferences(
            by,
            projection,
            projectionOf(await this.#deps.store.one<ObjectDb>(planObject(row.id))),
          );
        const words = patchedWords(row, document);
        // A recommendation never names an option the list no longer has.
        if (document.options !== undefined) {
          const kept = new Set((document.options as readonly { label: string }[]).map(o => o.label.toLowerCase()));
          const said = (document.recommendation ?? '').toLowerCase();
          // A removed label counts only when the words name it by itself: "Ship later" names a kept option, not the removed "Ship".
          const keptSaid = [...kept].filter(label => said.includes(label));
          const gone = (JSON.parse(row.options_json ?? '[]') as readonly { label: string }[]).find(o => {
            const label = o.label.toLowerCase();
            return !kept.has(label) && said.includes(label) && !keptSaid.some(other => other.includes(label));
          });
          if (gone !== undefined)
            throw new AskRefusedError(
              `the recommendation names "${gone.label}", which is no longer an option: rewrite the recommendation`,
              'invalid',
            );
        }
        const moved =
          projection !== undefined &&
          JSON.stringify(projectionOf(await this.#deps.store.one<ObjectDb>(planObject(row.id)))) !==
            JSON.stringify(projection);
        if (wordingOf(words) === row.wording && !moved) {
          // Nothing rewritten: the answer alone is written (no new version).
          if (options.ferret === true && document.answer !== undefined) {
            // The file's etag must be the item's current one: an old file must not answer a question asked since. The version moves
            // with the message, so a concurrent answer to the old turn loses.
            if (document.etag !== etagOf(idText(row.id), row.version))
              throw new AskRefusedError('the item changed since you read it: show it again, then put', 'stale');
            changed = true;
            return {
              statements: [
                moveAsk(row.id, row.version, { waiting: 'owner' }),
                insertMessage(row.id, by, clipText(document.answer, MAX_MESSAGE), this.#deps.clock.now()),
              ],
              changes: [mark(row.id)],
            };
          }
          return { statements: [] };
        }
        if (document.etag !== etagOf(idText(row.id), row.version))
          throw new AskRefusedError('the item changed since you read it: show it again, then put', 'stale');
        changed = true;
        const at = this.#deps.clock.now();
        return {
          statements: [
            // New words on a question are a question the owner has not read yet, so it is theirs again; a notice only tells.
            replaceWording(
              row.id,
              row.version,
              words,
              document.answer !== undefined || (row.kind !== 'notice' && projection === undefined),
            ),
            deleteTabs(row.id),
            ...insertTabs(row.id, words),
            ...insertVersion(row.id, row.version + 1, at, words),
            ...(document.answer === undefined
              ? []
              : [insertMessage(row.id, by, clipText(document.answer, MAX_MESSAGE), at)]),
            ...(projection === undefined ? [] : [writeProjection(row.id, projection, at)]),
          ],
          changes: [mark(row.id)],
        };
      },
    });
    const after = await this.row(ref);
    if (after === undefined) throw new AskNotFoundError(ref);
    return { etag: etagOf(idText(after.id), after.version), changed };
  }

  async ownerAction(caller: string, action: OwnerAction, meta: RequestMeta): Promise<AskFull> {
    const parsed = OwnerActionSchema.parse(action);
    const { requestId } = RequestMetaSchema.parse(meta);
    // `by` is believed only from a transport for THIS verb; the gate is the owner, never "is a transport".
    const by = actorOf(caller, meta.by, 'ownerAction');
    await this.#act(by, requestId, `owner-${parsed.action}`, parsed.ask, parsed, {
      authorize: row => {
        requireOwner(by, 'an owner action');
        // An item is the owner's to put off and to bring back, whoever it is about: the page's Undo comes this way. So is what the program asks about a
        // task while it stands in no ferret's chat.
        const puts = parsed.action === 'snooze' || parsed.action === 'unsnooze';
        const programs = puts && row.about_kind === 'task' && row.from_ferret === null;
        if (row.about_kind !== 'machine' && row.kind !== 'agenda' && !programs)
          throw new AskForbiddenError('these actions belong to the machine agenda');
        if (parsed.action === 'snooze') requireToPutOff(by, row, parsed.until);
      },
      decide: async row => {
        if (parsed.action === 'snooze') return this.#decideSnooze(row, parsed.until);
        if (parsed.action === 'unsnooze') return this.#decideSnooze(row, null);
        if (row.state !== 'open') return { statements: [] };
        const at = this.#deps.clock.now();
        // By design: these are the MACHINE agenda's own asks (checked above), so there is no raiser world to move: `apply` is not
        // run and no `AskAnsweredV2` wake-up is published for `done`; a raiser that wants to know reads the feed (the act is in it).
        const answer: AnswerInput = { effect: parsed.action === 'dismiss' ? 'dismiss' : 'done' };
        const act = this.#act0(by, requestId, row, answer, at);
        const statements: Statement[] = [
          parsed.action === 'dismiss'
            ? moveAsk(row.id, row.version, {
                state: 'dismissed',
                closedAt: at,
                closeReason: 'dismissed',
              })
            : moveAsk(row.id, row.version, {
                state: 'answered',
                waiting: 'ferret',
                answer,
                answeredBy: by,
                closedAt: at,
              }),
          ...insertAct(act),
        ];
        if (parsed.note !== undefined)
          statements.push(insertMessage(row.id, by, clipText(parsed.note, MAX_MESSAGE), at));
        return { statements, changes: [mark(row.id)] };
      },
    });
    return (await this.show(parsed.ask)) as AskFull;
  }

  /**
   * The ferret finished an item (`fy agenda done <id> --result`): it becomes the result and a Got it, open and quiet, waiting for the
   * owner. What he decided stays on the page (`You chose Home server.`); a question he never answered says so first. The old words
   * are the version row before this one; the fact that it is finished is written into THIS version row's JSON, never into its words.
   * An item already closed or acknowledged is never opened again; one already finished is left as it is.
   */
  async finish(
    ref: AskRef,
    result: string,
    meta: RequestMeta & { readonly by: string },
  ): Promise<{ readonly finished: boolean }> {
    const text = result.trim();
    if (text === '') throw new AskRefusedError('say what came out: --result "<a line or two>"', 'invalid');
    if (!storableText(text)) throw new AskRefusedError(UNSTORABLE_TEXT_MESSAGE, 'invalid');
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = meta.by;
    let finished = false;
    await this.#act(by, requestId, 'finish', ref, text, {
      authorize: row => requireWriter(by, row),
      decide: async row => {
        if (row.kind === 'input' || row.kind === 'permission')
          throw new AskRefusedError(
            'an approval or an input is closed by the owner, not finished by a ferret',
            'invalid',
          );
        if (row.kind === 'agenda' || row.kind === 'topic')
          throw new AskRefusedError(
            `${ref} is a ${row.kind}: to finish it, rewrite it with fy agenda put ${ref} --file f, the item as type: got-it with what came out`,
            'invalid',
          );
        if (row.state !== 'open' && row.state !== 'answered') return { statements: [] };
        // An update the owner already acknowledged is never opened again.
        if (row.kind === 'notice' && row.state !== 'open') return { statements: [] };
        const marked = await this.#deps.store.rows<{ content_json: string }>(planLastVersion(row.id));
        if (finishedOf(marked[0]?.content_json) !== undefined) return { statements: [] };
        // An update (a notice) has no question: its result says Finished and never claims he left something unanswered.
        const answered = row.kind === 'notice' || row.state === 'answered' || row.answer_json !== null;
        const options = row.options_json === null ? [] : (JSON.parse(row.options_json) as { label: string }[]);
        const formFields =
          row.fields_json === null ? [] : (JSON.parse(row.fields_json) as { id: string; label: string }[]);
        const decided = decidedLine(
          row.answer_json === null ? undefined : (JSON.parse(row.answer_json) as AnswerInput),
          choice => options.find(option => option.label === choice)?.label ?? choice,
          id => formFields.find(field => field.id === id)?.label ?? id,
        );
        // The question the owner saw: the title, and the real ask sentence when a short title was given beside it.
        const sentence = (row.how_to_resolve ?? '').split(/\n\s*\n/u)[0]?.trim() ?? '';
        const question = sentence === '' || sentence === row.title ? row.title : `${row.title}: ${sentence}`;
        // The whole decision stays whole in a tab; the Got it itself says it in at most a few lines.
        const shortDecided =
          decided === undefined
            ? undefined
            : decided.length > 300
              ? `${clipText(decided, 260)} (shortened: his full words are in the tab “What you decided”)`
              : decided;
        const why = finishedWords({ result: text, question: clipText(question, 240), decided: shortDecided, answered });
        const words = documentWords(
          {
            etag: etagOf(idText(row.id), row.version),
            kind: 'notice',
            title: row.title,
            why,
            tabs:
              decided !== undefined && decided !== shortDecided ? [{ name: 'What you decided', body: decided }] : [],
          },
          {
            about: { kind: row.about_kind, ...(row.about_ref === null ? {} : { ref: row.about_ref }) } as never,
            urgency: Math.min(row.urgency, 1),
            ...(row.from_ferret === null ? {} : { from: row.from_ferret }),
            raisedBy: row.raised_by,
          },
        );
        finished = true;
        const lastRow =
          (
            await this.#deps.store.rows<{ v: number }>({
              sql: 'SELECT v FROM ask_versions WHERE ask_id = ? ORDER BY v DESC LIMIT 1',
              params: [row.id],
            })
          )[0]?.v ?? null;
        const at = this.#deps.clock.now();
        return {
          statements: [
            backfillVersionShape(row.id, row.kind, row.fields_json),
            finishAsk(row.id, row.version, words),
            deleteTabs(row.id),
            ...insertTabs(row.id, words),
            // The answer the owner gave goes into the finishing row with the number of the row it answered: history reads it back exactly.
            ...insertVersion(row.id, row.version + 1, at, words, {
              finished: { answered, answer: row.answer_json, on: lastRow, answerAt: row.closed_at },
            }),
          ],
          changes: [mark(row.id)],
        };
      },
    });
    return { finished };
  }

  /** The open one of `ferret` that asks this very question: every word a person reads and every answer they can press. */
  async openTwin(ferret: string, asked: RaiseInput): Promise<NearCandidate | undefined> {
    const wording = wordingOf(RaiseInputSchema.parse(asked));
    const same = (await this.nearOpen(ferret)).filter(item => item.wording === wording);
    return openTwin({ title: asked.title, ask: asked.why }, same);
  }

  /** The open items a new ask of `ferret` may repeat: all its own, by the index `asks_ferret`; no scan. */
  async nearOpen(ferret: string): Promise<readonly (NearCandidate & { readonly wording: string })[]> {
    const { store } = this.#deps;
    type Row = {
      id: number;
      title: string;
      why: string;
      wording: string;
    };
    return (await store.rows<Row>(planNearOwn(ferret, MAX_OPEN_PER_FERRET))).map(row => ({
      id: idText(row.id),
      title: row.title,
      ask: row.why,
      wording: row.wording,
    }));
  }

  async tell(
    caller: string,
    ferret: string,
    text: string,
    sendId: string,
    options?: { readonly hold?: true; readonly from?: string },
  ): Promise<'queued' | 'known'> {
    const digest = digestOf('tell', [ferret, text]);
    const done = unwrap(
      await this.#deps.store.commit({
        request: { caller, requestId: `tell:${sendId}`, digest, result: '"queued"' },
        statements: [],
        // `at` is the time it was told, from the service's clock: not part of the digest (the same line told again is still the same request).
        outbox: [
          {
            effectId: `tell:${caller}:${sendId}`,
            kind: 'deliver',
            payload: JSON.stringify({
              ferret,
              text,
              at: this.#deps.clock.now(),
              ...(options?.hold === true ? { hold: true } : {}),
              ...(options?.from === undefined ? {} : { from: options.from }),
            }),
          },
        ],
      }),
    );
    return done.replayed ? 'known' : 'queued';
  }

  /**
   * Brings back the asks whose snooze has run out: the column is cleared and the version moves, so a view refreshes and a
   * `since=` read hears of it. Each comes back as what it was when it was put off: one that is with its ferret stays with it.
   * One chunk (500) per call, in one transaction; the number woken.
   */
  async wake(): Promise<number> {
    const { store, clock } = this.#deps;
    const now = clock.now();
    const due = await store.rows<{ id: number }>({
      sql: "SELECT id FROM asks WHERE state = 'open' AND snoozed_until IS NOT NULL AND snoozed_until <= ? ORDER BY id LIMIT 500",
      params: [now],
    });
    let woken = 0;
    for (const row of due) {
      // M5: each ask is woken in ITS queue, after any answer already running on it; the write is guarded, so an ask that was
      // answered, snoozed again or woken meanwhile is left alone.
      const done = await this.#single(row.id, async () =>
        unwrap(
          await store.commit({
            request: {
              caller: 'self',
              requestId: `wake:${crypto.randomUUID()}`,
              digest: digestOf('wake', row.id),
              result: '{}',
            },
            statements: [
              {
                sql: "UPDATE asks SET snoozed_until = NULL, version = version + 1 WHERE id = ? AND state = 'open' AND snoozed_until IS NOT NULL AND snoozed_until <= ?",
                params: [row.id, now],
              },
            ],
            changes: [mark(row.id)],
          }),
        ),
      );
      if ((done.statements[0]?.changes ?? 0) > 0) {
        woken += 1;
        this.#deps.publish.changed({ ask: idText(row.id) });
      }
    }
    return woken;
  }

  /**
   * What the item says about its answer's delivery (the three lines the drainer's hooks write). Each is ONE message of the item's own, in the item's
   * own history: whether it stands is read from the messages (the requests table is swept after seven days, so a request id alone cannot be trusted).
   */
  static waitsLine = (name: string | undefined): string =>
    name === undefined
      ? 'The ferret is stopped, so your answer waits. Start it and your answer arrives.'
      : `${name} is stopped, so your answer waits. Start it and your answer arrives.`;
  static goneLine = (name: string | undefined): string =>
    `${name ?? 'The ferret'} is gone, so your answer did not arrive.`;
  static lostLine = (name: string | undefined): string =>
    `${name ?? 'The ferret'} may not have your answer: it was typed, but not confirmed. Look in its chat.`;
  static arrivedLine = (name: string | undefined): string => `${name ?? 'The ferret'} has your answer now.`;
  /** The FIXED part of each line: whether a line stands compares only this, so a rename between two looks (or a name that appears later) never doubles a line. */
  static readonly WAITS_FIXED = WAITS_FIXED;
  static readonly GONE_FIXED = GONE_FIXED;
  static readonly ARRIVED_FIXED = ARRIVED_FIXED;
  static readonly LOST_FIXED = LOST_FIXED;

  /** The ask and the messages of the item that came AFTER this answer (`deliver:<answerId>`), or after the answer a further line followed (`more:<ask>/…`); `undefined` for an effect with no act (a `tell`, a notice). */
  async #afterAnswer(effectId: string): Promise<{ askId: number; texts: readonly string[] } | undefined> {
    const [, kind, of] = /^(deliver|more):([^/]+)/u.exec(effectId) ?? [];
    if (kind === undefined || of === undefined) return undefined;
    const { store } = this.#deps;
    const act = await store.one<{ ask_id: number; at: string }>(
      kind === 'deliver'
        ? { sql: 'SELECT ask_id, at FROM ask_acts WHERE answer_id = ? LIMIT 1', params: [of] }
        : {
            // Words on an item that still waits for a press follow no answer: what is said after their newest words is about these.
            sql: `SELECT id AS ask_id, coalesce((SELECT max(at) FROM ask_acts WHERE ask_id = ?1 AND state <> 'open'),
                    (SELECT max(at) FROM ask_messages WHERE ask_id = ?1 AND (who = 'host' OR who LIKE 'device:%')), raised_at) AS at FROM asks WHERE id = ?1 LIMIT 1`,
            params: [askNumber(of as AskRef)],
          },
    );
    if (act === undefined) return undefined;
    const rows = await store.rows<{ who: string; text: string }>({
      sql: 'SELECT who, text FROM ask_messages WHERE ask_id = ? AND at >= ? ORDER BY seq LIMIT 500',
      params: [act.ask_id, act.at],
    });
    // Only the item's OWN lines (who = 'asks') count: a person's or a ferret's message with the same words is theirs.
    return { askId: act.ask_id, texts: rows.filter(row => row.who === 'asks').map(row => row.text) };
  }

  /** Writes ONE message on the item, once per request id; the item's own change is published when it was really written. */
  async #sayOnItem(
    askId: number,
    requestId: string,
    text: string | undefined,
    also: readonly Statement[] = [],
  ): Promise<void> {
    const { store, clock } = this.#deps;
    const done = await this.#single(askId, async () =>
      unwrap(
        await store.commit({
          request: { caller: 'self', requestId, digest: digestOf('say-on-item', requestId), result: '{}' },
          statements: [
            ...(text === undefined ? [] : [insertMessage(askId, 'asks', clipText(text, MAX_MESSAGE), clock.now())]),
            ...also,
          ],
          changes: [mark(askId)],
        }),
      ),
    );
    if (!done.replayed) this.#deps.publish.changed({ ask: idText(askId) });
  }

  /**
   * The owner's answer can never reach its ferret, which is gone for good: the item says so, in one message of its own. Only an
   * answer (`deliver:<answerId>`) has an item; a `tell` has none, and this does nothing for it. Said once per answer (the request
   * id is the effect's), so a retry of the drainer after a failed `complete` adds no second line.
   */
  async answerNeverArrived(effectId: string, name: string | undefined): Promise<void> {
    await this.#gaveUp(effectId, `never-arrived:${effectId}`, AsksService.goneLine(name), AsksService.GONE_FIXED);
  }

  /** A reply ends with no ferret that has it: the item's line, once, and an open item is the owner's again (also when earlier words of theirs wrote the line). */
  async #gaveUp(effectId: string, requestId: string, line: string, fixed: string): Promise<void> {
    const after = await this.#afterAnswer(effectId);
    if (after === undefined) return;
    const said = after.texts.some(text => text.includes(fixed));
    if (said && (await this.#deps.store.ask(after.askId))?.waiting !== 'ferret') return;
    await this.#sayOnItem(after.askId, requestId, said ? undefined : line, [givenUp(after.askId, effectId)]);
  }

  /** The reply stands in a turn of its ferret now (its row in the outbox is gone): whoever shows the item reads it again and sees that the ferret works on it. */
  async replyBegan(effectId: string): Promise<void> {
    const after = await this.#afterAnswer(effectId);
    if (after === undefined) return;
    const { store, publish } = this.#deps;
    const done = unwrap(
      await store.commit({
        request: { caller: 'self', requestId: `began:${effectId}`, digest: digestOf('began', effectId), result: '{}' },
        statements: [],
        changes: [mark(after.askId)],
      }),
    );
    if (!done.replayed) publish.changed({ ask: idText(after.askId) });
  }

  /**
   * The answer was TYPED but never confirmed (the tracker gave up, or could not prove it): its row ends, and it is not typed again (it may have landed).
   * The item says so, once.
   */
  async answerNotConfirmed(effectId: string, name: string | undefined): Promise<void> {
    await this.#gaveUp(effectId, `not-confirmed:${effectId}`, AsksService.lostLine(name), AsksService.LOST_FIXED);
  }

  /**
   * The answer waits because its ferret is stopped: the item says so at the FIRST refusal of that kind. The item's own messages are read first
   * (a restart tells again, and the requests table is swept after seven days): a waits line already standing after this answer writes nothing.
   */
  async answerWaits(effectId: string, name: string | undefined): Promise<void> {
    const after = await this.#afterAnswer(effectId);
    if (after === undefined) return;
    if (after.texts.some(text => text.includes(AsksService.WAITS_FIXED))) return;
    await this.#sayOnItem(after.askId, `waits:${effectId}`, AsksService.waitsLine(name));
  }

  /**
   * The answer was delivered. Only an answer that WAITED says so (a waits line stands after it): `<ferret> has your answer now.`, once, and never
   * after the "gone" line or a line of its own already standing. An ordinary answer (no waits line) writes NOTHING.
   */
  async answerArrived(effectId: string, name: string | undefined): Promise<void> {
    const after = await this.#afterAnswer(effectId);
    if (after === undefined) return;
    const waited = after.texts.map(text => text.includes(AsksService.WAITS_FIXED)).lastIndexOf(true);
    if (waited < 0) return;
    const later = after.texts.slice(waited + 1);
    if (later.some(text => text.includes(AsksService.GONE_FIXED) || text.includes(AsksService.ARRIVED_FIXED))) return;
    await this.#sayOnItem(after.askId, `arrived:${effectId}`, AsksService.arrivedLine(name));
  }

  // ─── the act machinery ────────────────────────────────────────────────────────────────────────────────────────

  /** Runs `act` once per `(actor, requestId)`: concurrent copies share one run, a different payload is a conflict. */
  async #once(by: string, requestId: string, digest: string, act: () => Promise<unknown>): Promise<unknown> {
    return await this.#receipts.once(by, requestId, digest, act);
  }

  /** What `(by, requestId)` already did: its stored result, `undefined` when nothing, or the conflict when the payload differs. */
  async #replayed(by: string, requestId: string, digest: string): Promise<unknown | undefined> {
    const seen = await this.#deps.store.seen(by, requestId);
    if (seen === undefined) return undefined;
    if (seen.digest !== digest) throw new AskConflictError(requestId);
    return JSON.parse(seen.result) as unknown;
  }

  async #act(
    by: string,
    requestId: string,
    verb: string,
    ref: string,
    payload: unknown,
    step: {
      /** `ask` (default): the verb of the ask API, which an agenda or a topic does not take; `agenda`: the agenda's own reply path. */
      readonly via?: 'agenda';
      readonly authorize: (row: AskDb) => void | Promise<void>;
      readonly decide: (row: AskDb) => Promise<Decision> | Decision;
    },
  ): Promise<unknown> {
    const digest = digestOf(verb, [ref, payload]);
    // An agenda's reply is keyed by the agenda AND the request id: one id on two agendas is two requests.
    const key = step.via === 'agenda' ? receiptKey(ref, requestId) : requestId;
    const run = async (): Promise<unknown> => {
      const { store } = this.#deps;
      const first = await this.#replayed(by, key, digest);
      if (first !== undefined) return first;
      const id = askNumber(ref);
      // One act at a time per ask: the second act reads the ask AFTER the first has committed, so a loser is refused before `apply`.
      return await this.#single(id, async () => {
        // A copy of this very request may have finished while this one waited its turn.
        const again = await this.#replayed(by, key, digest);
        if (again !== undefined) return again;
        for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
          const found = await store.ask(id);
          if (found === undefined) throw new AskNotFoundError(ref);
          // An agenda's answer that was out when the daemon stopped is settled with its raiser before anything else writes the agenda.
          const row = (await this.#settle(found)) ? ((await store.ask(id)) as AskDb) : found;
          refuseObject(row, verb, step.via);
          // A withdrawal, a dismissal or putting it off never takes an answer that is out with the raiser.
          if (row.kind === 'agenda' && step.via === undefined && WAITS_FOR_ANSWER.has(verb)) {
            const pending = await this.#pendingAnswer(row.id);
            if (pending !== undefined) throw pendingRefusal();
          }
          await step.authorize(row);
          const alone = await step.decide(row);
          // The last try goes without the second message: the owner's answer is never refused for it, and the pass tells it.
          const decision = attempt < ATTEMPTS - 1 ? await this.#toBoth(row, by, alone) : alone;
          const done = await store.commit({
            request: { caller: by, requestId: key, digest, result: JSON.stringify(decision.result ?? {}) },
            statements: decision.statements,
            ...(decision.changes === undefined ? {} : { changes: decision.changes }),
            ...(decision.outbox === undefined ? {} : { outbox: decision.outbox }),
          });
          if (!done.ok && done.error.kind === 'stale') continue;
          const answer: MutationAnswer = unwrap(done);
          if (!answer.replayed && decision.statements.length > 0) {
            this.#deps.publish.changed({ ask: idText(id) });
            if (decision.answered !== undefined) this.#deps.publish.answered({ ask: idText(id), ...decision.answered });
          }
          // The answer of a request is the one it first had: a replay reads it from the stamp, never from what the ask says now.
          return answer.replayed ? (JSON.parse(answer.result) as unknown) : (decision.result ?? {});
        }
        throw new AskRefusedError('the ask kept changing while you acted on it; read it again', 'busy');
      });
    };
    // An agenda's reply never shares a run with another copy of itself: the ask's queue and the stamp already make a repeat a replay.
    return step.via === 'agenda' ? await run() : await this.#once(by, requestId, digest, run);
  }

  /**
   * Runs `run` after every act already queued on ask `id` has settled (a refusal or a failure frees the next one). Asks.sqlite has
   * ONE writer daemon, so a queue per ask in this process is the whole of "one act at a time": `#decideAnswer` reads the row,
   * calls the raiser's `apply` and only then commits, and without the queue two different answers would both reach `apply`
   * while one of them loses the commit (a lead's refused approve landing after the owner's reject).
   */
  async #single<T>(id: number, run: () => Promise<T>): Promise<T> {
    const queued = this.#flights.get(id) ?? Promise.resolve();
    const turn = queued.then(run, run);
    const tail = turn.then(
      () => undefined,
      () => undefined,
    );
    this.#flights.set(id, tail);
    try {
      return await turn;
    } finally {
      if (this.#flights.get(id) === tail) this.#flights.delete(id);
    }
  }

  #act0(
    by: string,
    requestId: string,
    row: AskDb,
    answer: AnswerInput,
    at: string,
  ): NewAct & { readonly answerId: AnswerId } {
    return {
      answerId: requestAnswerId(by, requestId),
      askId: row.id,
      raiser: row.raiser,
      raiseKey: row.raise_key,
      by,
      answer,
      at,
    };
  }

  /**
   * What the owner says on an item reaches the ferrets whose own question stands with it too, in the SAME commit (`topics/standing-items.ts`). Asked
   * here and not on each road of an answer: whatever is delivered passes one of the two commits.
   */
  async #toBoth(row: AskDb, by: string, decision: Decision, at = this.#deps.clock.now()): Promise<Decision> {
    const effect = decision.outbox?.[0];
    if (row.kind !== 'agenda' || effect?.kind !== 'deliver') return decision;
    const held = (JSON.parse(effect.payload) as { readonly hold?: true }).hold === true;
    // Only what the owner puts away is held (`#deliver`); on an item that is over they only add a line; an answer that
    // leaves it open says no `answered`: they asked something back.
    const open = decision.answered === undefined ? 'back' : 'answered';
    const what = decision.withItsFerret === true ? 'swept' : held ? 'away' : row.state === 'open' ? open : 'more';
    const { store, nameOf, redaction } = this.#deps;
    const mask = async (text: string): Promise<string> =>
      await redaction.read(async scope => await (scope.textAsync?.(text) ?? scope.text(text)));
    try {
      const object = await store.one<ObjectDb>(planObject(row.id));
      const beside = await besideTheAnswer({ store, nameOf, mask }, row, object, by, effect, what, at);
      return beside === undefined
        ? decision
        : {
            ...decision,
            statements: [...decision.statements, ...beside.statements],
            outbox: [...(decision.outbox ?? []), ...beside.outbox],
          };
    } catch (error) {
      // The owner's answer never waits for the second ferret: the pass tells it.
      this.#deps.warn?.(`asks: who else hears of ${idText(row.id)} could not be read: ${String(error)}`);
      return decision;
    }
  }

  /**
   * An answer reaches its ferret ONCE: one outbox effect, its id the downstream send id. Only a ferret's own ask has a terminal to type into. A bare Got
   * it on a notice says only that the owner read it, so it is recorded and typed into nobody: it would start a turn that has nothing to do.
   */
  #deliver(
    row: AskDb,
    by: string,
    answerId: AnswerId,
    answer: AnswerInput,
    fields?: readonly AgendaFormField[],
    steps?: StepsNote,
    choiceLabel?: string,
    /** What the item asked, as it stands in the text the ferret is told (`reply-part.ts`). */
    item?: ReplyItem,
  ): NonNullable<Decision['outbox']>[number][] {
    const ferret = toldFerret(raisedOf(row), answer);
    if (ferret === undefined) return [];
    return [
      {
        effectId: answerSendId(answerId),
        kind: 'deliver',
        payload: JSON.stringify({
          ferret,
          // "No answer is needed" is nothing to do: it waits for a ferret that is stopped and never starts it.
          ...(answer.effect === 'dismiss' ? { hold: true } : {}),
          text: deliveryText(`^${idText(row.id)}`, row.title, answer, by, fields, steps, choiceLabel, item),
        }),
      },
    ];
  }

  async #decideAnswer(
    by: string,
    requestId: string,
    row: AskDb,
    answer: AnswerInput,
    options: {
      readonly ref: AskRef;
      readonly durable: boolean;
      /** An agenda's answer id: made from the round (agenda-answers.ts). */
      readonly answerId?: AnswerId;
      /** The whole etag an agenda's reply was read at. */
      readonly etag?: string;
    },
  ): Promise<Decision> {
    if (row.state !== 'open') throw new AskRefusedError('that ask is closed', 'closed');
    if (answer.version !== undefined && answer.version !== row.version)
      throw new AskRefusedError('the ask changed since you read it', 'ask_changed');
    // BOTH answer doors end here: a yes that gives a right is a paired device's alone (right-questions.ts).
    const question = { raiser: row.raiser, raiseKey: row.raise_key };
    requireDeviceForRight(by, question, answer);
    await this.#actsAllow(row, answer);
    requireVersionForRight(question, answer);
    // What is applied and recorded: this request's own attempt (a reply that arrives while another is out never gets here).
    const given: PendingAnswer = {
      answerId: options.answerId ?? requestAnswerId(by, requestId),
      attempt: randomUUID(),
      by,
      at: this.#deps.clock.now(),
      requestId,
      answer,
      etag: options.etag ?? `${options.ref}.v${row.version}`,
    };
    const at = given.at;
    const act = { ...this.#act0(by, requestId, row, answer, at), answerId: given.answerId };
    const message = answer.text ?? answer.choice;
    const talk = message === undefined ? [] : [insertMessage(row.id, by, message, at)];
    if (answer.effect === 'dismiss')
      // The owner's own clear: a feed entry with its effect, never an answer, and the raiser's `apply` never runs.
      return {
        statements: [
          moveAsk(row.id, row.version, {
            state: 'dismissed',
            closedAt: at,
            closeReason: 'dismissed',
            answer,
          }),
          ...insertAct(act),
          ...talk,
        ],
        changes: [mark(row.id)],
        outbox: this.#deliver(row, by, act.answerId, answer, undefined, undefined, undefined, await this.#itemOf(row)),
      };
    // A late allow to an expired Request (the topics service decides that): recorded for its raiser, who raises it again. The raiser's `apply` never runs.
    if (answer.effect === 'ask-again') {
      if (!options.durable) throw new AskRefusedError('ask-again answers an expired Request only', 'invalid');
      return this.#answered(
        row,
        by,
        answer,
        act,
        talk,
        options.durable,
        await this.#formFields(row, answer),
        await this.#stepsNote(row, answer),
        await this.#choiceLabel(row, answer),
        await this.#itemOf(row),
      );
    }
    if (answer.effect === 'needs-info')
      return {
        statements: [moveAsk(row.id, row.version, { waiting: 'ferret' }), ...insertAct(act), ...talk],
        changes: [mark(row.id)],
        outbox: this.#deliver(row, by, act.answerId, answer, undefined, undefined, undefined, await this.#itemOf(row)),
      };
    // A reply to a ONE-OFF agenda (raise key `oneoff:…`) is the owner's own acknowledgement of a notice about something that lives with its
    // producer: it is recorded here and the raiser's `apply` never runs (a source that refuses every answer, as Vault does for its inputs,
    // would otherwise make the one action the agenda names always fail). The request stays with its producer, which closes the agenda by key.
    if (options.durable && oneOffProducerKey(row.raise_key ?? undefined) !== undefined)
      return this.#answered(
        row,
        by,
        answer,
        act,
        talk,
        options.durable,
        await this.#formFields(row, answer),
        await this.#stepsNote(row, answer),
        await this.#choiceLabel(row, answer),
        await this.#itemOf(row),
      );
    const applying: ApplyingAnswer = {
      answerId: act.answerId,
      ask: idText(row.id),
      by,
      answer,
      at: at as Instant,
      ...(row.raise_key === null ? {} : { raiseKey: row.raise_key }),
    };
    // The raiser's world moves first (#1552); a refusal leaves the ask open with the sentence. `apply` may run twice for one
    // request (a crash between it and the commit): the answer id is the same both times, which is what makes it safe to repeat.
    const stuck = this.#late.get(row.id);
    if (stuck !== undefined && stuck.answerId !== act.answerId)
      throw new AskRefusedError(
        `${row.raiser} is still working on an earlier answer to this ask: your answer is not lost, try again in a moment`,
        'source_busy',
      );
    const source = this.#sources.get(row.raiser);
    // An AGENDA's round says it is answering BEFORE the raiser hears of the answer, durably and under this queue: no rewrite of the
    // agenda lands while it is, and a reply that outlives its deadline is recorded on this round whenever it lands.
    const holding = options.durable && source?.apply !== undefined;
    if (holding) await this.#markAnswering(row, given);
    const settled = holding
      ? (running: Promise<AppliedAnswer>): void => this.#lands(row.id, options.ref, given, running)
      : undefined;
    let applied: AppliedAnswer | undefined;
    try {
      applied = await this.#withDeadline(row.raiser, row.id, act.answerId, source?.apply?.(applying), settled);
    } catch (error) {
      // A timeout leaves the round answering (the raiser may still land it); a failure of the raiser's is a refusal: the round is open again.
      if (holding && !(error instanceof AskRefusedError && error.code === 'source_timeout'))
        await this.#unmark(row.id, given.attempt);
      throw error;
    }
    this.#warned.delete(act.answerId);
    if (!tookAnswer(applied)) {
      if (holding) await this.#unmark(row.id, given.attempt);
      throw new AskRefusedError(applied.refused, 'source_refused');
    }
    const decision = this.#answered(
      row,
      by,
      answer,
      act,
      talk,
      options.durable,
      await this.#formFields(row, answer),
      await this.#stepsNote(row, answer),
      await this.#choiceLabel(row, answer),
      await this.#itemOf(row),
    );
    // Kept with the request, so the same press again hears the same.
    return typeof applied === 'object' ? { ...decision, result: { did: applied.did } satisfies Did } : decision;
  }

  /**
   * The steps of an item's to-do and which of them he had ticked when he answered: the ferret is told 'done: …' and 'still open: …' from what the
   * daemon holds, so an empty send with two of three ticked is never read as finished. Only an item with steps has one.
   */
  async #stepsNote(row: AskDb, answer: AnswerInput): Promise<StepsNote | undefined> {
    if (row.kind !== 'agenda') return undefined;
    const object = await this.#deps.store.one<ObjectDb>(planObject(row.id));
    if (object === undefined) return undefined;
    const page = (
      JSON.parse(object.body_json) as {
        page?: { steps?: readonly { id: string; text: string }[]; ticks?: { done?: Record<string, unknown> } };
      }
    ).page;
    if (page?.steps === undefined || page.steps.length === 0) return undefined;
    // his ticks, the steps the answer itself picked, and the only step of a one-step list answered with its Got it
    const done = doneStepsOf(page.steps as never, page.ticks as never, answer);
    return {
      done: page.steps.filter(step => done.has(step.id)).map(step => step.text),
      open: page.steps.filter(step => !done.has(step.id)).map(step => step.text),
    };
  }

  /** The decision that records an answer the raiser applied: the ask answered, the act in the feed, and (an agenda) the round no longer answering. */
  #answered(
    row: AskDb,
    by: string,
    answer: AnswerInput,
    act: NewAct & { readonly answerId: AnswerId },
    talk: readonly Statement[],
    durable: boolean,
    fields?: readonly AgendaFormField[],
    steps?: StepsNote,
    choiceLabel?: string,
    item?: ReplyItem,
  ): Decision {
    return {
      statements: [
        moveAsk(row.id, row.version, {
          state: 'answered',
          waiting: 'ferret',
          answer,
          answeredBy: by,
          closedAt: act.at,
        }),
        ...insertAct(act),
        ...talk,
        ...(durable ? [clearAnswering(row.id)] : []),
      ],
      changes: [mark(row.id)],
      outbox: this.#deliver(row, by, act.answerId, answer, fields, steps, choiceLabel, item),
      answered: { answerId: act.answerId, raiser: row.raiser },
    };
  }

  /** Writes the round's "answering" mark (see {@link markAnswering}); a round that is no longer the one that was read refuses the answer. */
  async #markAnswering(row: AskDb, given: PendingAnswer): Promise<void> {
    const done = await this.#deps.store.commit({
      request: {
        caller: SELF_CALLER,
        requestId: `answering:${given.answerId}:${randomUUID()}`,
        digest: requestDigest('answering'),
        result: '{}',
      },
      statements: [markAnswering(row.id, row.version, JSON.stringify(given))],
    });
    if (!done.ok && done.error.kind === 'stale')
      throw new AskRefusedError('the ask changed since you read it', 'ask_changed');
    unwrap(done);
  }

  /** The round is not answering this ATTEMPT any more (the raiser refused it or failed): it is open again. */
  async #unmark(id: number, attempt: string): Promise<void> {
    unwrap(
      await this.#deps.store.commit({
        request: {
          caller: SELF_CALLER,
          requestId: `unmark:${attempt}`,
          digest: requestDigest('unmark'),
          result: '{}',
        },
        statements: [clearAnswering(id, attempt)],
      }),
    );
  }

  /**
   * The LABEL of the option an agenda's current round offered and the owner picked, for the words a ferret is told (`500 dollars (option-1)`): the
   * stored answer keeps the id, which is what every yes is compared with. None for any other reply, or an id the round does not offer.
   */
  /**
   * The item as the device made its text of the press: ONE function in the contract (`itemOfRound` over an agenda and its page, `itemOfAsk` over any
   * other ask), from what the daemon holds, so the machine's text and the device's are the same words.
   */
  async #itemOf(row: AskDb): Promise<ReplyItem | undefined> {
    if (row.kind === 'agenda') {
      const object = await this.#deps.store.one<ObjectDb>(planObject(row.id));
      if (object === undefined || object === null) return undefined;
      const document = JSON.parse(object.body_json) as { whereWeAre?: string; rounds?: never; page?: never };
      if (document.rounds === undefined) return undefined;
      return itemOfRound(
        idText(row.id),
        row.title,
        {
          premise: row.why,
          whereWeAre: document.whereWeAre ?? '',
          context: row.context ?? undefined,
          rounds: document.rounds,
        },
        document.page,
      );
    }
    const readList = <T>(json: string | null): readonly T[] | undefined =>
      json === null ? undefined : (JSON.parse(json) as readonly T[]);
    return itemOfAsk({
      id: idText(row.id),
      title: row.title,
      kind: row.kind,
      why: row.why,
      options: readList<{ label: string }>(row.options_json),
      fields: readList<{ id?: string; label: string; options?: readonly { label: string }[] }>(row.fields_json),
    });
  }

  async #choiceLabel(row: AskDb, answer: AnswerInput): Promise<string | undefined> {
    if (row.kind !== 'agenda' || answer.effect !== 'choose' || answer.choice === undefined) return undefined;
    const object = await this.#deps.store.one<ObjectDb>(planObject(row.id));
    if (object === undefined || object === null) return undefined;
    const rounds = (
      JSON.parse(object.body_json) as {
        rounds?: { action?: { type?: string; options?: readonly { id: string; label: string }[] } }[];
      }
    ).rounds;
    const action = rounds?.at(-1)?.action;
    return action?.type === 'choice' ? action.options?.find(option => option.id === answer.choice)?.label : undefined;
  }

  /** The fields of the form an agenda's current round asked, for the words a ferret is told: a form filled in, or answered in words alone. */
  async #formFields(row: AskDb, answer: AnswerInput): Promise<readonly AgendaFormField[] | undefined> {
    if (row.kind !== 'agenda' || (answer.values === undefined && answer.effect !== 'clarify')) return undefined;
    const object = await this.#deps.store.one<ObjectDb>(planObject(row.id));
    if (object === undefined || object === null) return undefined;
    const rounds = (JSON.parse(object.body_json) as { rounds?: { action?: { type?: string; fields?: unknown } }[] })
      .rounds;
    const action = rounds?.at(-1)?.action;
    return action?.type === 'form' ? (action.fields as readonly AgendaFormField[]) : undefined;
  }

  /** Whether the ask is a Request only the owner answers or closes: one in the Requests, or one whose default already ran. */
  async #ownerHolds(row: AskDb): Promise<boolean> {
    if (row.kind !== 'agenda') return false;
    const object = await this.#deps.store.one<ObjectDb>(planObject(row.id));
    return (
      object?.request_json != null && ownerOnly(JSON.parse(object.request_json) as StoredRequest, object.expired_at)
    );
  }

  /**
   * The expiry sweep's way of freeing a round whose answer has been out longer than the apply deadline plus a margin: it asks the raiser
   * to apply it AGAIN (by the same answer id, which the raiser applies at most once, exactly as a restart does), OUTSIDE the ask's queue
   * and within a SHORT deadline, so a raiser that never answers costs the sweep seconds and holds no ask (nor any later Request's expiry)
   * back. The outcome is recorded inside the queue: applied -> answered, refused -> open again. `true` when the round is no longer
   * answering; `false` when it is still (young, no raiser to ask, or the raiser has still not answered: the next sweep asks again).
   */
  async settleOverdue(ref: AskRef): Promise<boolean> {
    const row = await this.#deps.store.ask(askNumber(ref));
    if (row === undefined) return false;
    const pending = await this.#pendingAnswer(row.id);
    if (pending === undefined) return true;
    const waited = Date.parse(this.#deps.clock.now()) - Date.parse(pending.at);
    if (waited <= (this.#deps.applyDeadlineMs ?? APPLY_DEADLINE_MS) + SETTLE_MARGIN_MS) return false;
    const source = this.#sources.get(row.raiser);
    if (source?.apply === undefined) return false;
    const outcome = await this.#reapply(source.apply, {
      answerId: pending.answerId,
      ask: ref,
      by: pending.by,
      answer: pending.answer,
      at: pending.at as Instant,
      ...(row.raise_key === null ? {} : { raiseKey: row.raise_key }),
    });
    if (outcome === 'silent') return false;
    await this.#single(row.id, async () => {
      const fresh = await this.#deps.store.ask(row.id);
      if (fresh !== undefined) await this.#resolve(fresh, ref, pending, outcome);
    });
    return (await this.#pendingAnswer(row.id)) === undefined;
  }

  /** One `apply` of a left-over answer within the short sweep deadline: what the raiser said, or `silent` when it did not say in time. */
  async #reapply(
    apply: NonNullable<AskSourceV2['apply']>,
    applying: ApplyingAnswer,
  ): Promise<'applied' | 'refused' | 'silent'> {
    let cancel: (() => void) | undefined;
    const timedOut = new Promise<'silent'>(resolve => {
      cancel = this.#deps.clock.after(
        Math.min(this.#deps.applyDeadlineMs ?? APPLY_DEADLINE_MS, SETTLE_DEADLINE_MS),
        () => resolve('silent'),
      );
    });
    const asked = Promise.resolve()
      .then(() => apply(applying))
      .then(
        value => (tookAnswer(value) ? ('applied' as const) : ('refused' as const)),
        () => 'refused' as const,
      );
    try {
      return await Promise.race([asked, timedOut]);
    } finally {
      cancel?.();
    }
  }

  /** The answer a round of this agenda is applying, if any. */
  async #pendingAnswer(id: number): Promise<PendingAnswer | undefined> {
    return pendingOf(((await this.#deps.store.one<ObjectDb>(planObject(id))) as ObjectDb).answering);
  }

  /**
   * What a round says to a reply (or a `later`, `answer` undefined) read at `etag`, in this order. The WHOLE etag first: it must name THIS
   * agenda (another agenda's etag is another agenda's reply, whatever the round holds). Then ONE ATTEMPT AT A TIME: while the round is
   * answering EVERY reply is refused, whatever its request id or words. Then OPEN, so its answer is the round's (an id made from the agenda
   * and the round); or the same words on a round already answered AT THAT VERSION, so there is nothing to do; any other reply is refused,
   * naming the answer the round holds. Never a second answer.
   */
  async #roundGate(row: AskDb, etag: string, answer: AnswerInput | undefined): Promise<RoundGate> {
    const ref = idText(row.id);
    if (etagTarget(etag) !== ref)
      throw new AskRefusedError('the agenda changed since you read it: read it again, then reply', 'ask_changed');
    const object = (await this.#deps.store.one<ObjectDb>(planObject(row.id))) as ObjectDb;
    const answerId = agendaAnswerId(ref, roundsIn(object.body_json) - 1);
    if (pendingOf(object.answering) !== undefined) throw pendingRefusal();
    if (row.state !== 'answered') return { kind: 'fresh', answerId };
    const recorded = JSON.parse(row.answer_json as string) as AnswerInput;
    // The recorded round was read at `recorded.version`: a same-reply retry that names another version is not that round's reply.
    if (answer !== undefined && sameReply(recorded, answer) && etag === `${ref}.v${recorded.version}`)
      return { kind: 'recorded' };
    throw recordedRefusal(answerId, recorded, row.answered_by);
  }

  /**
   * An answer that was out when this daemon stopped (or whose settling was lost) is settled with its raiser, by its own answer id,
   * BEFORE any other act on the agenda: the raiser applies it at most once, so asking again is safe, and the round is then answered
   * or open again, never half way. `true` when the round changed. A raiser still holding it in this process settles it itself.
   */
  async #settle(row: AskDb): Promise<boolean> {
    if (row.kind !== 'agenda') return false;
    const pending = await this.#pendingAnswer(row.id);
    // An attempt this process is still landing is not left over from a restart: it is not applied again, it is not settled by this act.
    if (pending === undefined || this.#owned.get(row.id) === pending.attempt) return false;
    const ref = idText(row.id);
    const source = this.#sources.get(row.raiser);
    if (source?.apply === undefined) throw pendingRefusal();
    const applying: ApplyingAnswer = {
      answerId: pending.answerId,
      ask: ref,
      by: pending.by,
      answer: pending.answer,
      at: pending.at as Instant,
      ...(row.raise_key === null ? {} : { raiseKey: row.raise_key }),
    };
    let outcome: 'applied' | 'refused';
    try {
      const applied = await this.#withDeadline(row.raiser, row.id, pending.answerId, source.apply(applying), running =>
        this.#lands(row.id, ref, pending, running),
      );
      outcome = tookAnswer(applied) ? 'applied' : 'refused';
    } catch (error) {
      if (error instanceof AskRefusedError && error.code === 'source_timeout') throw error;
      outcome = 'refused';
    }
    await this.#resolve(row, ref, pending, outcome);
    return true;
  }

  /** The raiser's answer to an `apply` that outlived its deadline comes: the round is settled under the ask's queue (a failure is told, never thrown). */
  #lands(id: number, ref: AskRef, pending: PendingAnswer, running: Promise<AppliedAnswer>): void {
    this.#owned.set(id, pending.attempt);
    void this.#landed(id, ref, pending, running).catch((error: unknown) =>
      this.#deps.warn?.(`asks: the late answer to ${ref} could not be recorded: ${String(error)}`),
    );
  }

  async #landed(id: number, ref: AskRef, pending: PendingAnswer, running: Promise<AppliedAnswer>): Promise<void> {
    const outcome = await running.then(
      value => (tookAnswer(value) ? ('applied' as const) : ('refused' as const)),
      () => 'refused' as const,
    );
    try {
      await this.#single(id, async () => {
        const row = await this.#deps.store.ask(id);
        if (row !== undefined) await this.#resolve(row, ref, pending, outcome);
      });
    } finally {
      if (this.#owned.get(id) === pending.attempt) this.#owned.delete(id);
    }
  }

  /**
   * The raiser applied the round's answer: it is recorded on the round, under the request it first arrived under (so that request's
   * retry is the one answer); the raiser refused or failed: the round is open again. A round already settled meanwhile (a retry of
   * the same reply landed it) is left as it is.
   */
  async #resolve(row: AskDb, ref: AskRef, pending: PendingAnswer, outcome: 'applied' | 'refused'): Promise<void> {
    // Only the attempt that was written settles the round: not another with the round's answer id, not one that settled already.
    if ((await this.#pendingAnswer(row.id))?.attempt !== pending.attempt) return;
    if (outcome === 'refused') return await this.#unmark(row.id, pending.attempt);
    const act = {
      ...this.#act0(pending.by, pending.requestId, row, pending.answer, pending.at),
      answerId: pending.answerId,
    };
    const message = pending.answer.text ?? pending.answer.choice;
    const talk = message === undefined ? [] : [insertMessage(row.id, pending.by, message, pending.at)];
    const decision = sayingWhom(
      this.#answered(
        row,
        pending.by,
        pending.answer,
        act,
        talk,
        true,
        await this.#formFields(row, pending.answer),
        await this.#stepsNote(row, pending.answer),
        await this.#choiceLabel(row, pending.answer),
        await this.#itemOf(row),
      ),
    );
    const settle = async (whole: Decision) =>
      await this.#deps.store.commit({
        request: {
          caller: pending.by,
          requestId: receiptKey(ref, pending.requestId),
          digest: digestOf('answer', [ref, replyPayload(pending.answer, pending.etag)]),
          result: JSON.stringify(decision.result),
        },
        statements: whole.statements,
        changes: whole.changes as ChangeMark[],
        outbox: whole.outbox as NonNullable<Decision['outbox']>,
      });
    const both = await settle(await this.#toBoth(row, pending.by, decision, pending.at));
    // A question that stood with it was taken back in this moment: the answer lands alone, and who still stands there hears it by the pass.
    const done = unwrap(!both.ok && both.error.kind === 'stale' ? await settle(decision) : both);
    if (!done.replayed) {
      this.#deps.publish.changed({ ask: ref });
      this.#deps.publish.answered({ ask: ref, ...(decision.answered as NonNullable<Decision['answered']>) });
    }
  }

  /**
   * M6: a raiser's `apply` that does not answer in time is given up on: the ask stays open (nothing was written), the next act on
   * it is not blocked, and the OWNER'S answer is not lost: asking again (same or new request id) applies it once the raiser is back.
   * One warning per answer id, however often the owner retries into the same stuck raiser. `late` is told of the raiser's outcome
   * when it comes (an agenda records it).
   */
  async #withDeadline<T>(
    raiser: string,
    askId: number,
    answerId: string,
    running: Promise<T> | undefined,
    late?: (running: Promise<T>) => void,
  ): Promise<T | undefined> {
    if (running === undefined) return undefined;
    const deadline = this.#deps.applyDeadlineMs ?? APPLY_DEADLINE_MS;
    let cancel: (() => void) | undefined;
    const timedOut = new Promise<'late'>(resolve => {
      cancel = this.#deps.clock.after(deadline, () => resolve('late'));
    });
    try {
      const outcome = await Promise.race([running, timedOut]);
      if (outcome !== 'late') return outcome as T;
    } finally {
      cancel?.();
    }
    // The raiser may still finish (or fail) later: nothing here waits for it, and a failure there must not be unhandled. Until it
    // settles it is the ask's one late `apply` (M3); when it settles the ask is free again.
    const entry = { answerId, running };
    this.#late.set(askId, entry);
    const settled = (): void => {
      if (this.#late.get(askId) === entry) this.#late.delete(askId);
      this.#warned.delete(answerId);
    };
    running.then(settled, settled);
    late?.(running);
    if (!this.#warned.has(answerId)) {
      this.#warned.add(answerId);
      this.#deps.warn?.(`asks: ${raiser} did not answer within ${deadline} ms: the answer is still owed`);
    }
    throw new AskRefusedError(
      `${raiser} did not answer in time: your answer is not lost, try again in a moment`,
      'source_timeout',
    );
  }

  /** An item is not put away with a Got it while an act waits on it. */
  async #actsAllow(row: AskDb, answer: AnswerInput): Promise<void> {
    if (row.kind !== 'agenda' || row.raised_by !== 'agent' || answer.effect !== 'done' || answer.text !== undefined)
      return;
    if (((await this.#deps.store.one<{ n: number }>(planOpenActs(row.id)))?.n ?? 0) > 0)
      throw new AskRefusedError(PRESS_FIRST, 'acts_wait');
  }

  /** The yeses that wait on an item now: read before its ferret closes it, so that it can be told which of them nobody sees afterwards ({@link onNoItem}). */
  async waitsOn(ref: AskRef): Promise<readonly HungAct[]> {
    const row = await this.row(ref);
    if (row === undefined || row.kind !== 'agenda') return [];
    const held = await this.#deps.store.rows<HeldDb>(planHeld(row.id, HUNG_ACTS_READ));
    return (actsRead(held, []).hung ?? []).filter(act => act.state !== 'ended');
  }

  /** Those of them that still wait and stand on no item. */
  async onNoItem(acts: readonly HungAct[]): Promise<readonly HungAct[]> {
    const left: HungAct[] = [];
    for (const act of acts) {
      const row = await this.row(act.id);
      if (row?.state === 'open' && (await this.#deps.store.one(planItemOf(row.id))) === undefined) left.push(act);
    }
    return left;
  }

  /** Every so often: a question whose item is gone, or was answered a day ago with no word of its ferret since, stands alone again; one an open item would have goes onto it. */
  async sweepActs(): Promise<number> {
    const { store, clock, publish } = this.#deps;
    const before = new Date(Date.parse(clock.now()) - ACT_WAITS_MS).toISOString();
    const strays = await store.rows<{ id: number; overdue: number }>(planStray(before));
    const late = [
      ...(await store.rows<{ id: number }>(planSpentOffers)),
      ...(await store.rows<{ id: number }>(planHomeless)),
    ];
    for (const { id, overdue } of [...strays, ...late.map(row => ({ id: row.id, overdue: 0 }))]) {
      const freed = (await store.rows<{ id: number }>(planHeldOpen(id))).map(row => row.id);
      const key = `acts:${randomUUID()}`;
      unwrap(
        await store.commit({
          request: { caller: 'asks', requestId: key, digest: digestOf('acts', id), result: '{}' },
          statements: overdue === 1 ? settleHung(id, freed, true) : [],
          changes: [mark(id)],
        }),
      );
      for (const each of [id, ...freed]) publish.changed({ ask: idText(each) });
    }
    return strays.length;
  }

  /** `AsksApiV2.leadsNow`: the question of `caller` under `raiseKey` belongs to the work of other ferrets now. */
  async leadsNow(
    caller: string,
    raiseKey: string,
    leads: { readonly ferret: string; readonly alsoOn?: readonly string[] },
  ): Promise<boolean> {
    const { store, publish } = this.#deps;
    const row = await store.keyed(caller, raiseKey);
    const thing = hungThingOf({ raiser: caller, raiseKey });
    if (row === undefined || row.state !== 'open' || thing === undefined) return false;
    const offer = { ferret: leads.ferret, also: leads.alsoOn ?? [], kind: thing.kind, thing: thing.thing };
    const wanted = new Set([offer.ferret, ...offer.also].map(ferret => `${ferret}/${offer.kind}/${offer.thing}`));
    const now = (await store.rows<{ key: string }>(planOffersOf(row.id))).map(each => each.key);
    // Judged by the offers alone: whom the item is about goes along with its task by a clock of its own (`topics/whose-item.ts`), and the two never undo each other.
    if (now.length === wanted.size && now.every(key => wanted.has(key))) return false;
    const done = await store.commit({
      request: {
        caller: 'asks',
        requestId: `leads:${randomUUID()}`,
        digest: digestOf('leads', row.id),
        result: '{}',
      },
      statements: offerAnew(offer, row.id),
      changes: [mark(row.id)],
    });
    // Answered in this very moment: what is over stays where it was.
    if (!done.ok) return false;
    publish.changed({ ask: idText(row.id) });
    return true;
  }

  /** `AsksApiV2.askedAgain`: the ferret asks the question of `caller` anew, so what the owner wrote on it is no reply that it still works on. */
  async askedAgain(caller: string, ref: AskRef): Promise<boolean> {
    const { store, publish } = this.#deps;
    const row = await store.ask(askNumber(ref));
    if (row === undefined || row.raiser !== caller || row.state !== 'open' || row.waiting !== 'ferret') return false;
    const done = await store.commit({
      request: {
        caller: 'asks',
        requestId: `asked-again:${randomUUID()}`,
        digest: digestOf('asked-again', row.id),
        result: '{}',
      },
      statements: [askedAnew(row.id)],
      changes: [mark(row.id)],
    });
    // Answered in this very moment, or resting with no word of theirs: it stays as it is.
    if (!done.ok) return false;
    publish.changed({ ask: idText(row.id) });
    return true;
  }

  /**
   * A ferret stopped, was archived or runs again (`stoppedAt` reads since when it is stopped): what the owner answered before a stop is over while it stands, and is
   * with its ferret again once that runs. Written only for a ferret that holds such an item, so a stop of any other writes nothing.
   */
  async ferretStands(ferret: string, stoppedAt: () => Promise<string | undefined>): Promise<void> {
    // One look at a time: a stop and a start told close together are each read and written before the next is read.
    const turn = this.#standing.then(async () => await this.#stand(ferret, await stoppedAt()));
    this.#standing = turn.catch(() => undefined);
    await turn;
  }

  async #stand(ferret: string, stoppedAt: string | undefined): Promise<void> {
    const { store, publish } = this.#deps;
    const known = (await store.one<{ at: string }>(planStopped(ferret)))?.at;
    if (known === stoppedAt) return;
    const items = await store.rows<{ id: number }>(planWithFerret(ferret));
    if (items.length === 0 && known === undefined) return;
    unwrap(
      await store.commit({
        request: {
          caller: 'asks',
          requestId: `stands:${randomUUID()}`,
          digest: digestOf('stands', ferret),
          result: '{}',
        },
        statements: writeStopped(ferret, stoppedAt),
        changes: items.map(item => mark(item.id)),
      }),
    );
    // A list reads all that changed at the first word; an item that is open on a screen is most likely one of the newest.
    for (const item of items.slice(0, ITEMS_TOLD)) publish.changed({ ask: idText(item.id) });
  }

  /** Every ferret that an answered item counts as with, and every one written down as stopped: whom a start looks at once. */
  async ferretsReplied(): Promise<readonly string[]> {
    const read = async (plan: typeof planAllStopped) => await this.#deps.store.rows<{ ferret: string }>(plan);
    return [...new Set([...(await read(planFerretsReplied)), ...(await read(planAllStopped))].map(row => row.ferret))];
  }

  #decideSnooze(row: AskDb, until: string | null): Decision {
    if (row.state !== 'open') return { statements: [] };
    return {
      statements: [
        moveAsk(
          row.id,
          row.version,
          until === null
            ? { snoozedUntil: null, ...(row.snoozed_until === null ? { waiting: 'owner' } : {}) }
            : { snoozedUntil: until },
        ),
      ],
      changes: [mark(row.id)],
    };
  }

  // ─── reads ────────────────────────────────────────────────────────────────────────────────────────────────────

  async answers(caller: string, scope: AnswersScope, after?: string): Promise<Page<AskAnswerV2>> {
    const parsed = AnswersScopeSchema.parse(scope);
    const position = after === undefined ? undefined : parseAnswerCursor(after);
    if (after !== undefined && position === undefined) throw new AskQueryError('that cursor is not from answers');
    const feedScope: FeedScope = {
      ...(parsed.ask === undefined ? {} : { ask: askNumber(parsed.ask) }),
      ...(parsed.raiseKey === undefined ? {} : { raiseKey: parsed.raiseKey }),
      ...(parsed.about === undefined
        ? {}
        : { about: { kind: parsed.about.kind, ref: parsed.about.kind === 'machine' ? null : parsed.about.ref } }),
    };
    const limit = FIND_DEFAULT_LIMIT;
    const { store, clock } = this.#deps;
    const [rows, version] = await Promise.all([
      store.rows<{
        answer_id: string;
        seq: number;
        ask_id: number;
        by: string;
        answer_json: string;
        at: string;
        raise_key: string | null;
      }>(planFeed(caller, position?.sequence ?? 0, feedScope, limit + 1)),
      store.version(),
    ]);
    const page = rows.slice(0, limit).map(
      (row): AskAnswerV2 => ({
        answerId: row.answer_id as AnswerId,
        ask: idText(row.ask_id),
        by: row.by,
        sequence: row.seq,
        answer: JSON.parse(row.answer_json) as AnswerInput,
        at: row.at as AskAnswerV2['at'],
        ...(row.raise_key === null ? {} : { raiseKey: row.raise_key }),
      }),
    );
    const last = page.at(-1);
    return {
      v: 1,
      entity: 'ask.answers',
      rows: page,
      next: last !== undefined && rows.length > limit ? answerCursor(last) : null,
      version,
      indexedAt: clock.now(),
    };
  }

  /** Ask Find (A2): the reader's page, masked by the vault and bounded by bytes (`daemon/find`). */
  find(caller: string, input: AskFindQuery): Promise<Page<AskRow>> {
    return this.#reader.find(caller, input);
  }

  /** Every open agenda an agent raised, as (item, task) pairs, one page after the pair last read (`FindReader.openTaskLinks`). */
  openTaskLinks(after: { readonly id: number; readonly task: string } | undefined, limit: number) {
    return this.#reader.openTaskLinks(after, limit);
  }

  /** The items of a ferret that are asked with another ferret's open one (`FindReader.standingItems`). */
  standingItems(ferret: string) {
    return this.#reader.standingItems(ferret);
  }

  /** What waits on the owner about these tasks (`FindReader.waitingAbout`). */
  waitingAbout(caller: string, tasks: readonly string[], limit: number): Promise<Page<AskRow>> {
    return this.#reader.waitingAbout(caller, tasks, limit);
  }

  async show(ref: AskRef): Promise<AskFull | undefined> {
    const parsed = AskIdSchema.safeParse(ref);
    if (!parsed.success) return undefined;
    const row = await this.#deps.store.ask(idNumber(parsed.data));
    if (row === undefined) return undefined;
    const item = await this.#deps.store.one<ItemFacts>(planItemFacts(row.id));
    const head = toFull({ ...row, ...item }, this.#deps.clock.now());
    // The words its closer wrote with the reason: a page says them beside "Closed". Warden's own asks keep theirs to themselves.
    const note =
      row.close_reason === null || row.raiser === WARDEN_RAISER
        ? undefined
        : (await this.closeNotes([row.id])).get(row.id);
    const full = note === undefined ? head : { ...head, closeNote: clipText(note, 2_048) };
    if (row.state === 'open' && row.kind !== 'topic' && row.waiting === 'owner') {
      const wrote = await this.#deps.store.one<{ text: string; at: string }>(planWrote(row.id));
      if (wrote === undefined) return full;
      // It is theirs again: because their words never arrived, which its line says, or because its ferret asks a question of the program's anew.
      const line = await this.#ownLine(row.id, wrote.at, [AsksService.GONE_FIXED, AsksService.LOST_FIXED]);
      return {
        ...full,
        ...(row.raised_by === 'daemon' && row.kind !== 'agenda' ? { wrote: clipText(wrote.text, 2_048) } : {}),
        ...(line === undefined ? {} : { delivery: line }),
      };
    }
    // Archived by its age, the answer may still wait: the item goes on saying what it said.
    if (row.state !== 'answered' && row.state !== 'archived') return full;
    const delivery = await this.#deliveryLine(row.id);
    return delivery === undefined ? full : { ...full, delivery };
  }

  /**
   * The item's own newest delivery line after its LATEST answer (the four lines the drainer's hooks write), or `undefined`. A person's or a ferret's
   * message with the same words is theirs and never counts (only who = asks); a line is recognised by its fixed part, so a renamed ferret still reads.
   */
  async #deliveryLine(askId: number): Promise<string | undefined> {
    const { store } = this.#deps;
    const act = await store.one<{ at: string }>({
      sql: "SELECT at FROM ask_acts WHERE ask_id = ? AND effect NOT IN ('dismiss', 'needs-info') ORDER BY seq DESC LIMIT 1",
      params: [askId],
    });
    if (act === undefined) return undefined;
    return await this.#ownLine(askId, act.at, [
      AsksService.WAITS_FIXED,
      AsksService.GONE_FIXED,
      AsksService.ARRIVED_FIXED,
      AsksService.LOST_FIXED,
    ]);
  }

  /** The newest line of the item's own since `at` that holds one of these fixed parts. */
  async #ownLine(askId: number, at: string, fixed: readonly string[]): Promise<string | undefined> {
    const rows = await this.#deps.store.rows<{ text: string }>({
      sql: "SELECT text FROM ask_messages WHERE ask_id = ? AND who = 'asks' AND at >= ? ORDER BY seq DESC LIMIT 20",
      params: [askId, at],
    });
    return rows.find(row => fixed.some(part => row.text.includes(part)))?.text;
  }

  /**
   * Which of these asks are open notices their ferret finished (they wait for the owner's Got it). Read by Tidy through this port only:
   * no list row, no `show` and no wire shape carries the fact, so an older app parses every page and every ask as before.
   */
  async finishedAmong(refs: readonly AskRef[]): Promise<readonly AskRef[]> {
    const found: AskRef[] = [];
    for (const ref of refs.slice(0, 200)) {
      const parsed = AskIdSchema.safeParse(ref);
      if (!parsed.success) continue;
      const row = await this.#deps.store.ask(idNumber(parsed.data));
      if (row === undefined || row.kind !== 'notice' || row.state !== 'open') continue;
      const last = await this.#deps.store.rows<{ content_json: string }>(planLastVersion(row.id));
      if (finishedOf(last[0]?.content_json) !== undefined) found.push(ref);
    }
    return found;
  }

  /**
   * The whole row of an ask, for the per-ferret agenda routes' projection (the words, the fields and the raise key a summary
   * never carries). Not part of AsksApiV2: only the daemon's own routes hold the service itself.
   */
  async row(ref: string): Promise<AskDb | undefined> {
    const parsed = AskIdSchema.safeParse(ref);
    return parsed.success ? await this.#deps.store.ask(idNumber(parsed.data)) : undefined;
  }

  /** One ferret's board, whole rows: what is open (at most {@link MAX_OPEN_PER_FERRET} per ferret exist), and the newest closed ones, answered then dismissed. */
  async board(ferret: string, closedLimit: number): Promise<{ open: readonly AskDb[]; closed: readonly AskDb[] }> {
    const { store } = this.#deps;
    const [open, answered, dismissed] = await Promise.all([
      store.rows<AskDb>(planBoard(ferret, 'open', FIND_MAX_LIMIT)),
      store.rows<AskDb>(planBoard(ferret, 'answered', closedLimit)),
      store.rows<AskDb>(planBoard(ferret, 'dismissed', closedLimit)),
    ]);
    const closed = [...answered, ...dismissed]
      .sort((a, b) =>
        (a.closed_at ?? a.raised_at) < (b.closed_at ?? b.raised_at)
          ? 1
          : (a.closed_at ?? a.raised_at) > (b.closed_at ?? b.raised_at)
            ? -1
            : b.id - a.id,
      )
      .slice(0, closedLimit);
    // The board reads in the order things were raised (v4's order); what was closed is newest first.
    return { open: [...open].reverse(), closed };
  }

  /**
   * Who dismissed each of these asks (the `by` of its `dismiss` act): what a board needs to say whether the OWNER cleared an ask
   * or a lead did. An ask with no entry was closed by its raiser, with no act. At most one chunk of 200 per call.
   */
  /** Every answer the owner gave this ask, as recorded when he gave it, oldest first (the item's own copy is cleared when it is finished or re-asked). */
  /** The answer a finishing row recorded for the row it finished, or undefined. */
  async stampedAnswer(
    id: string,
    row: number,
    next: number | undefined,
  ): Promise<{ readonly json: string; readonly at: string | undefined } | undefined> {
    if (next === undefined) return undefined;
    const found = await this.versionContent(id, next);
    const mark = (found?.content as { finished?: { answer?: unknown; on?: unknown; answerAt?: unknown } } | undefined)
      ?.finished;
    return mark?.on === row && typeof mark.answer === 'string'
      ? { json: mark.answer, at: typeof mark.answerAt === 'string' ? mark.answerAt : undefined }
      : undefined;
  }

  async answerActs(id: string): Promise<readonly { readonly at: string; readonly json: string }[]> {
    const parsed = AskIdSchema.safeParse(id);
    if (!parsed.success) return [];
    const found = await this.#deps.store.rows<{ at: string; answer_json: string }>({
      sql: "SELECT at, answer_json FROM ask_acts WHERE ask_id = ? AND effect NOT IN ('dismiss', 'needs-info') ORDER BY seq LIMIT 200",
      params: [idNumber(parsed.data)],
    });
    return found.map(row => ({ at: row.at, json: row.answer_json }));
  }

  async dismissers(ids: readonly number[]): Promise<ReadonlyMap<number, string>> {
    const wanted = ids.slice(0, FIND_MAX_LIMIT);
    if (wanted.length === 0) return new Map();
    const rows = await this.#deps.store.rows<{ ask_id: number; by: string }>(planDismissers(wanted));
    // A lead's close of an item of a ferret below it is an act of its own kind: who did it stands on the line of the close.
    const closers = await this.#deps.store.rows<{ ask_id: number; by: string }>(planClosers(wanted));
    return new Map([...rows, ...closers].map(row => [row.ask_id, row.by]));
  }

  /** The reason each of these closed asks was closed with (see `planCloseNotes`): what history shows beside "withdrawn". At most one chunk of 200 per call. */
  async closeNotes(ids: readonly number[]): Promise<ReadonlyMap<number, string>> {
    const wanted = ids.slice(0, FIND_MAX_LIMIT);
    if (wanted.length === 0) return new Map();
    const rows = await this.#deps.store.rows<{ ask_id: number; text: string }>(planCloseNotes(wanted));
    return new Map(rows.map(row => [row.ask_id, row.text]));
  }

  /** What one version of an ask said (title, why, …), or `undefined` when it was never kept (or pruned past the last 20). */
  async versionContent(
    ref: string,
    version: number,
  ): Promise<{ readonly at: string; readonly content: Record<string, unknown> } | undefined> {
    const parsed = AskIdSchema.safeParse(ref);
    if (!parsed.success) return undefined;
    const found = await this.#deps.store.one<{ at: string; content_json: string }>(
      planVersion(idNumber(parsed.data), version),
    );
    return found === undefined
      ? undefined
      : { at: found.at, content: JSON.parse(found.content_json) as Record<string, unknown> };
  }

  child(ref: AskRef, which: AskChild, query: AskChildQuery = {}): Promise<Page<AskTab | AskMessage | AskVersion>> {
    return this.#reader.child(ref, which, query);
  }
}

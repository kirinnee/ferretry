import { randomUUID } from 'node:crypto';
import type { ChangeMark, Statement } from '@ferretry/kernel/worker-db';
import { HELD_ANSWER_REFUSED, isHeldChangeRow } from './held-change.ts';
import {
  type AgendaCreate,
  type AgendaRaise,
  AgendaRaiseSchema,
  AgendaCreateSchema,
  type AgendaRead,
  type AgendaReplace,
  AgendaReplaceSchema,
  type AgendaReplyInput,
  AgendaReplyInputSchema,
  type AgendaRound,
  type AgendaRoundWrite,
  type ItemCreate,
  ItemCreateSchema,
  type ItemDocument,
  type ItemFact,
  type ItemPage,
  type ItemReplace,
  ItemReplaceSchema,
  type Projection,
  type TickInput,
  TickInputSchema,
  type TickResult,
  MAX_CONTEXT,
  MAX_PART,
  NOT_NEEDED,
  doneStepsOf,
  mergeTicks,
  withAnswerDone,
  pageOf,
  raisedWithTabs,
  projectItem,
  requireOwner,
  type AgendaPreviousRead,
  type AgendaSummary,
  type AgendaAction,
  type AgendaClosedAs,
  type AskId,
  type CloseReason,
  type ClosedCursor,
  closedCursorOf,
  parseClosedCursor,
  AskForbiddenError,
  AskIdSchema,
  AskNotFoundError,
  AskRefusedError,
  type AskRef,
  InMemoryReceipts,
  type OneOffInput,
  OneOffSchema,
  type OneOffRef,
  type RaiseMeta,
  RaiseMetaSchema,
  type RequestMeta,
  RequestMetaSchema,
  oneOffHash,
  oneOffKey,
  oneOffTopicKey,
  StandingTopicSchema,
  type StandingTopicInput,
  standingTopicKey,
  type TopicActivitySource,
  type WatchActivitySource,
  type TopicBody,
  TopicBodySchema,
  requireTopicPreferences,
  type TopicCreate,
  TopicCreateSchema,
  type TopicPreviousRead,
  type TopicRead,
  type TopicReplace,
  TopicReplaceSchema,
  actorOf,
  answerOfReply,
  checkRaiseAuthority,
  digestOf,
  etagOf,
  isOwner,
  isYes,
  LEAD_CANNOT_ANSWER,
  matchProblem,
  ownerOnly,
  nextThread,
  raiserProblem,
  readOfRequest,
  replyProblem,
  expiryOf,
  ferretExpiry,
  requestProblem,
  requireOwnerOrRaiser,
  roundProblem,
  type StoredRequest,
  StoredRequestSchema,
  threadProblem,
} from '../../../contract/v2/index.ts';
import { readDocument } from '../document.ts';
import type { AsksService } from '../service.ts';
import { type AsksStorePort, unwrap } from '../store/ports.ts';
import { planAskRow } from '../store/queries.ts';
import { KeyedQueue } from '../keyed-queue.ts';
import { type NearCandidate, nearItem, nearSentence } from '../near.ts';
import { askedAgain, changedAnything, stillTrueProblem, unchangedFields } from '../unchanged.ts';
import {
  itemWithFact,
  comparedOfItem,
  comparedOfStored,
  inItemWords,
  itemTopicRequestId,
  optionsOf,
  toCompared,
} from './item.ts';
import { type AskDb, idNumber, idText, waitingOf } from '../store/rows.ts';
import { clipAtWord } from './clip-at-word.ts';
import { clipText, storableText, UNSTORABLE_TEXT_MESSAGE } from '../../../contract/v2/text.ts';
import { insertMessage, MAX_OPEN_PER_FERRET } from '../store/statements.ts';

const MAX_MESSAGE = 2_048;
import {
  existingAgenda,
  existingPatch,
  existingSummary,
  existingTopic,
  existingTopicRead,
  projectionOfTopic,
  isExisting,
} from './existing.ts';
import { planPreviousBody, planPreviousStamp, previousAgenda, previousOf, previousTopic } from './previous.ts';
import {
  type ObjectDb,
  type ObjectWrite,
  archiveTopic,
  clearVerifyMark,
  clearVerifyPending,
  insertObject,
  markVerifyPending,
  type AgendasBefore,
  planAgendasOf,
  planDueTopics,
  planObject,
  planVerifyPending,
  projectionOf,
  rewriteObject,
  sizeProblem,
  tickPage,
  wakeTopic,
  wordingOfObject,
} from './statements.ts';

export interface TopicsServiceDeps {
  readonly store: AsksStorePort;
  /**
   * The one asks service: answers, snoozes and the per-ask reads are ITS (exactly once, the raiser's `apply`, the feed), and so is the
   * one queue each ask's acts wait in, which a whole write of an agenda waits in too.
   */
  readonly asks: Pick<AsksService, 'answerAgenda' | 'snoozeAgenda' | 'exclusive' | 'find' | 'patch' | 'document'>;
  readonly clock: { now(): string };
  readonly publish: { changed(payload: { readonly ask: AskId }): void };
  /** What still runs on a topic, from each owner (`topic.activity`); a key nobody provides is `'unavailable'`. */
  readonly activity: {
    (key: 'board'): TopicActivitySource | 'unavailable';
    (key: 'loops'): WatchActivitySource | 'unavailable';
  };
}

/** The words of a request id reused for another request. */
const reused = (requestId: string): AskRefusedError =>
  new AskRefusedError(`request ${requestId} was already used for a different request`, 'request_id_reused');

/** How many OPEN agendas, and then how many closed ones, one topic read lists; a list of agendas pages at most this many too. */
const AGENDAS_LISTED = 50;
const CLOSED_LISTED = 20;

/** The summary columns of one agenda row (see {@link planAgendasOf}). */
interface SummaryRow {
  readonly id: number;
  readonly title: string;
  readonly state: string;
  readonly waiting: string;
  readonly urgency: number;
  readonly raised_at: string;
  readonly snoozed_until: string | null;
  readonly action: AgendaSummary['action'];
  /** When it ended, or null while it is open. */
  readonly closed_at: string | null;
  /** Why it closed without an answer, or null. */
  readonly close_reason: CloseReason | null;
  /** When its document was last written (a rewrite, a new round). */
  readonly changed_at: string;
}

/** The later of two instants (an empty one is no instant): ISO instants of one clock order as text. */
const later = (left: string, right: string): string => (left >= right ? left : right);

/** The two pages a topic read lists, read together with it: the open agendas, then the latest closed ones (each with one more row, to say there is a next). */
const listPlans = (topic: number) => [
  planAgendasOf(topic, 'open', AGENDAS_LISTED + 1),
  planAgendasOf(topic, 'closed', CLOSED_LISTED + 1),
];
const noDocument = (id: number): AskRefusedError =>
  new AskRefusedError(`ask A${id} has no document: it is not one of the two objects`, 'invalid');
/** The two leads of a finished item's words. An agenda object writes no version row, so the older kind's mark (finished in the newest version row) has nowhere to live: for tonight the lead is the mark. It is forgeable by typing it, which only ever protects the item; a lasting mark is a stored shape and comes with the next piece. */
const FINISHED_LEAD = 'Finished: ';
/** What a long result ends with when its line is cut: every word is in the item's page "What came out". */
const RESULT_TAIL = '… The rest is in the tab What came out.';
const UNANSWERED_LEAD = 'You did not answer this: ';

const mark = (id: number): ChangeMark => ({ entity: 'ask', id: idText(id), tombstone: false });
/** A verify-pending mark no earlier mark has: the instant plus a random suffix (two marks in one millisecond differ). */
const newMark = (at: string): string => `${at}#${randomUUID()}`;

const numberOf = (ref: string): number => {
  const parsed = AskIdSchema.safeParse(ref);
  if (!parsed.success) throw new AskNotFoundError(ref);
  return idNumber(parsed.data);
};

type Who = { readonly raisedBy: 'human' | 'agent' | 'daemon'; readonly from?: string };
/** Who a write is by: the owner, a ferret a transport carried (its own agenda), or a plugin as itself. */
export const whoOf = (by: string, caller: string): Who =>
  isOwner(by) ? { raisedBy: 'human' } : by !== caller ? { raisedBy: 'agent', from: by } : { raisedBy: 'daemon' };

/** How a closed agenda ended: with the owner's reply, or without one (dismissed by the owner, or withdrawn by its writer). */
function closedAsOf(row: AskDb): AgendaClosedAs | undefined {
  if (row.state === 'open') return undefined;
  if (row.answer_json === null) return 'dismissed';
  return (JSON.parse(row.answer_json) as { effect?: string }).effect === 'dismiss' ? 'dismissed' : 'answered';
}

interface StoredAgenda {
  readonly whereWeAre: string;
  readonly rounds: readonly AgendaRound[];
  readonly links: AgendaRead['agenda']['links'];
  /** Present only on an agenda written as an item: the new shape beside the plain one above. */
  readonly page?: ItemPage;
}

/**
 * The TOPIC and AGENDA objects over the asks store (Work wiring E7a). Both are asks (so `^A12` and an `AskRef` hold) written WHOLE:
 * the caller sends the whole document with the etag it read, there is no append. Exactly once per request id as every write.
 * An answer is the asks service's own (the exactly-once path); this adds the check that the reply fits the round it answers.
 */
/** What a creation carries beyond its words: a raise key, a topic to wake, and a ferret's near check (its sentence when a near one is open, and the reason it is a different one). */
interface CreateOptions {
  readonly wake?: number | undefined;
  readonly raiseKey?: string | undefined;
  readonly near?: {
    readonly reason: string | undefined;
    readonly sentence: () => Promise<string | undefined>;
    /** What else is compared with it besides the writer's own items: the topic an agenda is on. Creates on it go one at a time. */
    readonly scope?: string;
  };
  /** The caller already holds this ferret's create queue (an item with a new topic compares and writes both inside it): do not queue again. */
  readonly queued?: boolean;
}

export class TopicsService {
  readonly #creates = new KeyedQueue();
  readonly #receipts = new InMemoryReceipts<unknown>();

  constructor(private readonly deps: TopicsServiceDeps) {}

  // ─── writes ─────────────────────────────────────────────────────────────────────────────────────────────────

  /** Creates a topic. A one-off request that belongs to no work gets its own small topic here, pruned like any other. */
  async createTopic(
    caller: string,
    input: TopicCreate,
    meta: RequestMeta,
    raiseKey?: string,
    /** A ferret's own topic is compared with its open ones: on for a ferret (never the owner, never a plugin's raise key) unless a rig says false. */
    options: { readonly near?: boolean } = {},
  ): Promise<{ readonly id: AskId; readonly etag: string }> {
    const parsed = TopicCreateSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'raise');
    const who = whoOf(by, caller);
    checkRaiseAuthority(who, by, caller);
    requireTopicPreferences(by, parsed.topic);
    const write: ObjectWrite = {
      kind: 'topic',
      title: parsed.topic.title,
      premise: parsed.topic.premise,
      context: parsed.topic.context,
      document: { ...projectionOfTopic(parsed.topic), tabs: parsed.topic.tabs },
      topicId: null,
      urgency: parsed.urgency,
    };
    this.#fits(write);
    const near = (options.near ?? true) && who.raisedBy === 'agent' && !isOwner(by) && raiseKey === undefined;
    return await this.#created(by, requestId, digestOf('topic.create', parsed), write, who, {
      raiseKey,
      ...(near
        ? {
            near: {
              reason: parsed.newItem?.reason,
              sentence: async () => {
                const verdict = nearItem(
                  { title: write.title, ask: write.premise, from: by, card: undefined },
                  await this.nearOpen(by, 'topic', undefined),
                );
                return verdict === undefined ? undefined : nearSentence(verdict, `^${verdict.item.id}`, 'fy', 'topic');
              },
            },
          }
        : {}),
    });
  }

  /** The open topics `by` raised (index `asks_raiser`), newest first, at most 50: what a near check compares a new topic with. */
  async nearTopics(by: string): Promise<readonly NearCandidate[]> {
    return await this.nearOpen(by, 'topic', undefined);
  }

  /**
   * What a new topic or agenda of `by` may repeat. Topics: its own open ones. Agendas: the open ferret-made agendas of ANY ferret on the topic
   * (the topic is in the query, so nothing is cut before the topic is looked at). A plugin's or the machine's agenda is never compared.
   */
  async nearOpen(by: string, kind: 'topic' | 'agenda', topic: string | undefined): Promise<readonly NearCandidate[]> {
    type Row = {
      id: number;
      title: string;
      why: string;
      raiser: string;
      topic_id: number | null;
      has_page: number | null;
    };
    const base =
      "SELECT a.id, a.title, a.why, a.raiser, o.topic_id, json_type(o.body_json, '$.page') IS NOT NULL AS has_page FROM asks a JOIN ask_objects o ON o.ask_id = a.id LEFT JOIN ask_requests r ON r.ask_id = a.id WHERE a.kind = 'agenda' AND a.state = 'open' AND a.raised_by = 'agent' AND a.raise_key IS NULL AND r.ask_id IS NULL";
    const { store } = this.deps;
    const rows: readonly Row[] =
      kind === 'agenda' && topic === undefined
        ? // A new topic with its first item: every topic of this ferret, the same joins (an item is told from an old agenda, a Request is never compared).
          await store.rows<Row>({ sql: `${base} AND a.raiser = ? ORDER BY a.id DESC LIMIT 50`, params: [by] })
        : kind === 'agenda'
          ? [
              // Any ferret's open agendas on this topic, and this ferret's own on any topic: two reads, each cut at 50.
              ...(await store.rows<Row>({
                sql: `${base} AND o.topic_id = ? ORDER BY a.id DESC LIMIT 50`,
                params: [Number((topic as string).slice(1))],
              })),
              ...(await store.rows<Row>({
                sql: `${base} AND a.raiser = ? ORDER BY a.id DESC LIMIT 50`,
                params: [by],
              })),
            ]
          : (
              await store.rows<{ id: number; title: string; why: string; raiser: string }>({
                sql: "SELECT id, title, why, raiser FROM asks WHERE raiser = ? AND kind = ? AND state = 'open' AND raised_by = 'agent' AND raise_key IS NULL ORDER BY id DESC LIMIT 50",
                params: [by, kind],
              })
            ).map(row => ({ ...row, topic_id: null, has_page: 0 }));
    const seen = new Set<number>();
    return rows
      .filter(row => !seen.has(row.id) && seen.add(row.id))
      .map(row => ({
        id: idText(row.id),
        title: row.title,
        ask: row.why,
        from: row.raiser,
        card: row.topic_id === null ? topic : idText(row.topic_id),
        ...(row.has_page === 1 ? { page: true } : {}),
      }));
  }

  /** Creates an agenda on a topic: the topic must exist and be open, and the writer is the owner, the topic's lead or the topic's own raiser. */
  async createAgenda(
    caller: string,
    input: AgendaCreate,
    meta: RequestMeta,
    raiseKey?: string,
    /** Who waits on it, when that is not the writer (a daemon part raising for a ferret). */
    waiter?: string,
    /** `plugin`: the writer is a plugin acting as itself on a topic that is somebody else's (the board asking its question on the topic a task belongs to). */
    options: { readonly plugin?: boolean; readonly near?: boolean; readonly tabs?: AgendaRaise['tabs'] } = {},
  ): Promise<{ readonly id: AskId; readonly etag: string }> {
    const parsed = AgendaCreateSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'raise');
    const who = whoOf(by, caller);
    checkRaiseAuthority(who, by, caller);
    const topic = await this.#topicRow(parsed.agenda.topic);
    const mayWrite =
      isOwner(by) ||
      topic.raiser === by ||
      topic.from_ferret === by ||
      (options.plugin === true && who.raisedBy === 'daemon');
    if (!mayWrite) throw new AskForbiddenError(`"${by}" is neither the owner nor the lead of ${parsed.agenda.topic}`);
    const { agenda } = parsed;
    const tabbed = options.tabs === undefined ? undefined : raisedWithTabs(agenda, options.tabs);
    const write: ObjectWrite = {
      kind: 'agenda',
      title: agenda.title,
      premise: agenda.premise,
      context: tabbed?.context ?? agenda.context,
      document: {
        whereWeAre: agenda.whereWeAre,
        rounds: agenda.rounds,
        links: agenda.links,
        ...(tabbed === undefined ? {} : { page: tabbed.page }),
      },
      topicId: topic.id,
      urgency: parsed.urgency,
      ...(parsed.request === undefined
        ? {}
        : {
            request: this.#requestOf(
              parsed.request,
              who,
              caller,
              waiter ?? by,
              agenda.rounds[0]?.action as AgendaAction,
            ),
          }),
    };
    this.#fits(write);
    // An agenda written on an ARCHIVED topic brings the topic back, in the same transaction as the agenda.
    const near =
      (options.near ?? true) &&
      who.raisedBy === 'agent' &&
      !isOwner(by) &&
      raiseKey === undefined &&
      waiter === undefined &&
      options.plugin !== true &&
      parsed.request === undefined;
    return await this.#created(
      by,
      requestId,
      digestOf('agenda.create', tabbed === undefined ? parsed : { ...parsed, tabs: options.tabs }),
      write,
      who,
      {
        wake: topic.kind === 'topic' ? topic.id : undefined,
        raiseKey,
        ...(near
          ? {
              near: {
                reason: parsed.newItem?.reason,
                scope: agenda.topic,
                sentence: async () => {
                  const verdict = nearItem(
                    { title: agenda.title, ask: agenda.premise, from: by, card: agenda.topic },
                    await this.nearOpen(by, 'agenda', agenda.topic),
                  );
                  return verdict === undefined
                    ? undefined
                    : nearSentence(
                        verdict,
                        `^${verdict.item.id}`,
                        'fy',
                        verdict.item.page === true ? 'item' : 'agenda',
                      );
                },
              },
            }
          : {}),
      },
    );
  }

  /**
   * An agenda a plugin raises under a raise key of its own, ONCE per key: a second raise (a retry, a second task that needs the same
   * answer) finds the agenda the key made and returns it, so the same question is never asked twice and never conflicts with itself.
   * Created like any agenda (`createAgenda`: the topic must be open, the writer the topic's own raiser).
   */
  async raiseAgenda(caller: string, input: AgendaRaise, meta: RaiseMeta): Promise<AskId> {
    const parsed = RaiseMetaSchema.parse(meta);
    const key = parsed.raiseKey;
    if (key === undefined) throw new AskRefusedError('an agenda a plugin raises names its raiseKey', 'invalid');
    const found = async (): Promise<AskId | undefined> => {
      const known = await this.deps.store.keyed(caller, key);
      return known === undefined ? undefined : idText(known.id);
    };
    const known = await found();
    if (known !== undefined) return known;
    const { tabs, ...create } = AgendaRaiseSchema.parse(input);
    try {
      return (
        await this.createAgenda(
          caller,
          create,
          { requestId: parsed.requestId, ...(parsed.by === undefined ? {} : { by: parsed.by }) },
          key,
          undefined,
          { plugin: true, tabs },
        )
      ).id;
    } catch (error) {
      // Another copy of this raise made it between the look and the insert: its agenda is the answer.
      const raced = error instanceof AskRefusedError && error.code === 'full' ? await found() : undefined;
      if (raced === undefined) throw error;
      return raced;
    }
  }

  /**
   * A one-off request's OWN small topic and its agenda, made once per `key` (a code, a sign-in, a full disk: D19): the same two ids
   * come back however often it is raised, even after a crash between the two writes. The agenda carries the raise key
   * {@link oneOffKey}, so its producer finds it again (`find({ key })`) to close it when the request ends; the request itself stays
   * with the producer. The topic is made under a key of its own too ({@link oneOffTopicKey}), so a create that stopped after the topic
   * is finished by the next call for the same key: the topic found, its words written whole again when the retry words it differently
   * (never a second topic), and the agenda made on it.
   */
  async oneOff(caller: string, input: OneOffInput, meta: { readonly by?: string } = {}): Promise<OneOffRef> {
    const parsed = OneOffSchema.parse(input);
    // Every id below is made from a short hash of the WHOLE key: the key may hold a slash and be as long as a raise key may, and neither fits a request id.
    const hash = oneOffHash(parsed.key);
    const key = oneOffKey(parsed.key);
    const known = await this.deps.store.keyed(caller, key);
    if (known !== undefined) {
      const found = await this.#object(known.id);
      return { topic: idText(found.topic_id as number), agenda: idText(known.id) };
    }
    const by = meta.by === undefined ? {} : { by: meta.by };
    const topic = await this.#oneOffTopic(caller, parsed, hash, by);
    const agenda = await this.createAgenda(
      caller,
      {
        agenda: {
          title: parsed.title,
          topic: topic.id,
          premise: parsed.premise,
          context: parsed.context,
          whereWeAre: parsed.premise,
          rounds: [{ action: { type: 'got-it' }, after: parsed.after }],
          links: { tasks: [], artifacts: [] },
        },
        urgency: parsed.urgency,
      },
      { requestId: `oneoff:${hash}:agenda`, ...by },
      key,
    );
    return { topic: topic.id, agenda: agenda.id };
  }

  /**
   * A standing topic, once per key: found by its raise key, else made (the owner's own words stay if he edited them). A retry after a
   * stop between the lookup and the write is the same request id, so it is the same topic.
   */
  async standingTopic(caller: string, input: StandingTopicInput, meta: { readonly by?: string } = {}): Promise<AskId> {
    const parsed = StandingTopicSchema.parse(input);
    const key = standingTopicKey(parsed.key);
    const known = await this.deps.store.keyed(caller, key);
    if (known !== undefined) return idText(known.id);
    const by = meta.by === undefined ? {} : { by: meta.by };
    const made = await this.createTopic(
      caller,
      { topic: { title: parsed.title, premise: parsed.premise, context: parsed.context, tabs: [] }, urgency: 1 },
      { requestId: `standing:${oneOffHash(parsed.key)}`, ...by },
      key,
    );
    return made.id;
  }

  /** The one-off's own topic: made once per key; one a stopped create left alone is found, and takes the retry's words (whole write). */
  async #oneOffTopic(
    caller: string,
    parsed: ReturnType<typeof OneOffSchema.parse>,
    hash: string,
    by: { readonly by?: string },
  ): Promise<{ readonly id: AskId }> {
    const words = { title: parsed.title, premise: parsed.premise, context: parsed.context };
    const key = oneOffTopicKey(parsed.key);
    const left = await this.deps.store.keyed(caller, key);
    if (left === undefined)
      return await this.createTopic(
        caller,
        { topic: { ...words, tabs: [] }, urgency: parsed.urgency },
        { requestId: `oneoff:${hash}:topic`, ...by },
        key,
      );
    const id = idText(left.id);
    if (left.title !== words.title || left.why !== words.premise || (left.context ?? '') !== words.context) {
      const stored = JSON.parse((await this.#object(left.id)).body_json) as TopicBody;
      await this.replaceTopic(
        caller,
        id,
        { etag: etagOf(id, left.version), topic: { ...stored, ...words } },
        { requestId: `oneoff:${hash}:topic:v${left.version}`, ...by },
      );
    }
    return { id };
  }

  async replaceTopic(
    caller: string,
    ref: AskRef,
    input: TopicReplace,
    meta: RequestMeta,
    options: { readonly ferret?: boolean } = {},
  ): Promise<{ readonly etag: string; readonly changed: boolean }> {
    const parsed = TopicReplaceSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'patch');
    const row = await this.deps.store.ask(numberOf(ref));
    // An existing item is a topic under its own id (its words and tabs written whole through its own patch: no data moves).
    if (row !== undefined && isExisting(row)) {
      // A ferret rewrites an old item through its own put, which names what stayed as it was; the topic spelling is no way around that.
      if (options.ferret === true)
        throw new AskRefusedError(`${ref} is an agenda item: rewrite it with fy agenda put ${ref} --file f`, 'invalid');
      return await this.#replacedExisting(caller, by, ref, parsed, meta);
    }
    return await this.#replaced(
      by,
      requestId,
      digestOf('topic.replace', [ref, parsed]),
      ref,
      'topic',
      parsed.etag,
      async row => {
        requireOwnerOrRaiser(by, row.raiser);
        requireTopicPreferences(by, parsed.topic, projectionOf(await this.#object(row.id)));
        const write: ObjectWrite = {
          kind: 'topic',
          title: parsed.topic.title,
          premise: parsed.topic.premise,
          context: parsed.topic.context,
          document: { ...projectionOfTopic(parsed.topic), tabs: parsed.topic.tabs },
          topicId: null,
          urgency: row.urgency,
        };
        // An archived topic written again is back (nothing was deleted).
        return { write, reopen: row.state === 'archived' };
      },
    );
  }

  async replaceAgenda(
    caller: string,
    ref: AskRef,
    input: AgendaReplace,
    meta: RequestMeta,
    options: { readonly ferret?: boolean } = {},
  ): Promise<{ readonly etag: string; readonly changed: boolean }> {
    const parsed = AgendaReplaceSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'patch');
    return await this.#replaced(
      by,
      requestId,
      digestOf('agenda.replace', [ref, parsed]),
      ref,
      'agenda',
      parsed.etag,
      async row => {
        requireOwnerOrRaiser(by, row.raiser);
        if (row.state !== 'open' && row.state !== 'answered')
          throw new AskRefusedError(`${ref} is ${row.state}: it takes no further rounds`, 'closed');
        const object = await this.#object(row.id);
        // The round is being answered (the raiser is applying the owner's reply): a whole write now could replace the round it answers.
        if (object.answering !== null)
          throw new AskRefusedError('an answer is being applied; read it again shortly', 'busy');
        if (object.topic_id === null || idText(object.topic_id) !== parsed.agenda.topic)
          throw new AskRefusedError('the topic of an agenda cannot change', 'invalid');
        const stored = JSON.parse(object.body_json) as StoredAgenda;
        const answered = row.state === 'answered';
        // An item with a page is refused for a changed old-shape write further down (naming the `fy agenda` verbs): its still-true sentence would send the ferret in a circle.
        if (options.ferret === true && stored.page === undefined) {
          // A ferret's whole write names what it left as it was: an empty part is "left out" (never compared, never named).
          // The round the ferret is rewriting in place carries options, a recommendation or form fields too: they are compared like the words.
          const sameRound = parsed.agenda.rounds.length === stored.rounds.length;
          const shape = (action: unknown) => {
            const found = action as
              | { type?: string; options?: unknown[]; recommended?: string; fields?: unknown[] }
              | undefined;
            return {
              options: found?.type === 'choice' ? found.options : undefined,
              recommendation: found?.type === 'choice' ? found.recommended : undefined,
              fields: found?.type === 'form' ? found.fields : undefined,
            };
          };
          const was = {
            premise: row.why,
            context: row.context ?? '',
            whereWeAre: stored.whereWeAre,
            ...(sameRound ? shape((stored.rounds.at(-1) as { action?: unknown } | undefined)?.action) : {}),
          };
          const now = {
            premise: parsed.agenda.premise,
            context: parsed.agenda.context,
            whereWeAre: parsed.agenda.whereWeAre,
            ...(sameRound ? shape(parsed.agenda.rounds.at(-1)?.action) : {}),
          };
          // The owner answered a choice or a form: the same question with the same options is not asked a second time.
          if (answered && !sameRound) {
            const before = (
              stored.rounds.at(-1) as
                | { action?: { type: string; why?: string; options?: unknown[]; fields?: unknown[] } }
                | undefined
            )?.action;
            const next = parsed.agenda.rounds.at(-1)?.action as
              | { type: string; why?: string; options?: unknown[]; fields?: unknown[] }
              | undefined;
            if (
              before !== undefined &&
              next !== undefined &&
              askedAgain(
                { type: before.type, question: row.why, options: before.options ?? before.fields },
                { type: next.type, question: parsed.agenda.premise, options: next.options ?? next.fields },
              )
            )
              throw new AskRefusedError(
                'the owner already answered this question with these options: change the question or the options, or finish with a Got it',
                'invalid',
              );
          }
          const unchanged = unchangedFields(was, now);
          const changed =
            changedAnything(was, now) ||
            row.title !== parsed.agenda.title ||
            JSON.stringify(stored.rounds) !== JSON.stringify(parsed.agenda.rounds) ||
            JSON.stringify(stored.links) !== JSON.stringify(parsed.agenda.links);
          const claimed = parsed.stillTrue ?? [];
          const unsaid = stillTrueProblem(unchanged, claimed, changed, 'fy', ref);
          if (unsaid !== undefined)
            throw new AskRefusedError(unsaid.replace(' agenda put ', ' topic agenda put '), 'invalid');
        }
        const problem = threadProblem(stored.rounds, answered, parsed.agenda.rounds);
        if (problem !== undefined) throw new AskRefusedError(problem, 'invalid');
        // A Request's expiry, default, yes and match are checked against EVERY round written, not only the first.
        const asked = object.request_json === null ? undefined : (JSON.parse(object.request_json) as StoredRequest);
        const lastAction = parsed.agenda.rounds.at(-1)?.action;
        const unfit = asked === undefined || lastAction === undefined ? undefined : roundProblem(asked, lastAction);
        if (unfit !== undefined) throw new AskRefusedError(unfit, 'invalid');
        const movesOn = answered && parsed.agenda.rounds.length > stored.rounds.length;
        // A Request whose cause ended is terminal: a new round never brings it back into the owner's stack (it would stay there, ended).
        if (movesOn && asked?.ended !== undefined)
          throw new AskRefusedError(`that Request ended (${asked.ended.reason}): raise it again`, 'closed');
        // The owner's reply was to the agenda AS IT STOOD: whatever trusts an answered agenda (a gate that reads its title and links)
        // must read the same words the owner did. So an answered agenda changes only by adding the next round, which reopens it.
        if (answered && !movesOn) {
          const { agenda } = parsed;
          if (
            agenda.title !== row.title ||
            agenda.premise !== row.why ||
            agenda.context !== (row.context ?? '') ||
            JSON.stringify(agenda.links) !== JSON.stringify(stored.links)
          )
            throw new AskRefusedError('that agenda was answered as it stood: add a round to change it', 'closed');
        }
        const reply =
          movesOn && row.answer_json !== null
            ? {
                at: row.closed_at as never,
                by: row.answered_by ?? 'owner',
                answer: JSON.parse(row.answer_json) as never,
              }
            : undefined;
        const { agenda } = parsed;
        const write: ObjectWrite = {
          kind: 'agenda',
          title: agenda.title,
          premise: agenda.premise,
          context: agenda.context,
          document: {
            whereWeAre: agenda.whereWeAre,
            rounds: nextThread(stored.rounds, reply, agenda.rounds),
            links: agenda.links,
          },
          topicId: object.topic_id,
          urgency: row.urgency,
        };
        // A round written after a reply brings an archived topic back, in the same transaction as the round: only when the agenda's
        // topic row IS a topic (an old item is one under its own id, and has nothing to wake), exactly as createAgenda reads it.
        // An item with a page is written through the item door: this old way would write the document WITHOUT the page and drop his ticks.
        // The same words stay "no change" (the hash leaves the page out), so a file that changes nothing is still accepted.
        if (stored.page !== undefined && wordingOfObject(write) !== row.wording)
          throw new AskRefusedError(
            `${ref} is an item with a page (steps, his ticks): write it as one file with \`fy agenda show ${ref} --yaml > f\`, edit f, \`fy agenda put ${ref} --file f\`; this older way would drop the page and his ticks`,
            'invalid',
          );
        const parent = movesOn ? await this.deps.store.ask(object.topic_id) : undefined;
        return { write, reopen: movesOn, wake: parent?.kind === 'topic' ? parent.id : undefined };
      },
    );
  }

  // ─── the item door (plan number 4): an item is projected to today's plain agenda and carries its page beside ───────────────────────────

  /** Whether this request id already made a topic (a `newTopic` item that stopped between its two writes): a repeat finishes it, never meets its own topic. */
  async madeItsTopic(by: string, requestId: string): Promise<boolean> {
    return (await this.deps.store.seen(by, itemTopicRequestId(requestId))) !== undefined;
  }

  /** Whether the topic holds any agenda at all, open or closed: a topic with none is one a stopped `newTopic` left behind. */
  async hasAgendas(topic: string): Promise<boolean> {
    const rows = await this.deps.store.rows<{ ask_id: number }>({
      sql: 'SELECT ask_id FROM ask_objects INDEXED BY ask_objects_topic WHERE topic_id = ? LIMIT 1',
      params: [numberOf(topic)],
    });
    return rows.length > 0;
  }

  /** The titles of a topic's pages by id (a topic's tabs, or what an old item's tabs were written with): what a `from-topic` line names. */
  async #pageTitles(topic: number): Promise<Readonly<Record<string, string>>> {
    const object = await this.deps.store.one<ObjectDb>(planObject(topic));
    if (object === undefined) return {};
    const tabs = (JSON.parse(object.body_json) as { tabs?: readonly { id: string; title: string }[] }).tabs ?? [];
    return Object.fromEntries(tabs.map(tab => [tab.id, tab.title]));
  }

  /** The projection of an item on a topic, or the sentence that refuses it: every page it shows must be one the topic has, and the plain version must fit. */
  async #projected(item: ItemDocument, topic: AskId, topicNumber: number): Promise<Projection> {
    const titles = await this.#pageTitles(topicNumber);
    for (const tab of item.tabs === NOT_NEEDED ? [] : item.tabs)
      if ('from-topic' in tab && titles[tab['from-topic']] === undefined)
        throw new AskRefusedError(
          `${topic} has no page "${tab['from-topic']}" to show: name one of its pages`,
          'invalid',
        );
    const projection = projectItem(item, { topic, tabTitles: titles });
    if (projection.context.length > MAX_CONTEXT)
      throw new AskRefusedError(
        `the plain version of this item is ${projection.context.length} characters and holds at most ${MAX_CONTEXT}: shorten it`,
        'too_large',
      );
    return projection;
  }

  /**
   * Creates an item: a topic when it names `newTopic` (one request makes both: the topic under an id derived from the request id, so a repeat
   * after a stop between the two finds the topic and makes only the item), then an agenda on it whose plain version is the projection and
   * whose `page` carries the rest. The writer is the owner, the topic's lead or its own raiser, as for any agenda.
   */
  async createItem(
    caller: string,
    input: ItemCreate,
    meta: RequestMeta,
    /** `near`: a ferret's item is compared with its own open ones, as `add` always was (felipe's check, one create at a time per ferret). */
    options: { readonly near?: boolean } = {},
  ): Promise<{ readonly id: AskId; readonly etag: string; readonly topic: AskId }> {
    const parsed = ItemCreateSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'raise');
    const who = whoOf(by, caller);
    checkRaiseAuthority(who, by, caller);
    const near = (options.near ?? true) && who.raisedBy === 'agent' && !isOwner(by);
    const make = async (queued: boolean) =>
      await this.#itemCreated(caller, parsed, requestId, by, who, meta, near, queued);
    // A new topic is compared with the ferret's own topics, made, and given its item in ONE turn of the ferret's queue: two equal adds at once make one.
    return parsed.item.newTopic !== undefined && near
      ? await this.#creates.run(`ferret:${by}`, async () => await make(true))
      : await make(false);
  }

  async #itemCreated(
    caller: string,
    parsed: ItemCreate,
    requestId: string,
    by: string,
    who: Who,
    meta: RequestMeta,
    near: boolean,
    queued: boolean,
  ): Promise<{ readonly id: AskId; readonly etag: string; readonly topic: AskId }> {
    const { item } = parsed;
    const writer = meta.by === undefined ? {} : { by: meta.by };
    const ask = item.about !== NOT_NEEDED ? item.about : item.need !== NOT_NEEDED ? item.need : item.title;
    if (item.newTopic !== undefined && (await this.deps.store.seen(by, requestId)) === undefined) {
      // Before the topic exists: the ferret's cap of open asks and the stored size are checked, so a refusal never leaves an empty topic behind.
      const counted = await this.deps.store.rows<{ n: number }>({
        sql: "SELECT count(*) AS n FROM asks WHERE from_ferret = ? AND state = 'open' AND kind <> 'topic' LIMIT 1",
        params: [who.from ?? by],
      });
      if (who.raisedBy === 'agent' && (counted[0]?.n ?? 0) >= MAX_OPEN_PER_FERRET)
        throw new AskRefusedError(
          `${who.from ?? 'that ferret'} already has the most open asks it may (${MAX_OPEN_PER_FERRET}): answer or close one first`,
          'full',
        );
      const sketch = projectItem(item, { topic: 'A1', tabTitles: {} });
      this.#fits({
        kind: 'agenda',
        title: item.title,
        premise: sketch.premise,
        context: sketch.context,
        document: {
          whereWeAre: sketch.whereWeAre,
          rounds: sketch.rounds,
          links: sketch.links,
          page: pageOf(sketch, { round: 1, done: {} }),
        },
        topicId: 0,
        urgency: item.urgency ?? 1,
      });
      // The new topic compared with the ferret's own open topics (a repeat of this request finds its own topic and is never refused here).
      if (near && parsed.newItem === undefined && !(await this.madeItsTopic(by, requestId))) {
        const verdict = nearItem({ title: item.newTopic, ask, from: by, card: undefined }, await this.nearTopics(by));
        if (verdict === undefined) {
          // The same question under a NEW topic title is still the same question: felipe's rule compares the ferret's open agendas of every topic.
          const same = nearItem(
            { title: item.title, ask, from: by, card: undefined },
            await this.nearOpen(by, 'agenda', undefined),
          );
          if (same !== undefined)
            throw new AskRefusedError(
              nearSentence(same, `^${same.item.id}`, 'fy', same.item.page === true ? 'item' : 'agenda', 'item'),
              'invalid',
            );
        }
        if (verdict !== undefined) {
          const empty = verdict.own && !(await this.hasAgendas(verdict.item.id));
          throw new AskRefusedError(
            empty
              ? `^${verdict.item.id} «${verdict.item.title}» is a topic you made with no item on it (a write that stopped half way?): put the item on it with \`topic: ${verdict.item.id}\` in your file instead of \`newTopic:\`.`
              : nearSentence(verdict, `^${verdict.item.id}`, 'fy', 'topic', 'item'),
            'invalid',
          );
        }
      }
    }
    const topic: AskId =
      item.newTopic === undefined
        ? (item.topic as AskId)
        : (
            await this.createTopic(
              caller,
              {
                topic: {
                  title: item.newTopic,
                  // A topic's premise may not be empty: the item's own words, else the title.
                  premise: ask,
                  context: '',
                  tabs: [],
                },
                urgency: item.urgency ?? 1,
              },
              { requestId: itemTopicRequestId(requestId), ...writer },
              undefined,
              // compared just above, in this turn of the queue (and a repeat of this request must find its topic, not meet a check)
              { near: false },
            )
          ).id;
    const topicRow = await this.#topicRow(topic);
    if (!(isOwner(by) || topicRow.raiser === by || topicRow.from_ferret === by))
      throw new AskForbiddenError(`"${by}" is neither the owner nor the lead of ${topic}`);
    const projection = await this.#projected(item, topic, topicRow.id);
    const write: ObjectWrite = {
      kind: 'agenda',
      title: item.title,
      premise: projection.premise,
      context: projection.context,
      document: {
        whereWeAre: projection.whereWeAre,
        rounds: projection.rounds,
        links: projection.links,
        page: pageOf(projection, { round: 1, done: {} }),
      },
      topicId: topicRow.id,
      urgency: item.urgency ?? 1,
    };
    this.#fits(write);
    // On a new topic there is nothing open on it to be near: the reason of --new is still written on the item.
    const compared = near && !queued;
    const reasoned = queued && near && parsed.newItem !== undefined;
    const made = await this.#created(by, requestId, digestOf('item.create', parsed), write, who, {
      wake: topicRow.kind === 'topic' ? topicRow.id : undefined,
      ...(compared || reasoned
        ? {
            near: {
              reason: parsed.newItem?.reason,
              ...(queued ? {} : { scope: topic }),
              sentence: async () => {
                const verdict = nearItem(
                  { title: item.title, ask, from: by, card: topic },
                  await this.nearOpen(by, 'agenda', topic),
                );
                return verdict === undefined
                  ? undefined
                  : nearSentence(
                      verdict,
                      `^${verdict.item.id}`,
                      'fy',
                      verdict.item.page === true ? 'item' : 'agenda',
                      'item',
                    );
              },
            },
          }
        : {}),
      ...(queued ? { queued: true } : {}),
    });
    return { ...made, topic };
  }

  /**
   * `done --result` on an agenda the caller raised: the item becomes a Got it holding the result, written through the one door
   * ({@link replaceItem}) under the etag just read. An open round he has not answered is replaced in place; an answered one stays, with his
   * answer, and the Got it is the next round. A Request (expiry, default, match) is never finished this way. The same words again are a no-op.
   */
  async finishAgenda(
    ref: AskRef,
    result: string,
    meta: RequestMeta & { readonly by: string },
  ): Promise<{ readonly finished: boolean }> {
    const text = result.trim();
    if (text === '') throw new AskRefusedError('say what came out: --result "<a line or two>"', 'invalid');
    if (!storableText(text)) throw new AskRefusedError(UNSTORABLE_TEXT_MESSAGE, 'invalid');
    const read = await this.readAgenda(ref, { existing: false });
    if (read === undefined) throw new AskNotFoundError(ref);
    if (read.state !== 'open' && read.state !== 'answered')
      throw new AskRefusedError(`${ref} is ${read.state}: it takes no further rounds`, 'closed');
    if (read.request !== undefined)
      throw new AskRefusedError(
        `${ref} is a Request (it has an expiry): it ends with its own verbs, not with --result`,
        'invalid',
      );
    if ('answering' in read && read.answering === true)
      throw new AskRefusedError('an answer is being applied; read it again shortly', 'busy');
    const last = read.agenda.rounds.at(-1);
    const answered = last?.reply !== undefined;
    // A to-do he answered while steps are still open is not finished by a ferret's word: it names them and changes nothing.
    const page = (
      read as {
        page?: { type: string; steps?: { id: string; text: string }[]; ticks: { done: Record<string, string> } };
      }
    ).page;
    if (answered && page?.type === 'todo') {
      // The one answer to "which steps are done": his ticks, the steps picked in his reply, and a one-step list answered with its Got it.
      const finished = doneStepsOf(page.steps as never, page.ticks as never, last?.reply?.answer as never);
      const open = (page.steps ?? []).filter(step => !finished.has(step.id));
      if (open.length > 0)
        throw new AskRefusedError(
          `${ref} still has open steps: ${open.map(step => `“${step.text}”`).join(', ')}. Finish them (or rewrite the item without them) first`,
          'invalid',
        );
    }
    // An item this verb already finished keeps its lead whatever he did since (his Got it moves the answer, never the sentence): the same
    // result again is nothing, and a different one rewrites only the result.
    const leads = [FINISHED_LEAD, `${UNANSWERED_LEAD}${read.agenda.title}. `];
    const kept = last?.action.type === 'got-it' ? leads.find(own => read.agenda.whereWeAre.startsWith(own)) : undefined;
    const lead = kept ?? (answered ? FINISHED_LEAD : `${UNANSWERED_LEAD}${read.agenda.title}. `);
    const words = `${lead}${text}`;
    const where = words.length > MAX_PART ? clipAtWord(words, MAX_PART, RESULT_TAIL) : words;
    // A result that does not fit in a line keeps every word in a page of the item.
    const item = {
      topic: read.topic,
      title: read.agenda.title,
      type: 'got-it' as const,
      about: Array.from(read.agenda.premise).length <= MAX_PART ? read.agenda.premise : NOT_NEEDED,
      where,
      need: NOT_NEEDED,
      tabs: words.length > MAX_PART ? [{ id: 'result', title: 'What came out', body: words }] : NOT_NEEDED,
      after: 'Nothing is asked of you: it is finished.',
      links: read.agenda.links,
    };
    // The same words again: already a Got it saying this (a long result is compared whole, from its page).
    const storedWords = (page as { tabs?: { id: string; body?: string }[] } | undefined)?.tabs?.find(
      tab => tab.id === 'result',
    )?.body;
    if (kept !== undefined && (storedWords ?? read.agenda.whereWeAre) === words) return { finished: false };
    await this.replaceItem('asks', ref, { etag: read.etag, item } as never, meta, { ferret: false });
    return { finished: true };
  }

  /**
   * A fact the program knows goes on the item in which `by` told its result ({@link itemWithFact}), through the one door and under the etag just read:
   * a write in between is refused there, and the caller tries again.
   */
  async addFact(ref: AskRef, fact: ItemFact, meta: RequestMeta & { readonly by: string }): Promise<boolean> {
    const read = await this.readAgenda(ref, { existing: false });
    if (read === undefined || read.lead !== meta.by) return false;
    const item = itemWithFact(read, fact);
    if (item === undefined) return false;
    return (await this.replaceItem('asks', ref, { etag: read.etag, item } as never, meta, { ferret: false })).changed;
  }

  /**
   * Rewrites an item whole, under the etag a read printed, in the agenda's own queue. The words go to the plain version again and the page is
   * built again; his ticks are NOT in the file: they are merged here from the stored page (kept for the same round and a step that still exists)
   * so a rewrite never drops them, and a rewrite after a reply adds the next round with none. The type may change; ticks go with the steps.
   */
  async replaceItem(
    caller: string,
    ref: AskRef,
    input: ItemReplace,
    meta: RequestMeta,
    options: { readonly ferret?: boolean } = {},
  ): Promise<{
    readonly etag: string;
    readonly changed: boolean;
    readonly hadTicked?: readonly string[];
    readonly detailChanged?: readonly string[];
  }> {
    const parsed = ItemReplaceSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'patch');
    const { item } = parsed;
    if (item.newTopic !== undefined || item.topic === undefined)
      throw new AskRefusedError(
        'a rewrite names the topic it is on (`topic: A12`); an item never moves to another',
        'invalid',
      );
    const topic = item.topic;
    // `step:<id>` in still-true says a ticked step reworded is the same job; every other name is a field.
    const sameJob = new Set(
      (parsed.stillTrue ?? []).filter(name => name.startsWith('step:')).map(name => name.slice(5)),
    );
    const hadTicked: string[] = [];
    const detailChanged: string[] = [];
    const replaced = await this.#replaced(
      by,
      requestId,
      digestOf('item.replace', [ref, parsed]),
      ref,
      'agenda',
      parsed.etag,
      async row => {
        requireOwnerOrRaiser(by, row.raiser);
        if (row.state !== 'open' && row.state !== 'answered')
          throw new AskRefusedError(`${ref} is ${row.state}: it takes no further rounds`, 'closed');
        const object = await this.#object(row.id);
        if (object.answering !== null)
          throw new AskRefusedError('an answer is being applied; read it again shortly', 'busy');
        if (object.request_json !== null)
          throw new AskRefusedError(
            `${ref} carries request fields (expiry, yes, match): it is written with today's body, not as an item`,
            'invalid',
          );
        if (object.topic_id === null || idText(object.topic_id) !== topic)
          throw new AskRefusedError('the topic of an item cannot change', 'invalid');
        const stored = JSON.parse(object.body_json) as StoredAgenda;
        const answered = row.state === 'answered';
        const projection = await this.#projected(item, topic, object.topic_id);
        const current = projection.rounds[0];
        const last = stored.rounds.at(-1) as AgendaRound;
        const written0 = answered ? stored.rounds.length + 1 : stored.rounds.length;
        // The status of the list stays across rewrites: his ticks AND what his answer finished (steps picked inside it, a one-step Got it).
        const answeredTicks =
          answered && row.answer_json !== null && row.closed_at !== null && stored.page !== undefined
            ? withAnswerDone(
                stored.page.steps,
                stored.page.ticks,
                JSON.parse(row.answer_json) as never,
                row.closed_at as never,
              )
            : stored.page?.ticks;
        const merged = mergeTicks(answeredTicks, stored.page?.steps, written0, projection.page.steps, sameJob);
        if (merged.problems.length > 0) throw new AskRefusedError(merged.problems.join('; '), 'invalid');
        // His order: the status of the list stays across rewrites. The same list may come back while a step of it is still open; all ticked and sent, it is asked again.
        const stepsOpen = (projection.page.steps ?? []).some(step => !Object.hasOwn(merged.ticks.done, step.id));
        // A choice's question is its title and its need ("Paint the door?", then "Paint the window?", with the same Yes / No: two questions); a to-do is its steps and a form its fields.
        const questionOf = (title: string, need: string | undefined): string => `${title}\n${need ?? ''}`;
        const wasQuestion = questionOf(row.title, stored.page?.need);
        const nowQuestion = questionOf(item.title, item.need === NOT_NEEDED ? undefined : item.need);
        if (
          answered &&
          !stepsOpen &&
          // A list with steps that are all done and sent is asked again only by a step that is new or reworded: a new title, a detail or a step taken out is the same list.
          ((projection.page.steps?.length ?? 0) > 0 ||
            askedAgain(
              {
                type: last.action.type,
                question: last.action.type === 'choice' ? wasQuestion : undefined,
                options: optionsOf(last.action),
              },
              {
                type: current.action.type,
                question: current.action.type === 'choice' ? nowQuestion : undefined,
                options: optionsOf(current.action),
              },
            ))
        )
          throw new AskRefusedError(
            (projection.page.steps?.length ?? 0) > 0
              ? 'the owner already answered this list: write the next question, or close the item. If it is the same job a second time, give each step a new id'
              : 'the owner already answered this: write the next question, or close the item',
            'invalid',
          );
        const written: readonly AgendaRoundWrite[] = [
          ...stored.rounds
            .slice(0, answered ? stored.rounds.length : -1)
            .map(round => ({ action: round.action, after: round.after })),
          current,
        ];
        const problem = threadProblem(stored.rounds, answered, written);
        if (problem !== undefined) throw new AskRefusedError(problem, 'invalid');
        const reply =
          answered && row.answer_json !== null
            ? {
                at: row.closed_at as never,
                by: row.answered_by ?? 'owner',
                answer: JSON.parse(row.answer_json) as never,
              }
            : undefined;
        const rounds = nextThread(stored.rounds, reply, written);
        hadTicked.push(...merged.hadTicked);
        detailChanged.push(...merged.detailChanged);
        const page = pageOf(projection, merged.ticks);
        const bare = (value: unknown): string => {
          const { ticks: _ticks, ...rest } = (value ?? {}) as { ticks?: unknown };
          return JSON.stringify(rest);
        };
        const pageChanged = stored.page === undefined || bare(stored.page) !== bare(page);
        const write: ObjectWrite = {
          kind: 'agenda',
          title: item.title,
          premise: projection.premise,
          context: projection.context,
          document: { whereWeAre: projection.whereWeAre, rounds, links: projection.links, page },
          topicId: object.topic_id,
          urgency: item.urgency ?? row.urgency,
        };
        if (options.ferret === true) {
          const was = comparedOfStored(topic, row, stored);
          const now = comparedOfItem(item);
          const changed = wordingOfObject(write) !== row.wording || pageChanged;
          const claimed = (parsed.stillTrue ?? []).filter(name => !name.startsWith('step:')).map(toCompared);
          const unsaid = stillTrueProblem(unchangedFields(was, now), claimed, changed, 'fy', ref);
          if (unsaid !== undefined)
            throw new AskRefusedError(
              inItemWords(
                unsaid,
                item.steps !== undefined ? 'steps' : item.sections !== undefined ? 'sections' : 'fields',
              ),
              'invalid',
            );
        }
        const parent = answered ? await this.deps.store.ask(object.topic_id) : undefined;
        return { write, reopen: answered, wake: parent?.kind === 'topic' ? parent.id : undefined, pageChanged };
      },
    );
    return {
      ...replaced,
      ...(hadTicked.length === 0 ? {} : { hadTicked: [...hadTicked] }),
      ...(detailChanged.length === 0 ? {} : { detailChanged: [...detailChanged] }),
    };
  }

  /**
   * HIS tick: one step of the current round, done or not. Only the owner ticks (a ferret, its lead included, cannot), inside the item's own
   * queue, and it is an ordinary answer to nothing: no version moves, no version row is written, no turn starts, nothing is recorded as an
   * answer. It has its own time in the page and is announced, so a second device redraws.
   */
  async tickItem(caller: string, ref: AskRef, input: TickInput, meta: RequestMeta): Promise<TickResult> {
    const parsed = TickInputSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'patch');
    requireOwner(by, 'Ticking a step');
    const digest = digestOf('item.tick', [ref, parsed]);
    return (await this.#receipts.once(by, requestId, digest, async () => {
      return await this.deps.asks.exclusive(ref, async () => {
        const { store, clock } = this.deps;
        const seen = await store.seen(by, requestId);
        if (seen !== undefined) {
          if (seen.digest !== digest) throw reused(requestId);
          return JSON.parse(seen.result) as TickResult;
        }
        const row = await store.ask(numberOf(ref));
        if (row === undefined || row.kind !== 'agenda') throw new AskNotFoundError(ref);
        if (row.state !== 'open')
          throw new AskRefusedError(`${ref} is ${row.state}: its steps are not ticked any more`, 'closed');
        const object = await this.#object(row.id);
        if (object.answering !== null)
          throw new AskRefusedError('an answer is being applied; tick again shortly', 'busy');
        const stored = JSON.parse(object.body_json) as StoredAgenda;
        const page = stored.page;
        if (page?.steps === undefined) throw new AskRefusedError(`${ref} has no steps to tick`, 'invalid');
        if (parsed.round !== stored.rounds.length)
          throw new AskRefusedError(
            `round ${parsed.round} is not the current round (${stored.rounds.length}): read ${ref} again`,
            'stale',
          );
        const shownStep = page.steps.find(step => step.id === parsed.step);
        if (shownStep === undefined)
          throw new AskRefusedError(`${ref} has no step "${parsed.step}" in this round: read the item again`, 'stale');
        // The words he saw: a rewrite that came first changed the job under that id, so his tap must not land on it.
        if (shownStep.text !== parsed.text)
          throw new AskRefusedError(
            `step "${parsed.step}" of ${ref} now says «${shownStep.text}», not «${parsed.text}»: read the item again`,
            'stale',
          );
        const have = Object.hasOwn(page.ticks.done, parsed.step);
        if (have === parsed.done) {
          const same: TickResult = {
            round: parsed.round,
            step: parsed.step,
            done: parsed.done,
            changed: false,
            ...(page.ticks.at === undefined ? {} : { at: page.ticks.at }),
          };
          return same;
        }
        const at = clock.now();
        const done = { ...page.ticks.done };
        if (parsed.done) done[parsed.step] = at as never;
        else delete done[parsed.step];
        const result: TickResult = { round: parsed.round, step: parsed.step, done: parsed.done, changed: true, at };
        const committed = await store.commit({
          request: { caller: by, requestId, digest, result: JSON.stringify(result) },
          statements: [
            tickPage({
              id: row.id,
              version: row.version,
              round: parsed.round,
              ticks: { round: parsed.round, at, done },
            }),
          ],
          changes: [mark(row.id)],
        });
        if (!committed.ok && committed.error.kind === 'stale')
          throw new AskRefusedError(`${ref} changed while you ticked it: read it again`, 'stale');
        const answer = unwrap(committed);
        if (!answer.replayed) this.deps.publish.changed({ ask: idText(row.id) });
        return JSON.parse(answer.result) as TickResult;
      });
    })) as TickResult;
  }

  /**
   * The owner's (or a lead's) reply to the CURRENT round. It must fit the round's action, and the etag must be the one the
   * agenda was read at, so a reply to a round the writer has since rewritten is refused. The answer itself is the asks service's
   * (the exactly-once path), and the checks run INSIDE its queue for this agenda, on the round the answer then applies to, so a
   * rewrite of the agenda and a reply to it can never both take effect: the one that comes second is refused.
   */
  async answerAgenda(
    caller: string,
    ref: AskRef,
    input: AgendaReplyInput,
    meta: RequestMeta,
  ): Promise<{ readonly until?: string }> {
    const parsed = AgendaReplyInputSchema.parse(input);
    const version = Number(parsed.etag.slice(parsed.etag.indexOf('.v') + 2));
    const by = actorOf(caller, meta.by, 'answer');
    // A Request whose default already ran offers no yes: the owner's late allow is recorded as "ask again" for the raiser (never a second
    // act after the default). The expiry cannot be undone, so a Request seen expired here is expired in the queue too (checked there).
    const late = await this.#lateYes(ref, parsed.reply);
    // Run inside the ask's queue, on the row as it stands: a retry of a reply already recorded never gets here (its request id answers
    // from the stamp), so every reply that does is to the CURRENT round of an agenda that is still open, at the version it was read at.
    const check = async (row: AskDb): Promise<void> => {
      if (row.state !== 'open') throw new AskRefusedError('that ask is closed', 'closed');
      // A held change is opened, never answered: only a Later (it stays open) is taken.
      if (parsed.reply.type !== 'later' && isHeldChangeRow(row))
        throw new AskRefusedError(HELD_ANSWER_REFUSED, 'invalid');
      if (parsed.etag !== etagOf(idText(row.id), row.version))
        throw new AskRefusedError('the agenda changed since you read it: read it again, then reply', 'ask_changed');
      const object = await this.#object(row.id);
      const stored = JSON.parse(object.body_json) as StoredAgenda;
      const request = object.request_json === null ? undefined : (JSON.parse(object.request_json) as StoredRequest);
      // Only the owner answers a Request (or snoozes it): its waiting ferrets act on the answer, a lead's included. Authority comes before the
      // reply's shape. (An expiry moves the etag, so a yes read before it is refused above as changed, never recorded after the default.)
      if (request !== undefined && ownerOnly(request, object.expired_at) && !isOwner(by))
        throw new AskForbiddenError(LEAD_CANNOT_ANSWER);
      // Only the OWNER's Later fits every open round (2026-12-23). A lead keeps today's rule: its later must fit a round that asks for it.
      const asked = (stored.rounds.at(-1) as AgendaRound).action;
      if (parsed.reply.type === 'later' && asked.type !== 'later' && !isOwner(by))
        throw new AskRefusedError(`this round asks for ${asked.type}; the reply is later`, 'invalid');
      const problem = replyProblem(asked, parsed.reply);
      if (problem !== undefined) throw new AskRefusedError(problem, 'invalid');
      // A risky yes carries its match, checked on the round the answer applies to, before the raiser's `apply`.
      const unmatched = matchProblem(
        request,
        parsed.reply.type === 'choice' ? parsed.reply.choice : undefined,
        parsed.reply.type === 'choice' ? parsed.reply.match : undefined,
      );
      if (unmatched !== undefined) throw new AskRefusedError(unmatched, 'invalid');
    };
    if (parsed.reply.type !== 'later') {
      const answer = late
        ? { effect: 'ask-again' as const, text: late, version }
        : answerOfReply(parsed.reply, version);
      await this.deps.asks.answerAgenda(caller, ref, answer, parsed.etag, meta, check);
      return {};
    }
    // A later with no time returns after LATER_DEFAULT_DAYS (the asks service sets it); the time recorded is what comes back.
    const parked = await this.deps.asks.snoozeAgenda(
      caller,
      ref,
      { version, ...(parsed.reply.until === undefined ? {} : { until: parsed.reply.until }) },
      parsed.etag,
      meta,
      check,
    );
    return { until: parked.until };
  }

  /** Whether a reply is a yes the Request names (a choice of one of its yes options). */
  #yesOf(request: StoredRequest, reply: AgendaReplyInput['reply']): boolean {
    return isYes(request, reply.type === 'choice' ? { effect: 'choose', choice: reply.choice } : undefined);
  }

  /** What to tell the raiser when the owner says yes to a Request whose default already ran, or undefined: it is not that. */
  async #lateYes(ref: AskRef, reply: AgendaReplyInput['reply']): Promise<string | undefined> {
    const found = await this.deps.store.one<ObjectDb>(planObject(numberOf(ref)));
    if (found?.request_json == null || found.expired_at === null) return undefined;
    const request = JSON.parse(found.request_json) as StoredRequest;
    return this.#yesOf(request, reply)
      ? `ask-again: the owner allowed it after it expired (${request.expired?.default ?? request.default} was used); raise it again`
      : undefined;
  }

  // ─── reads ──────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * A topic: its words and tabs, and its agendas (the open ones on top, newest first, then the latest closed ones; `moreClosed` says
   * when the closed ones go on). An old item reads as a topic too, its own pending ask the first of its agendas.
   */
  async readTopic(ref: AskRef, options: { readonly existing: boolean }): Promise<TopicRead | undefined> {
    const snapshot = await this.#snapshot(numberOf(ref), true);
    if (snapshot === undefined) return undefined;
    const { object } = snapshot;
    if (snapshot.row.kind === 'agenda') return undefined;
    if (snapshot.row.kind !== 'topic') {
      if (!options.existing) return undefined;
      // An old item is read as its one document: its row and its tabs from ONE transaction (the snapshot's row is only the kind).
      // (An ask is never deleted: the one the snapshot found is there.)
      // The agendas it lists come from that same transaction: an agenda answered meanwhile is listed once, in one state.
      const found = (await readDocument(this.deps.store, snapshot.row.id, [
        ...listPlans(snapshot.row.id),
        planObject(snapshot.row.id),
      ])) as NonNullable<Awaited<ReturnType<typeof readDocument>>>;
      const listed = this.#listed(found.row, found.extra, found.row.closed_at ?? found.row.raised_at);
      return {
        ...existingTopicRead(
          found.row,
          existingTopic(found.row, found.read.document, projectionOf(found.extra[2]?.[0] as ObjectDb | undefined)),
          listed.agendas,
          listed.updatedAt,
        ),
        ...(listed.moreClosed === undefined ? {} : { moreClosed: listed.moreClosed }),
      };
    }
    const { row } = snapshot;
    const listed = this.#listed(
      row,
      snapshot.listing as readonly (readonly unknown[])[],
      (object as ObjectDb).updated_at,
    );
    const stored = JSON.parse((object as ObjectDb).body_json) as { tabs: TopicBody['tabs'] };
    return {
      id: idText(row.id),
      etag: etagOf(idText(row.id), row.version),
      ...snapshot.previous,
      state: row.state === 'archived' ? 'archived' : 'open',
      ...(row.from_ferret === null ? {} : { lead: row.from_ferret }),
      topic: TopicBodySchema.parse({ ...stored, title: row.title, premise: row.why, context: row.context ?? '' }),
      agendas: listed.agendas,
      updatedAt: listed.updatedAt,
      ...(listed.moreClosed === undefined ? {} : { moreClosed: listed.moreClosed }),
    };
  }

  /** The topic as its last whole write found it (`undefined`: written once, or no such topic). */
  async previousTopic(ref: AskRef): Promise<TopicPreviousRead | undefined> {
    const id = numberOf(ref);
    const [rows, previous] = await this.deps.store.together([planAskRow(id), planPreviousBody(id)]);
    const row = (rows as readonly AskDb[])[0];
    return row?.kind === 'topic' ? previousTopic(row, previous as readonly unknown[]) : undefined;
  }

  /** The agenda as its last whole write found it (`undefined`: written once, or no such agenda). */
  async previousAgenda(ref: AskRef): Promise<AgendaPreviousRead | undefined> {
    const id = numberOf(ref);
    const [rows, previous, objects] = await this.deps.store.together([
      planAskRow(id),
      planPreviousBody(id),
      planObject(id),
    ]);
    const row = (rows as readonly AskDb[])[0];
    const object = (objects as readonly ObjectDb[])[0];
    return row?.kind === 'agenda' && object?.topic_id != null
      ? previousAgenda(row, object.topic_id, previous as readonly unknown[])
      : undefined;
  }

  /** An agenda: its words, thread and links, and the current action. An old ask reads as an agenda too (its own topic). */
  async readAgenda(ref: AskRef, options: { readonly existing: boolean }): Promise<AgendaRead | undefined> {
    const snapshot = await this.#snapshot(numberOf(ref));
    if (snapshot === undefined) return undefined;
    const { row } = snapshot;
    if (row.kind !== 'agenda')
      return options.existing && row.kind !== 'topic' ? existingAgenda(row, this.deps.clock.now()) : undefined;
    const object = snapshot.object as ObjectDb;
    const stored = JSON.parse(object.body_json) as StoredAgenda;
    // The owner's reply is stamped on the round it answered, and stays there once the agenda is archived: only a real answer is a
    // reply (a dismissal is not, and a dismissed agenda is read as one: `closedAs`).
    const closedAs = closedAsOf(row);
    const rounds = stored.rounds.map(
      (round, index): AgendaRound =>
        index === stored.rounds.length - 1 && closedAs === 'answered' && round.reply === undefined
          ? {
              ...round,
              reply: {
                at: row.closed_at as never,
                by: row.answered_by ?? 'owner',
                answer: JSON.parse(row.answer_json as string) as never,
              },
            }
          : round,
    );
    const topic = idText(object.topic_id as number);
    return {
      id: idText(row.id),
      etag: etagOf(idText(row.id), row.version),
      ...snapshot.previous,
      state: row.state,
      waiting: waitingOf(row, this.deps.clock.now()),
      // A reply to the current round is being applied by its raiser: the agenda takes no whole write until it is recorded.
      ...(object.answering === null ? {} : { answering: true as const }),
      ...(row.from_ferret === null ? {} : { lead: row.from_ferret }),
      topic,
      agenda: {
        title: row.title,
        topic,
        premise: row.why,
        context: row.context ?? '',
        whereWeAre: stored.whereWeAre,
        rounds,
        links: stored.links,
      },
      // Beside `agenda`, never inside it: a reader that knows no page drops the neighbour, and the plain `agenda` above is all it reads.
      ...(stored.page === undefined ? {} : { page: stored.page }),
      action: (rounds.at(-1) as AgendaRound).action,
      ...(object.request_json === null
        ? {}
        : { request: readOfRequest(StoredRequestSchema.parse(JSON.parse(object.request_json))) }),
      ...(closedAs === undefined ? {} : { closedAs }),
    };
  }

  /**
   * One page of the agendas on a topic, newest first: summary rows only (never a document). `state` is one state, `open`, or
   * `closed` (every state but open); `before` goes on from the last row of the page before (`next` is it, when there is more): its id,
   * or for `closed` its place in the order the rows end in (see {@link ClosedCursor}). An old item's own pending ask is the first row of
   * its open ones.
   */
  async agendasOf(
    topic: number,
    state: string | undefined,
    page: { readonly limit?: number; readonly before?: AgendasBefore } = {},
  ): Promise<{ readonly agendas: readonly AgendaSummary[]; readonly next?: AskId | ClosedCursor }> {
    const limit = Math.min(page.limit ?? AGENDAS_LISTED, AGENDAS_LISTED);
    const withOwn = page.before === undefined;
    // The page and (for the first page of an old item) the item itself are one read: one moment.
    const [rows, ownRows] = await this.deps.store.together([
      planAgendasOf(topic, state, limit + 1, page.before),
      ...(withOwn ? [planAskRow(topic)] : []),
    ]);
    const own = (ownRows?.[0] as AskDb | undefined) ?? undefined;
    // An old item's own ask is a row of this list only when its state is the one asked for (`closed` is every state but open).
    const asked =
      own !== undefined && (state === undefined || (state === 'closed' ? own.state !== 'open' : own.state === state));
    return this.#page(rows as readonly SummaryRow[], limit, asked ? own : undefined, state === 'closed');
  }

  /**
   * One page of summaries from its rows (one more than `limit` says there is a next); an old item's own pending ask leads the open ones.
   * The next of a `closed` page is the PLACE of its last row in the closed order (when it ended, then its id), any other page's its id.
   */
  #page(
    rows: readonly SummaryRow[],
    limit: number,
    old: AskDb | undefined,
    closed: boolean,
  ): { readonly agendas: readonly AgendaSummary[]; readonly next?: AskId | ClosedCursor } {
    const now = this.deps.clock.now();
    const agendas = rows.slice(0, limit).map(
      (row): AgendaSummary => ({
        id: idText(row.id),
        title: row.title,
        state: row.state,
        waiting: waitingOf(
          { state: row.state as never, waiting: row.waiting as never, snoozed_until: row.snoozed_until },
          now,
        ),
        action: row.action,
        urgency: row.urgency,
        at: row.raised_at,
        ...(row.closed_at === null ? {} : { closedAt: row.closed_at }),
        ...(row.close_reason === null ? {} : { closeReason: row.close_reason }),
      }),
    );
    const own = old !== undefined && isExisting(old) ? [existingSummary(old, now)] : [];
    const last = agendas.at(-1);
    return {
      agendas: [...own, ...agendas],
      ...(rows.length > limit && last !== undefined
        ? { next: closed ? closedCursorOf(last.closedAt ?? last.at, last.id) : last.id }
        : {}),
    };
  }

  /** The agendas of one topic, by its id. */
  async agendas(
    topic: AskRef,
    state: string | undefined,
    page: { readonly limit?: number; readonly before?: AskRef | ClosedCursor } = {},
  ): Promise<{ readonly agendas: readonly AgendaSummary[]; readonly next?: AskId | ClosedCursor }> {
    return await this.agendasOf(numberOf(topic), state, {
      ...(page.limit === undefined ? {} : { limit: page.limit }),
      ...(page.before === undefined
        ? {}
        : { before: state === 'closed' ? parseClosedCursor(page.before as ClosedCursor) : numberOf(page.before) }),
    });
  }

  /**
   * What a topic read lists, from the rows of its own read transaction (`listPlans`): the open agendas first (an old item's own
   * pending ask among them), then the latest closed ones. Each agenda is in one of the two pages, never both.
   */
  #listed(
    row: AskDb,
    read: readonly (readonly unknown[])[],
    touched: string,
  ): { readonly agendas: readonly AgendaSummary[]; readonly moreClosed?: ClosedCursor; readonly updatedAt: string } {
    const open = this.#page(
      read[0] as readonly SummaryRow[],
      AGENDAS_LISTED,
      row.state === 'open' ? row : undefined,
      false,
    );
    const closed = this.#page(read[1] as readonly SummaryRow[], CLOSED_LISTED, undefined, true);
    const rows = [...(read[0] as readonly SummaryRow[]), ...(read[1] as readonly SummaryRow[])];
    return {
      agendas: [...open.agendas, ...closed.agendas],
      updatedAt: rows.reduce((newest, each) => later(newest, later(each.changed_at, each.closed_at ?? '')), touched),
      ...(closed.next === undefined ? {} : { moreClosed: closed.next as ClosedCursor }),
    };
  }

  /** The topics, as Find rows (one page): the same summary rows every ask list is. */
  topics(
    caller: string,
    query: { readonly state?: ('open' | 'archived')[]; readonly limit?: number; readonly cursor?: string },
  ) {
    return this.deps.asks.find(caller, {
      type: ['topic'],
      state: query.state ?? ['open'],
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
    });
  }

  // ─── pruning ────────────────────────────────────────────────────────────────────────────────────────────────

  /** Topics no open agenda holds, nothing runs on, and whose last agenda closed at or before `cutoff`. */
  async dueTopics(
    cutoff: string,
    limit: number,
  ): Promise<readonly { readonly id: string; readonly at: string; readonly version: number }[]> {
    const rows = await this.deps.store.rows<{ id: number; due: string; version: number }>(planDueTopics(cutoff, limit));
    return rows.map(row => ({ id: idText(row.id), at: row.due, version: row.version }));
  }

  /**
   * Finishes the archives a crash interrupted: ONLY the rows still marked `verify_pending` (the archive's own transaction wrote the mark,
   * the second activity read clears it), never an age. A marked topic with live work comes back (with its note); one with none is cleared and
   * stays archived; one whose activity cannot be read stays archived AND marked and the pass carries on to the next row (one topic whose
   * read keeps failing never starves the rest; it is asked again next time). Reconciling twice changes nothing. One indexed read when
   * nothing is marked.
   */
  async reconcileArchivedTopics(): Promise<void> {
    let after = 0;
    for (;;) {
      const rows = await this.deps.store.rows<{ id: number; mark: string }>(planVerifyPending(after));
      for (const row of rows) {
        await this.#verify(row.id, row.mark);
        after = row.id;
      }
      if (rows.length < 200) return;
    }
  }

  async isTopic(id: string): Promise<boolean> {
    const parsed = AskIdSchema.safeParse(id);
    return parsed.success && (await this.deps.store.ask(idNumber(parsed.data)))?.kind === 'topic';
  }

  /**
   * Archives ONE topic, only when nothing runs on it, in one optimistic pass with ONE guarded check. The owners of running things are
   * asked at this moment by the topic's machine-wide ask id (a count, never a cache): the Board's open tasks AND the Loops watches
   * still active, counted by their card's effective topic whatever lane the card is in. An owner that cannot answer keeps the topic.
   * The write itself decides again in its own transaction against what the job SAW (`version`, the age `cutoff`): a topic written, or
   * given an open agenda, or whose last agenda closed after the listing, changes no row and is left alone. Then the activity is read
   * ONCE MORE: a task or watch that attached between the first read and the write brings the topic back at once (`in_use`).
   */
  async archiveTopic(
    id: string,
    cutoff: string,
    version?: number,
  ): Promise<'archived' | 'already' | 'gone' | 'in_use'> {
    const parsed = AskIdSchema.safeParse(id);
    const row = parsed.success ? await this.deps.store.ask(idNumber(parsed.data)) : undefined;
    if (row === undefined || row.kind !== 'topic') return 'gone';
    if (row.state === 'archived') return 'already';
    // The topic as the listing saw it: one that moved since (or whose version is not the listed one) waits for a new listing.
    if ((version ?? row.version) !== row.version || !(await this.#idle(row.id))) return 'in_use';
    const at = this.deps.clock.now();
    const tag = newMark(at);
    const done = await this.deps.store.commit({
      request: {
        caller: 'asks',
        requestId: `archive-topic:${id}:v${row.version}`,
        digest: digestOf('archive-topic', id),
        result: '{}',
      },
      statements: [archiveTopic(row.id, at, cutoff, version ?? row.version), markVerifyPending(row.id, tag)],
      changes: [mark(row.id)],
    });
    if (!done.ok && done.error.kind === 'stale') return 'in_use';
    unwrap(done);
    this.deps.publish.changed({ ask: idText(row.id) });
    return (await this.#verify(row.id, tag)) === 'reopened' ? 'in_use' : 'archived';
  }

  /**
   * Something that may run on this topic changed (a task moved, reopened, was put on it, a watch started): a topic that is archived
   * AND has something running is open again (nothing was deleted). A topic that is open, one nothing runs on (a task that just
   * closed) and an id that is no topic are left alone. ONE rule wakes an archived topic from what runs on it: only a `busy` answer. An
   * answer that cannot be read (an owner restarting, upgrading or off) leaves it archived and marks it, so the reconcile pass re-reads it
   * and reopens it only if work is really there. What the owner of the thing calls after it stored the change, for the topic
   * the thing was on before and the one it is on now: it need not know which of them gained work.
   */
  async touch(ref: AskRef): Promise<void> {
    const id = numberOf(ref);
    const row = await this.deps.store.ask(id);
    if (row?.kind !== 'topic' || row.state !== 'archived') return;
    const seen = await this.#activity(id);
    if (seen === 'busy') await this.#wake(id);
    else if (seen === 'unknown') await this.#owe(id);
  }

  /** The activity read of an archived topic is owed: marked (the reconcile pass reads it again), never reopened. */
  async #owe(id: number): Promise<void> {
    const tag = newMark(this.deps.clock.now());
    unwrap(
      await this.deps.store.commit({
        request: {
          caller: 'asks',
          requestId: `owe-topic:${idText(id)}:${tag}`,
          digest: digestOf('owe-topic', idText(id)),
          result: '{}',
        },
        statements: [markVerifyPending(id, tag)],
        changes: [],
      }),
    );
  }

  /** Nothing runs on the topic (a count of zero from BOTH owners); an owner that cannot say is "still running". */
  async #idle(id: number): Promise<boolean> {
    return (await this.#activity(id)) === 'idle';
  }

  /** What runs on the topic: work, none, or unknown (an owner that is off or whose read failed). */
  async #activity(id: number): Promise<'busy' | 'idle' | 'unknown'> {
    const board = this.deps.activity('board');
    const loops = this.deps.activity('loops');
    if (board === 'unavailable' || loops === 'unavailable') return 'unknown';
    try {
      return (await board.runningOn(idText(id), await loops.active())) === 0 ? 'idle' : 'busy';
    } catch {
      return 'unknown';
    }
  }

  /**
   * The second activity read of an archive, and what follows from it: work attached meanwhile brings the topic back (`reopened`); none
   * clears THE MARK THIS READ WAS GIVEN (`archived`; a mark a concurrent touch wrote since stays for the next pass); an unreadable answer
   * leaves the topic archived and marked, never reopened (`unknown`).
   */
  async #verify(id: number, tag: string): Promise<'archived' | 'reopened' | 'unknown'> {
    const seen = await this.#activity(id);
    if (seen === 'busy') {
      await this.#wake(id);
      return 'reopened';
    }
    if (seen === 'unknown') return 'unknown';
    unwrap(
      await this.deps.store.commit({
        request: {
          caller: 'asks',
          requestId: `verify-topic:${idText(id)}:${tag}`,
          digest: digestOf('verify-topic', idText(id)),
          result: '{}',
        },
        statements: [clearVerifyMark(id, tag)],
        changes: [],
      }),
    );
    return 'archived';
  }

  /** Brings an archived topic back (one stamp per archive: the version it was archived at). */
  async #wake(id: number): Promise<void> {
    const row = await this.deps.store.ask(id);
    if (row?.kind !== 'topic' || row.state !== 'archived') return;
    const done = await this.deps.store.commit({
      request: {
        caller: 'asks',
        requestId: `wake-topic:${idText(id)}:v${row.version}`,
        digest: digestOf('wake-topic', idText(id)),
        result: '{}',
      },
      statements: [
        wakeTopic(id, this.deps.clock.now()),
        clearVerifyPending(id),
        insertMessage(id, 'daemon', 'Topic reopened: it still has work.', this.deps.clock.now()),
      ],
      changes: [mark(id)],
    });
    if (!done.ok && done.error.kind === 'stale') return;
    if (!unwrap(done).replayed) this.deps.publish.changed({ ask: idText(id) });
  }

  // ─── the machinery ──────────────────────────────────────────────────────────────────────────────────────────

  /** The topic an agenda is written on: one of the two objects, or an old item (which is a topic under its own id). */
  async #topicRow(ref: string): Promise<AskDb> {
    const row = await this.deps.store.ask(numberOf(ref));
    if (row === undefined || row.kind === 'agenda') throw new AskRefusedError(`${ref} is not a topic`, 'invalid');
    return row;
  }

  /** Refuses a write that would weigh more than one may once stored (nothing is committed that a read could not carry back). */
  #fits(write: ObjectWrite): void {
    const problem = sizeProblem(write, this.deps.clock.now());
    if (problem !== undefined) throw new AskRefusedError(problem, 'too_large');
  }

  /**
   * An ask's row and its document as of ONE moment: a write that lands between the two reads moves the row's version (an answer, a
   * rewrite and an archive all do), so the row is read again after the document and the pair is used only when its version and state
   * are still what they were. A pair a writer split is read again; one that keeps moving is refused `busy`, never combined.
   * `object` is undefined for an ask that is neither of the two objects (an old item).
   */
  async #snapshot(
    id: number,
    listing = false,
  ): Promise<
    | {
        readonly row: AskDb;
        readonly object: ObjectDb | undefined;
        /** What the row says of the version it replaced ({@link previousOf}). */
        readonly previous: ReturnType<typeof previousOf>;
        readonly listing: readonly (readonly unknown[])[] | undefined;
      }
    | undefined
  > {
    // The row, its document and (a topic read) the pages of its agendas are ONE read transaction on the worker: one moment.
    const [rows, objects, stamps, ...pages] = (await this.deps.store.together([
      planAskRow(id),
      planObject(id),
      planPreviousStamp(id),
      ...(listing ? listPlans(id) : []),
    ])) as [readonly AskDb[], readonly ObjectDb[], readonly unknown[], ...(readonly unknown[])[]];
    const row = rows[0];
    if (row === undefined) return undefined;
    const object = objects[0];
    if ((row.kind === 'topic' || row.kind === 'agenda') && object === undefined) throw noDocument(id);
    return { row, object, previous: previousOf(idText(id), stamps), listing: listing ? pages : undefined };
  }

  /** The stored Request of a create: who may set the place, and that its expiry, default and match fit the round (the pure rules are the contract's). */
  #requestOf(
    fields: NonNullable<AgendaCreate['request']>,
    who: Who,
    caller: string,
    waiting: string,
    action: AgendaAction,
  ): StoredRequest {
    const refused = raiserProblem(fields.place, who, caller);
    if (refused !== undefined) throw new AskForbiddenError(refused);
    const written = expiryOf(fields, who.raisedBy === 'agent' ? 'ferret' : 'part');
    if ('problem' in written) throw new AskRefusedError(written.problem, 'invalid');
    const problem = requestProblem({ ...fields, expiresAt: written.expiresAt }, action, this.deps.clock.now());
    if (problem !== undefined) throw new AskRefusedError(problem, 'invalid');
    // A ferret's own raise waits no longer than a day: a stale row of its own cannot hold a key for months.
    const expiresAt =
      who.raisedBy === 'agent' ? ferretExpiry(written.expiresAt, this.deps.clock.now()) : written.expiresAt;
    return { ...fields, expiresAt, waiting: [waiting] };
  }

  async #object(id: number): Promise<ObjectDb> {
    const found = await this.deps.store.one<ObjectDb>(planObject(id));
    if (found === undefined) throw noDocument(id);
    return found;
  }

  /** Runs a create once per `(by, requestId)`; a retry gets the first result. */
  async #created(
    by: string,
    requestId: string,
    digest: string,
    write: ObjectWrite,
    who: Who,
    options: CreateOptions = {},
  ): Promise<{ readonly id: AskId; readonly etag: string }> {
    const run = async (): Promise<{ id: AskId; etag: string }> =>
      (await this.#receipts.once(by, requestId, digest, async () => {
        const made = await this.#insert({ caller: by, requestId, digest }, write, who, options);
        if (made === undefined)
          throw new AskRefusedError(
            `${who.from ?? 'that ferret'} already has the most open asks it may (20): answer or close one first`,
            'full',
          );
        return made;
      })) as { id: AskId; etag: string };
    // A ferret's creates go one at a time, so two at once cannot both pass the near check before either is written.
    const near = options.near;
    if (near === undefined || options.queued === true) return await run();
    const byFerret = async () => await this.#creates.run(`ferret:${by}`, run);
    return near.scope === undefined ? await byFerret() : await this.#creates.run(`topic:${near.scope}`, byFerret);
  }

  /** The one INSERT of an object; `undefined` when a statement's guard refused it (the ferret's cap, or a key somebody took first). */
  async #insert(
    request: { readonly caller: string; readonly requestId: string; readonly digest: string },
    write: ObjectWrite,
    who: Who,
    options: CreateOptions,
  ): Promise<{ id: AskId; etag: string } | undefined> {
    const { store, clock } = this.deps;
    const seen = await store.seen(request.caller, request.requestId);
    if (seen !== undefined) {
      if (seen.digest !== request.digest) throw reused(request.requestId);
      return JSON.parse(seen.result) as { id: AskId; etag: string };
    }
    // After the replay: a lost response finds its own item, never refuses it.
    if (options.near !== undefined && options.near.reason === undefined) {
      const sentence = await options.near.sentence();
      if (sentence !== undefined) throw new AskRefusedError(sentence, 'invalid');
    }
    const id = await store.nextId();
    const result = { id: idText(id), etag: etagOf(idText(id), 1) };
    const at = clock.now();
    const statements: Statement[] = [
      ...insertObject({
        id,
        write,
        raiser: request.caller,
        ...who,
        at,
        ...(options.raiseKey === undefined ? {} : { raiseKey: options.raiseKey }),
      }),
      // The reason it is a new one is its first message, written with it.
      ...(options.near?.reason === undefined
        ? []
        : [
            insertMessage(
              id,
              request.caller,
              clipText(`Why this is a new item: ${options.near.reason}`, MAX_MESSAGE),
              at,
            ),
          ]),
      // The topic comes back in the same transaction (an archived one is open again), and a topic gone since is a refusal.
      ...(options.wake === undefined ? [] : [wakeTopic(options.wake, at)]),
    ];
    const done = await store.commit({
      request: { ...request, result: JSON.stringify(result) },
      statements,
      changes: [mark(id), ...(options.wake === undefined ? [] : [mark(options.wake)])],
    });
    if (!done.ok && done.error.kind === 'stale') {
      if (options.wake !== undefined && done.error.statement === statements.length - 1)
        throw new AskRefusedError(`${idText(options.wake)} is no longer an open topic: read it again`, 'stale');
      // Statement 0 is the insert (a ferret already holding 20 open asks); the raise key's own is a request somebody made first.
      return undefined;
    }
    const answer = unwrap(done);
    if (!answer.replayed) this.deps.publish.changed({ ask: result.id });
    return JSON.parse(answer.result) as { id: AskId; etag: string };
  }

  /**
   * A whole write of an existing object, once per request id, alone on its ask (the same queue its replies and `apply` wait in). A
   * document that says what the object already says is a no-op (no version, whatever its etag); otherwise the etag must be the current one.
   */
  async #replaced(
    by: string,
    requestId: string,
    digest: string,
    ref: AskRef,
    kind: 'topic' | 'agenda',
    etag: string,
    decide: (row: AskDb) => Promise<{
      readonly write: ObjectWrite;
      readonly reopen: boolean;
      readonly wake?: number | undefined;
      /** The page (without his ticks) differs from the stored one while the words may not: not a no-op. */
      readonly pageChanged?: boolean;
    }>,
  ): Promise<{ readonly etag: string; readonly changed: boolean }> {
    return (await this.#receipts.once(by, requestId, digest, async () => {
      return await this.deps.asks.exclusive(ref, async () => {
        const { store, clock } = this.deps;
        const seen = await store.seen(by, requestId);
        if (seen !== undefined) {
          if (seen.digest !== digest) throw reused(requestId);
          return JSON.parse(seen.result) as { etag: string; changed: boolean };
        }
        const row = await store.ask(numberOf(ref));
        if (row === undefined || row.kind !== kind) throw new AskNotFoundError(ref);
        const { write, reopen, wake, pageChanged } = await decide(row);
        const current = etagOf(idText(row.id), row.version);
        if (wordingOfObject(write) === row.wording && !reopen && pageChanged !== true)
          return { etag: current, changed: false };
        if (etag !== current)
          throw new AskRefusedError(
            `${ref} changed since you read it: read it again, then write the whole of it`,
            'stale',
          );
        this.#fits(write);
        const next = etagOf(idText(row.id), row.version + 1);
        const result = { etag: next, changed: true };
        const at = clock.now();
        const statements = [
          ...rewriteObject({ id: row.id, version: row.version, write, reopen, at }),
          ...(wake === undefined ? [] : [wakeTopic(wake, at)]),
        ];
        const done = await store.commit({
          request: { caller: by, requestId, digest, result: JSON.stringify(result) },
          statements,
          changes: [mark(row.id), ...(wake === undefined ? [] : [mark(wake)])],
        });
        if (!done.ok && done.error.kind === 'stale')
          throw new AskRefusedError(
            `${ref} changed while you wrote it: read it again, then write the whole of it`,
            'stale',
          );
        const answer = unwrap(done);
        if (!answer.replayed) this.deps.publish.changed({ ask: idText(row.id) });
        return JSON.parse(answer.result) as { etag: string; changed: boolean };
      });
    })) as { etag: string; changed: boolean };
  }

  /** A topic written whole onto an OLD item: its own patch (the item's one document), so its etag, its no-op and its refusals are the item's. */
  async #replacedExisting(
    caller: string,
    by: string,
    ref: AskRef,
    parsed: ReturnType<typeof TopicReplaceSchema.parse>,
    meta: RequestMeta,
  ): Promise<{ readonly etag: string; readonly changed: boolean }> {
    const current = await this.deps.asks.document(by, ref);
    if (current === undefined) throw new AskNotFoundError(ref);
    const made = existingPatch(current.document, parsed.topic, parsed.etag);
    if ('problem' in made) throw new AskRefusedError(made.problem, 'invalid');
    return await this.deps.asks.patch(caller, ref, made.document, meta, projectionOfTopic(parsed.topic));
  }
}

import type { ChangeMark, Statement } from '@ferretry/kernel/worker-db';
import {
  type AgendaCreate,
  AgendaCreateSchema,
  type AgendaRead,
  type AgendaReplace,
  AgendaReplaceSchema,
  type AgendaReplyInput,
  AgendaReplyInputSchema,
  type AgendaRound,
  type AgendaSummary,
  type AskId,
  AskForbiddenError,
  AskIdSchema,
  AskNotFoundError,
  AskRefusedError,
  type AskRef,
  InMemoryReceipts,
  type RequestMeta,
  RequestMetaSchema,
  type TopicActivitySource,
  type TopicBody,
  type TopicCreate,
  TopicCreateSchema,
  type TopicRead,
  type TopicReplace,
  TopicReplaceSchema,
  actorOf,
  answerOfReply,
  checkRaiseAuthority,
  digestOf,
  etagOf,
  isOwner,
  nextThread,
  replyProblem,
  requireOwnerOrRaiser,
  threadProblem,
} from '../../../contract/v2/index.ts';
import { readDocument } from '../document.ts';
import type { AsksService } from '../service.ts';
import { type AsksStorePort, unwrap } from '../store/ports.ts';
import { type AskDb, idNumber, idText, waitingOf } from '../store/rows.ts';
import { existingAgenda, existingTopic, existingTopicRead } from './existing.ts';
import {
  type ObjectDb,
  type ObjectWrite,
  archiveTopic,
  insertObject,
  planAgendasOf,
  planDueTopics,
  planObject,
  rewriteObject,
  wordingOfObject,
} from './statements.ts';

export interface TopicsServiceDeps {
  readonly store: AsksStorePort;
  /** The one asks service: answers, snoozes and the per-ask reads are ITS (exactly once, the raiser's `apply`, the feed). */
  readonly asks: Pick<AsksService, 'answer' | 'snooze' | 'find'>;
  readonly clock: { now(): string };
  readonly publish: { changed(payload: { readonly ask: AskId }): void };
  /** What still runs on a topic, from each owner (`topic.activity`); a key nobody provides is `'unavailable'`. */
  readonly activity: (key: 'board') => TopicActivitySource | 'unavailable';
}

/** The words of a request id reused for another request. */
const reused = (requestId: string): AskRefusedError =>
  new AskRefusedError(`request ${requestId} was already used for a different request`, 'request_id_reused');

/** How many agendas one topic read lists. */
const AGENDAS_LISTED = 50;
const mark = (id: number): ChangeMark => ({ entity: 'ask', id: idText(id), tombstone: false });

const numberOf = (ref: string): number => {
  const parsed = AskIdSchema.safeParse(ref);
  if (!parsed.success) throw new AskNotFoundError(ref);
  return idNumber(parsed.data);
};

type Who = { readonly raisedBy: 'human' | 'agent' | 'daemon'; readonly from?: string };
/** Who a write is by: the owner, a ferret a transport carried (its own agenda), or a plugin as itself. */
const whoOf = (by: string, caller: string): Who =>
  isOwner(by) ? { raisedBy: 'human' } : by !== caller ? { raisedBy: 'agent', from: by } : { raisedBy: 'daemon' };

interface StoredAgenda {
  readonly whereWeAre: string;
  readonly rounds: readonly AgendaRound[];
  readonly links: AgendaRead['agenda']['links'];
}

/**
 * The TOPIC and AGENDA objects over the asks store (Work wiring E7a). Both are asks (so `^A12` and an `AskRef` hold) written WHOLE:
 * the caller sends the whole document with the etag it read, there is no append. Exactly once per request id as every write.
 * An answer is the asks service's own (the exactly-once path); this adds the check that the reply fits the round it answers.
 */
export class TopicsService {
  readonly #receipts = new InMemoryReceipts<unknown>();

  constructor(private readonly deps: TopicsServiceDeps) {}

  // ─── writes ─────────────────────────────────────────────────────────────────────────────────────────────────

  /** Creates a topic. A one-off request that belongs to no work gets its own small topic here, pruned like any other. */
  async createTopic(
    caller: string,
    input: TopicCreate,
    meta: RequestMeta,
  ): Promise<{ readonly id: AskId; readonly etag: string }> {
    const parsed = TopicCreateSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'raise');
    const who = whoOf(by, caller);
    checkRaiseAuthority(who, by, caller);
    const write: ObjectWrite = {
      kind: 'topic',
      title: parsed.topic.title,
      premise: parsed.topic.premise,
      context: parsed.topic.context,
      document: { tabs: parsed.topic.tabs },
      topicId: null,
      urgency: parsed.urgency,
    };
    return await this.#created(by, requestId, digestOf('topic.create', parsed), write, who);
  }

  /** Creates an agenda on a topic: the topic must exist and be open, and the writer is the owner, the topic's lead or the topic's own raiser. */
  async createAgenda(
    caller: string,
    input: AgendaCreate,
    meta: RequestMeta,
  ): Promise<{ readonly id: AskId; readonly etag: string }> {
    const parsed = AgendaCreateSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'raise');
    const who = whoOf(by, caller);
    checkRaiseAuthority(who, by, caller);
    const topic = await this.#topicRow(parsed.agenda.topic);
    if (topic.state === 'archived')
      throw new AskRefusedError(
        `${parsed.agenda.topic} is archived: write the topic again to bring it back, then add the agenda`,
        'archived',
      );
    const mayWrite = isOwner(by) || topic.raiser === by || topic.from_ferret === by;
    if (!mayWrite) throw new AskForbiddenError(`"${by}" is neither the owner nor the lead of ${parsed.agenda.topic}`);
    const { agenda } = parsed;
    const write: ObjectWrite = {
      kind: 'agenda',
      title: agenda.title,
      premise: agenda.premise,
      context: agenda.context,
      document: { whereWeAre: agenda.whereWeAre, rounds: agenda.rounds, links: agenda.links },
      topicId: topic.id,
      urgency: parsed.urgency,
    };
    return await this.#created(by, requestId, digestOf('agenda.create', parsed), write, who);
  }

  async replaceTopic(
    caller: string,
    ref: AskRef,
    input: TopicReplace,
    meta: RequestMeta,
  ): Promise<{ readonly etag: string; readonly changed: boolean }> {
    const parsed = TopicReplaceSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'patch');
    return await this.#replaced(
      by,
      requestId,
      digestOf('topic.replace', [ref, parsed]),
      ref,
      'topic',
      parsed.etag,
      async row => {
        requireOwnerOrRaiser(by, row.raiser);
        const write: ObjectWrite = {
          kind: 'topic',
          title: parsed.topic.title,
          premise: parsed.topic.premise,
          context: parsed.topic.context,
          document: { tabs: parsed.topic.tabs },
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
        if (object.topic_id === null || idText(object.topic_id) !== parsed.agenda.topic)
          throw new AskRefusedError('the topic of an agenda cannot change', 'invalid');
        const stored = JSON.parse(object.body_json) as StoredAgenda;
        const answered = row.state === 'answered';
        const problem = threadProblem(stored.rounds, answered, parsed.agenda.rounds);
        if (problem !== undefined) throw new AskRefusedError(problem, 'invalid');
        const movesOn = answered && parsed.agenda.rounds.length > stored.rounds.length;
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
        return { write, reopen: movesOn };
      },
    );
  }

  /**
   * The owner's (or a lead's) reply to the CURRENT round. It must fit the round's action, and the etag must be the one the
   * agenda was read at, so a reply to a round the writer has since rewritten is refused. The answer itself is the asks service's.
   */
  async answerAgenda(caller: string, ref: AskRef, input: AgendaReplyInput, meta: RequestMeta): Promise<void> {
    const parsed = AgendaReplyInputSchema.parse(input);
    const number = numberOf(ref);
    const row = await this.deps.store.ask(number);
    if (row === undefined || row.kind !== 'agenda') throw new AskNotFoundError(ref);
    const version = Number(parsed.etag.slice(parsed.etag.indexOf('.v') + 2));
    // A closed agenda is left to the asks service, which replays a retry of the answer that closed it and refuses any other.
    if (row.state === 'open') {
      if (parsed.etag !== etagOf(idText(row.id), row.version))
        throw new AskRefusedError('the agenda changed since you read it: read it again, then reply', 'ask_changed');
      const stored = JSON.parse((await this.#object(row.id)).body_json) as StoredAgenda;
      const problem = replyProblem((stored.rounds.at(-1) as AgendaRound).action, parsed.reply);
      if (problem !== undefined) throw new AskRefusedError(problem, 'invalid');
    }
    if (parsed.reply.type === 'later') await this.deps.asks.snooze(caller, ref, { until: parsed.reply.until }, meta);
    else await this.deps.asks.answer(caller, ref, answerOfReply(parsed.reply, version), meta);
  }

  // ─── reads ──────────────────────────────────────────────────────────────────────────────────────────────────

  /** A topic: its words and tabs, and the agendas on it ("open agendas on top"). An old agenda item reads as a topic too. */
  async readTopic(ref: AskRef, options: { readonly existing: boolean }): Promise<TopicRead | undefined> {
    const row = await this.deps.store.ask(numberOf(ref));
    if (row === undefined) return undefined;
    if (row.kind !== 'topic') {
      if (!options.existing || row.kind === 'agenda') return undefined;
      return existingTopicRead(row, existingTopic(row, (await readDocument(this.deps.store, row)).document));
    }
    const object = await this.#object(row.id);
    const stored = JSON.parse(object.body_json) as { tabs: TopicBody['tabs'] };
    return {
      id: idText(row.id),
      etag: etagOf(idText(row.id), row.version),
      state: row.state === 'archived' ? 'archived' : 'open',
      ...(row.from_ferret === null ? {} : { lead: row.from_ferret }),
      topic: { title: row.title, premise: row.why, context: row.context ?? '', tabs: stored.tabs },
      agendas: await this.agendasOf(row.id, undefined),
    };
  }

  /** An agenda: its words, thread and links, and the current action. An old ask reads as an agenda too (its own topic). */
  async readAgenda(ref: AskRef, options: { readonly existing: boolean }): Promise<AgendaRead | undefined> {
    const row = await this.deps.store.ask(numberOf(ref));
    if (row === undefined) return undefined;
    if (row.kind !== 'agenda') return options.existing && row.kind !== 'topic' ? existingAgenda(row) : undefined;
    const object = await this.#object(row.id);
    const stored = JSON.parse(object.body_json) as StoredAgenda;
    const rounds = stored.rounds.map(
      (round, index): AgendaRound =>
        index === stored.rounds.length - 1 &&
        row.state === 'answered' &&
        row.answer_json !== null &&
        round.reply === undefined
          ? {
              ...round,
              reply: {
                at: row.closed_at as never,
                by: row.answered_by ?? 'owner',
                answer: JSON.parse(row.answer_json) as never,
              },
            }
          : round,
    );
    const topic = idText(object.topic_id as number);
    return {
      id: idText(row.id),
      etag: etagOf(idText(row.id), row.version),
      state: row.state,
      waiting: waitingOf(row, this.deps.clock.now()),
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
      action: (rounds.at(-1) as AgendaRound).action,
    };
  }

  /** The agendas on a topic, newest first, optionally one state (`open`). */
  async agendasOf(topic: number, state: string | undefined): Promise<readonly AgendaSummary[]> {
    const rows = await this.deps.store.rows<{
      id: number;
      title: string;
      state: string;
      waiting: string;
      urgency: number;
      raised_at: string;
      snoozed_until: string | null;
      body_json: string;
    }>(planAgendasOf(topic, state, AGENDAS_LISTED));
    return rows.map(row => ({
      id: idText(row.id),
      title: row.title,
      state: row.state,
      waiting: waitingOf(
        { state: row.state as never, waiting: row.waiting as never, snoozed_until: row.snoozed_until },
        this.deps.clock.now(),
      ),
      action: ((JSON.parse(row.body_json) as StoredAgenda).rounds.at(-1) as AgendaRound).action.type,
      urgency: row.urgency,
      at: row.raised_at,
    }));
  }

  /** The agendas of one topic, by its id. */
  async agendas(topic: AskRef, state: string | undefined): Promise<readonly AgendaSummary[]> {
    return await this.agendasOf(numberOf(topic), state);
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
  async dueTopics(cutoff: string, limit: number): Promise<readonly { readonly id: string; readonly at: string }[]> {
    const rows = await this.deps.store.rows<{ id: number; due: string }>(planDueTopics(cutoff, limit));
    return rows.map(row => ({ id: idText(row.id), at: row.due }));
  }

  async isTopic(id: string): Promise<boolean> {
    const parsed = AskIdSchema.safeParse(id);
    return parsed.success && (await this.deps.store.ask(idNumber(parsed.data)))?.kind === 'topic';
  }

  /**
   * Archives ONE topic, only when nothing runs on it. The board is asked at this moment (a count, never a cache; the watch
   * store joins in E12): a board that cannot answer keeps the topic. The write itself refuses a
   * topic that gained an open agenda meanwhile.
   */
  async archiveTopic(id: string): Promise<'archived' | 'already' | 'gone' | 'in_use'> {
    const parsed = AskIdSchema.safeParse(id);
    const row = parsed.success ? await this.deps.store.ask(idNumber(parsed.data)) : undefined;
    if (row === undefined || row.kind !== 'topic') return 'gone';
    if (row.state === 'archived') return 'already';
    const board = this.deps.activity('board');
    if (board === 'unavailable') return 'in_use';
    const topic = { ferret: row.from_ferret ?? '', id: idText(row.id) };
    // A count that cannot be had is "still running": the topic stays until the board can say.
    const running = row.from_ferret === null ? 0 : await board.runningOn(topic).catch(() => undefined);
    if (running === undefined || running > 0) return 'in_use';
    const done = await this.deps.store.commit({
      request: {
        caller: 'asks',
        requestId: `archive-topic:${id}:v${row.version}`,
        digest: digestOf('archive-topic', id),
        result: '{}',
      },
      statements: [archiveTopic(row.id, this.deps.clock.now())],
      changes: [mark(row.id)],
    });
    if (!done.ok && done.error.kind === 'stale') return 'in_use';
    unwrap(done);
    this.deps.publish.changed({ ask: idText(row.id) });
    return 'archived';
  }

  // ─── the machinery ──────────────────────────────────────────────────────────────────────────────────────────

  async #topicRow(ref: string): Promise<AskDb> {
    const row = await this.deps.store.ask(numberOf(ref));
    if (row === undefined || row.kind !== 'topic') throw new AskRefusedError(`${ref} is not a topic`, 'invalid');
    return row;
  }

  async #object(id: number): Promise<ObjectDb> {
    const found = await this.deps.store.one<ObjectDb>(planObject(id));
    if (found === undefined)
      throw new AskRefusedError(`ask A${id} has no document: it is not one of the two objects`, 'invalid');
    return found;
  }

  /** Runs a create once per `(by, requestId)`; a retry gets the first result. */
  async #created(
    by: string,
    requestId: string,
    digest: string,
    write: ObjectWrite,
    who: Who,
  ): Promise<{ readonly id: AskId; readonly etag: string }> {
    return (await this.#receipts.once(by, requestId, digest, async () => {
      const made = await this.#insert({ caller: by, requestId, digest }, write, who);
      if (made === undefined)
        throw new AskRefusedError(
          `${who.from ?? 'that ferret'} already has the most open asks it may (20): answer or close one first`,
          'full',
        );
      return made;
    })) as { id: AskId; etag: string };
  }

  /** The one INSERT of an object; `undefined` when a statement's guard refused it (the ferret's cap, or a key somebody took first). */
  async #insert(
    request: { readonly caller: string; readonly requestId: string; readonly digest: string },
    write: ObjectWrite,
    who: Who,
  ): Promise<{ id: AskId; etag: string } | undefined> {
    const { store, clock } = this.deps;
    const seen = await store.seen(request.caller, request.requestId);
    if (seen !== undefined) {
      if (seen.digest !== request.digest) throw reused(request.requestId);
      return JSON.parse(seen.result) as { id: AskId; etag: string };
    }
    const id = await store.nextId();
    const result = { id: idText(id), etag: etagOf(idText(id), 1) };
    const statements: Statement[] = insertObject({ id, write, raiser: request.caller, ...who, at: clock.now() });
    const done = await store.commit({
      request: { ...request, result: JSON.stringify(result) },
      statements,
      changes: [mark(id)],
    });
    if (!done.ok && done.error.kind === 'stale') return undefined;
    const answer = unwrap(done);
    if (!answer.replayed) this.deps.publish.changed({ ask: result.id });
    return JSON.parse(answer.result) as { id: AskId; etag: string };
  }

  /**
   * A whole write of an existing object, once per request id. A document that says what the object already says is a no-op
   * (no version, whatever its etag); otherwise the etag must be the current one.
   */
  async #replaced(
    by: string,
    requestId: string,
    digest: string,
    ref: AskRef,
    kind: 'topic' | 'agenda',
    etag: string,
    decide: (row: AskDb) => Promise<{ readonly write: ObjectWrite; readonly reopen: boolean }>,
  ): Promise<{ readonly etag: string; readonly changed: boolean }> {
    return (await this.#receipts.once(by, requestId, digest, async () => {
      const { store, clock } = this.deps;
      const seen = await store.seen(by, requestId);
      if (seen !== undefined) {
        if (seen.digest !== digest) throw reused(requestId);
        return JSON.parse(seen.result) as { etag: string; changed: boolean };
      }
      const row = await store.ask(numberOf(ref));
      if (row === undefined || row.kind !== kind) throw new AskNotFoundError(ref);
      const { write, reopen } = await decide(row);
      const current = etagOf(idText(row.id), row.version);
      if (wordingOfObject(write) === row.wording && !reopen) return { etag: current, changed: false };
      if (etag !== current)
        throw new AskRefusedError(
          `${ref} changed since you read it: read it again, then write the whole of it`,
          'stale',
        );
      const next = etagOf(idText(row.id), row.version + 1);
      const result = { etag: next, changed: true };
      const done = await store.commit({
        request: { caller: by, requestId, digest, result: JSON.stringify(result) },
        statements: rewriteObject({ id: row.id, version: row.version, write, reopen, at: clock.now() }),
        changes: [mark(row.id)],
      });
      if (!done.ok && done.error.kind === 'stale')
        throw new AskRefusedError(
          `${ref} changed while you wrote it: read it again, then write the whole of it`,
          'stale',
        );
      const answer = unwrap(done);
      if (!answer.replayed) this.deps.publish.changed({ ask: idText(row.id) });
      return JSON.parse(answer.result) as { etag: string; changed: boolean };
    })) as { etag: string; changed: boolean };
  }
}

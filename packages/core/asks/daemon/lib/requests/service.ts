import { createHash } from 'node:crypto';
import type { Instant } from '@ferretry/std';
import type { ChangeMark, Statement } from '@ferretry/kernel/worker-db';
import {
  type AgendaCreate,
  AgendaCreateSchema,
  type AskId,
  AskForbiddenError,
  type AskLineage,
  AskNotFoundError,
  AskRefusedError,
  type AskRef,
  type EndReason,
  EndReasonSchema,
  type FerretRequests,
  MOST_FERRET_REQUESTS,
  type RequestEnds,
  MAX_WAITING,
  daemonMayJoin,
  type Promote,
  PromoteSchema,
  type RequestMeta,
  RequestMetaSchema,
  type RequestRaise,
  type RequestRaised,
  RequestRaiseSchema,
  type RequestRaiseInput,
  type RequestEnded,
  type RequestSummary,
  type StoredRequest,
  StoredRequestSchema,
  currentAction,
  expiryOf,
  ferretExpiry,
  actorOf,
  digestOf,
  expiryAnswer,
  isYes,
  pushVerdict,
  raiserProblem,
  requestMark,
  requestProblem,
  requireOwnerOrRaiser,
  SHARED_KEY_PROMOTION,
  sharedProblemKey,
  deliveryText,
} from '../../../contract/v2/index.ts';
import type { AsksService } from '../service.ts';
import { type AsksStorePort, unwrap } from '../store/ports.ts';
import { planAskRow } from '../store/queries.ts';
import { type AskDb, idNumber, idText } from '../store/rows.ts';
import { insertAct, insertMessage, moveAsk } from '../store/statements.ts';
import { pendingRefusal } from '../agenda-answers.ts';
import { ferretRequestsRead, shownRead } from '../hung/reads.ts';
import { type FerretRequestDb, planFerretRequests, planRequestEnds, type ShownDb } from '../hung/statements.ts';
import { type TopicsService, whoOf } from '../topics/service.ts';
import { NAME_THE_AGENDAS_TOPIC, requireNoneAllowed, topicOf } from '../topics/no-topic.ts';
import { type ObjectDb, planObject } from '../topics/statements.ts';
import {
  planDueRequests,
  planEndedOpenRequests,
  planStuckNeverRequests,
  planStuckRequests,
  planKeyed,
  type KeyedScope,
  planLastPush,
  planOpenRequests,
  setRequest,
  stampExpired,
  stampPush,
  type KeyedDb,
} from './statements.ts';

export interface RequestsServiceDeps {
  readonly store: AsksStorePort;
  readonly topics: Pick<TopicsService, 'createAgenda' | 'topicsOff'>;
  /** The asks service's own queue (one act at a time per ask) and its `close`: the exactly-once path a Request ends by. */
  readonly asks: Pick<AsksService, 'exclusive' | 'settleOverdue'>;
  readonly lineage: AskLineage;
  readonly clock: { now(): string };
  readonly publish: {
    changed(payload: { readonly ask: AskId }): void;
    answered(payload: { readonly ask: AskId; readonly answerId: string; readonly raiser: string }): void;
  };
}

/** The most expired Requests one sweep applies (the next sweep takes the rest). */
const SWEEP_CHUNK = 200;
/** The most raisers whose stuck rounds one sweep tries to free (one row each). */
const STUCK_CHUNK = 10;
/** The most Requests one list reads. */
const LISTED = 200;
/** How many of the newest Requests (of every ferret) a lead's read of its helpers looks through. */
const HELPER_CANDIDATES = 200;
/** The caller the daemon's own acts are recorded under (never the owner's). */
const SELF = 'asks';

const reused = (requestId: string): AskRefusedError =>
  new AskRefusedError(`request ${requestId} was already used for a different request`, 'request_id_reused');

const mark = (id: number): ChangeMark => ({ entity: 'ask', id: idText(id), tombstone: false });

/** The answer id of an expiry: one per agenda, however often the sweep runs. */
const expiryAnswerId = (ref: string): string =>
  `an_${createHash('sha256').update(`expiry\u0000${ref}`).digest('hex').slice(0, 24)}`;

const storedOf = (json: string): StoredRequest => StoredRequestSchema.parse(JSON.parse(json));

/** Whether the row is a Request by the one table (`request-rows.ts`): the program raised it, whatever a ferret wrote. */
const isRequestRow = (row: AskDb): boolean =>
  requestMark({ type: row.kind, raisedBy: row.raised_by, raiser: row.raiser, raiseKey: row.raise_key }) === 'own';

/**
 * REQUESTS over the asks store (Work wiring E24): the lifecycle of an agenda that carries the request fields.
 *
 * - **One per problem**: a raise with the key an open Request holds JOINS it (the waiting ferret is added, the same id comes back).
 *   Everything that makes or joins one runs in ONE queue per key, so two raises of a problem never both create.
 * - **Expiry** applies the default exactly once, in the ask's own queue, in ONE transaction (the act in the answers feed, the move to the
 *   Inbox, the mark that says it happened): the sweep is the asks job that already wakes snoozes, and a crash leaves it all or nothing.
 * - **A ferret's raise lands in the Inbox**; its lead may promote it once. A Request ends itself when its cause does.
 *
 * The rules (which defaults exist, who may raise, the match, the push cap) are the contract's and are only CALLED here.
 */
export class RequestsService {
  /** The tail of each problem key's queue: what makes or joins a Request for that key waits its turn (one process, one writer). */
  readonly #keys = new Map<string, Promise<unknown>>();

  /** Nothing an older build ended is left open (see {@link #closeEnded}). */
  #endedClosed = false;

  constructor(private readonly deps: RequestsServiceDeps) {}

  // ─── raising ────────────────────────────────────────────────────────────────────────────────────────────────

  /**
   * Creates an agenda; when it carries a Request whose problem an open Request already holds, joins that one instead (`joined`), adding
   * `waiter` (default: who wrote it). A yes already given covers the late joiner while the Request is unexpired (`covered`).
   */
  async create(
    caller: string,
    input: AgendaCreate,
    meta: RequestMeta,
    raiseKey?: string,
    options: { readonly near?: boolean } = {},
  ): Promise<RequestRaised | { readonly id: AskId; readonly etag: string }> {
    const parsed = AgendaCreateSchema.parse(input);
    if (parsed.request === undefined)
      return await this.deps.topics.createAgenda(caller, parsed, meta, raiseKey, undefined, options);
    return await this.#keyed(parsed.request.problemKey, () => this.#createLocked(caller, parsed, meta, raiseKey));
  }

  /** What a fixed daemon part raises: the agenda and its Request fields in one call, on its topic or a small one of its own (on none while topics are off). */
  async raise(caller: string, input: RequestRaiseInput, meta: RequestMeta): Promise<RequestRaised> {
    const parsed = RequestRaiseSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const refused = raiserProblem(parsed.request.place, { raisedBy: 'daemon' }, caller);
    if (refused !== undefined) throw new AskForbiddenError(refused);
    // Refused before a topic is made for it.
    const written = expiryOf(parsed.request, 'part');
    if ('problem' in written) throw new AskRefusedError(written.problem, 'invalid');
    // A retry of a raise that already succeeded answers from its stamp, whatever the clock says now: the stored result is the answer, and
    // the expiry it was judged by is spent. Only a NEW raise meets the round and expiry rules a new Request meets, before a topic is made
    // or a Request joined.
    const receipt = await this.deps.store.seen(actorOf(caller, meta.by, 'raise'), requestId);
    const unfit =
      receipt === undefined
        ? requestProblem(
            { ...parsed.request, expiresAt: written.expiresAt },
            parsed.round.action,
            this.deps.clock.now(),
          )
        : undefined;
    if (unfit !== undefined) throw new AskRefusedError(unfit, 'invalid');
    return await this.#keyed(parsed.request.problemKey, async () => {
      const topic = parsed.topic ?? (await this.#topicFor(parsed, receipt?.result));
      const agenda = this.#agendaOf(parsed, topic);
      return (await this.#createLocked(caller, agenda, meta, parsed.raiseKey, parsed.waiting)) as RequestRaised;
    });
  }

  /**
   * The topic a raise that names none lands on: NONE, a Request makes no topic. Only one made by an older build, or while its raiser named a
   * topic, has one: a repeat of its raise lands where that Request is, because the topic is part of the words a repeat is compared by.
   */
  async #topicFor(raise: RequestRaise, stamped: string | undefined): Promise<AskId | undefined> {
    const found =
      (stamped === undefined ? undefined : await this.#stampedRequest(stamped)) ??
      (await this.#joinable(raise.request.problemKey, 'part'));
    return found === undefined ? undefined : topicOf(found);
  }

  /** The Request a stamped raise answered with, as it is stored: `undefined` when it names none, or it is gone. */
  async #stampedRequest(result: string): Promise<ObjectDb | undefined> {
    const { id } = JSON.parse(result) as Partial<RequestRaised>;
    return id === undefined ? undefined : await this.deps.store.one<ObjectDb>(planObject(idNumber(id)));
  }

  #agendaOf(raise: RequestRaise, topic: AskId | undefined): AgendaCreate {
    return AgendaCreateSchema.parse({
      agenda: {
        title: raise.title,
        ...(topic === undefined ? {} : { topic }),
        premise: raise.premise,
        context: raise.context,
        whereWeAre: raise.premise,
        rounds: [raise.round],
      },
      urgency: raise.urgency,
      request: raise.request,
    });
  }

  async #createLocked(
    caller: string,
    parsed: AgendaCreate,
    meta: RequestMeta,
    raiseKey?: string,
    waiter?: string,
  ): Promise<RequestRaised> {
    const request = parsed.request as NonNullable<AgendaCreate['request']>;
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'raise');
    const digest = digestOf('agenda.create', parsed);
    // A retry of a create or a join answers from the first one's stamp (the digest is the same for both), whatever the clock says now:
    // what it was judged by (the expiry it named) is spent, so the stored result is checked BEFORE anything that reads the time.
    const seen = await this.deps.store.seen(by, requestId);
    if (seen !== undefined) {
      if (seen.digest !== digest) throw reused(requestId);
      return replayed(JSON.parse(seen.result) as Partial<RequestRaised>);
    }
    // Who may set the place is decided BEFORE a join too: a ferret cannot reach a Request by naming a problem that already has one.
    const who = whoOf(by, caller);
    const refused = raiserProblem(request.place, who, caller);
    if (refused !== undefined) throw new AskForbiddenError(refused);
    // A raise a new Request would be refused for (no topic named while topics are on) joins none either.
    if (parsed.agenda.topic === undefined)
      requireNoneAllowed(this.deps.topics.topicsOff(), who, NAME_THE_AGENDAS_TOPIC);
    // How the expiry is spelled is decided BEFORE a join too: a raise that would be refused as a new Request never adds a waiter to one.
    const written = expiryOf(request, who.raisedBy === 'agent' ? 'ferret' : 'part');
    if ('problem' in written) throw new AskRefusedError(written.problem, 'invalid');
    // The normalised Request meets the same round and expiry rules a NEW one does (the first round's action), so a raise that would
    // be refused as a new Request is never accepted as a join of an existing one.
    const unfit = requestProblem(
      { ...request, expiresAt: written.expiresAt },
      currentAction(parsed.agenda.rounds),
      this.deps.clock.now(),
    );
    if (unfit !== undefined) throw new AskRefusedError(unfit, 'invalid');
    const found = await this.#joinable(request.problemKey, who.raisedBy === 'agent' ? 'any' : 'part', who);
    if (found === undefined) {
      const made = await this.deps.topics.createAgenda(caller, parsed, meta, raiseKey, waiter);
      return { ...made, joined: false, covered: false };
    }
    return await this.#join(by, requestId, digest, found, waiter ?? by);
  }

  /**
   * The Request a raise of this problem would join: the OLDEST live agenda that holds the key (open or answered, default not applied, not
   * ended, not past its expiry) that the joiner may join; a row it may not join is SKIPPED, never the end of the search.
   * - A ferret (`any`) joins only a Request it is party to (its raiser, a waiting ferret, or in the lineage of one), or, on a key shared by
   *   design (a sign-in), the row a daemon part raised: never ANOTHER ferret's row, so each ferret's sign-in raise lands in its own row.
   * - A daemon part (and the owner's own path, `part`) joins ONLY a row a daemon part raised (`daemonMayJoin`): a ferret's raise, promoted or
   *   not, never shares a yes with a part. The query itself keeps only those rows, so older ferret rows cannot crowd a part's own out.
   * - A promotion (`holder`, no `who`) looks for a row that already holds the key in the owner's Requests: a part's, or another promotion.
   */
  async #joinable(problemKey: string, scope: KeyedScope, who?: ReturnType<typeof whoOf>): Promise<KeyedDb | undefined> {
    const rows = await this.deps.store.rows<KeyedDb>(planKeyed(problemKey, this.deps.clock.now(), scope));
    for (const row of rows) {
      if (row.request_json === null) continue;
      if (
        scope === 'any'
          ? await this.#mayJoin(who as ReturnType<typeof whoOf>, problemKey, row)
          : scope === 'holder' || daemonMayJoin(row.from_ferret)
      )
        return row;
    }
    return undefined;
  }

  async #mayJoin(who: ReturnType<typeof whoOf>, problemKey: string, row: KeyedDb): Promise<boolean> {
    if (sharedProblemKey(problemKey) && daemonMayJoin(row.from_ferret)) return true;
    const ferret = who.from ?? '';
    const parties = [row.from_ferret, ...storedOf(row.request_json as string).waiting].filter(
      (party): party is string => party !== null,
    );
    for (const party of parties)
      if (
        party === ferret ||
        (await this.deps.lineage.isLeadOf(ferret, party)) ||
        (await this.deps.lineage.isLeadOf(party, ferret))
      )
        return true;
    return false;
  }

  async #join(by: string, requestId: string, digest: string, found: KeyedDb, waiter: string): Promise<RequestRaised> {
    const stored = storedOf(found.request_json as string);
    const waiting =
      stored.waiting.includes(waiter) || stored.waiting.length >= MAX_WAITING
        ? stored.waiting
        : [...stored.waiting, waiter];
    // A join never changes where the Request is (a part never joins a ferret's Inbox raise, so there is nothing to lift).
    const result: RequestRaised = {
      id: idText(found.ask_id),
      etag: `${idText(found.ask_id)}.v${found.version}`,
      joined: true,
      // Only the owner's yes covers a late joiner: an answer that refused, got-it, a form or any other option does not.
      covered:
        found.state === 'answered' &&
        isYes(stored, found.answer_json === null ? undefined : (JSON.parse(found.answer_json) as { effect: string })),
    };
    const done = await this.deps.store.commit({
      request: { caller: by, requestId, digest, result: JSON.stringify(result) },
      statements: [setRequest(found.ask_id, found.request_json as string, { ...stored, waiting })],
      changes: [mark(found.ask_id)],
    });
    // Somebody moved the Request between the read and the write (an expiry, a promotion): the raise is read again, never lost.
    if (!done.ok && done.error.kind === 'stale')
      throw new AskRefusedError('that Request changed while you joined it: raise it again', 'stale');
    if (!unwrap(done).replayed) this.deps.publish.changed({ ask: result.id });
    return result;
  }

  // ─── promotion and ending ───────────────────────────────────────────────────────────────────────────────────

  /** A lead promotes its sub-ferret's raise to a Request, ONCE per agenda; the daemon raises it, naming the lead. */
  async promote(caller: string, ref: AskRef, input: Promote, meta: RequestMeta): Promise<{ readonly etag: string }> {
    const parsed = PromoteSchema.parse(input);
    const { requestId } = RequestMetaSchema.parse(meta);
    const by = actorOf(caller, meta.by, 'patch');
    const digest = digestOf('request.promote', [ref, parsed]);
    const row = await this.deps.store.one<{ kind: string; from_ferret: string | null }>(planAskRow(idNumber(ref)));
    if (row === undefined || row.kind !== 'agenda') throw new AskNotFoundError(ref);
    if (row.from_ferret === null || !(await this.deps.lineage.isLeadOf(by, row.from_ferret)))
      throw new AskForbiddenError(`only the lead of the ferret that raised ${ref} may promote it`);
    // Only the logins part raises a sign-in: a promotion cannot put a ferret's row on a key shared by design.
    if (sharedProblemKey(parsed.request.problemKey)) throw new AskRefusedError(SHARED_KEY_PROMOTION, 'invalid');
    return await this.#keyed(parsed.request.problemKey, () =>
      this.deps.asks.exclusive(ref, async () => {
        const seen = await this.deps.store.seen(by, requestId);
        if (seen !== undefined) {
          if (seen.digest !== digest) throw reused(requestId);
          return JSON.parse(seen.result) as { etag: string };
        }
        const fresh = await this.deps.store.ask(idNumber(ref));
        if (fresh === undefined || fresh.state !== 'open')
          throw new AskRefusedError(`${ref} is not open: there is nothing to promote`, 'closed');
        const object = (await this.deps.store.one<ObjectDb>(planObject(fresh.id))) as ObjectDb;
        // An expired Request has had its default; a promotion would make one that never expires and is never pushed.
        if (object.expired_at !== null)
          throw new AskRefusedError(`${ref} expired: its default was already applied: raise it again`, 'closed');
        const before = object.request_json === null ? undefined : storedOf(object.request_json);
        if (before?.promotedBy !== undefined || before?.place === 'request')
          throw new AskRefusedError(`${ref} was already promoted: a lead promotes an agenda once`, 'invalid');
        const holder = await this.#joinable(parsed.request.problemKey, 'holder');
        if (holder !== undefined && holder.ask_id !== fresh.id)
          throw new AskRefusedError(
            `${idText(holder.ask_id)} already holds that problem: raise it to join it`,
            'invalid',
          );
        const action = (JSON.parse(object.body_json) as { rounds: readonly { action: never }[] }).rounds.at(-1)
          ?.action as never;
        const written = expiryOf({ ...parsed.request, place: 'request' }, 'ferret');
        if ('problem' in written) throw new AskRefusedError(written.problem, 'invalid');
        const asked = { ...parsed.request, place: 'request' as const, expiresAt: written.expiresAt };
        const problem = requestProblem(asked, action, this.deps.clock.now());
        if (problem !== undefined) throw new AskRefusedError(problem, 'invalid');
        // A lead is a ferret: what it promotes waits no longer than a ferret's own raise may.
        const fields = { ...asked, expiresAt: ferretExpiry(asked.expiresAt, this.deps.clock.now()) };
        const next: StoredRequest = {
          ...fields,
          waiting: before?.waiting ?? [row.from_ferret as string],
          promotedBy: by,
        };
        const etag = `${ref}.v${fresh.version + 1}`;
        const done = await this.deps.store.commit({
          request: { caller: by, requestId, digest, result: JSON.stringify({ etag }) },
          statements: [
            setRequest(fresh.id, object.request_json, next),
            {
              sql: "UPDATE asks SET version = version + 1 WHERE id = ? AND state = 'open' AND version = ?",
              params: [fresh.id, fresh.version],
              expectChanges: 1,
            },
          ],
          changes: [mark(fresh.id)],
        });
        if (!done.ok && done.error.kind === 'stale')
          throw new AskRefusedError(`${ref} changed while you promoted it: read it again`, 'stale');
        if (!unwrap(done).replayed) this.deps.publish.changed({ ask: ref });
        return { etag };
      }),
    );
  }

  /**
   * A Request ends because its cause did (a reset, a sign-in elsewhere): the raiser's or the owner's close, saying why.
   * What it reports is decided ONCE, inside the ask's own queue, from the state read THERE (never from reads made before it was its turn):
   * an open one is closed and marked ended in one transaction; an answered one (an owner's answer got there first, or won the race)
   * has its cover ended instead; one that is already ended says so with ITS reason, and a closed one says what it is. So two concurrent
   * ends make exactly one change and report `ended` once, and an end that races a new agenda round reports what it found: the round
   * reopened the Request, so the end closed it. It never says `ended` while a yes still covers the next raise.
   */
  async end(caller: string, ref: AskRef, reason: EndReason, meta: RequestMeta): Promise<RequestEnded> {
    const why = EndReasonSchema.parse(reason);
    const { requestId } = RequestMetaSchema.parse(meta);
    const id = idNumber(ref);
    const first = await this.deps.store.one<ObjectDb>(planObject(id));
    if (first?.request_json == null) throw new AskRefusedError(`${ref} is not a Request`, 'invalid');
    const owned = (await this.deps.store.ask(id)) as NonNullable<Awaited<ReturnType<AsksStorePort['ask']>>>;
    const by = actorOf(caller, meta.by, 'close');
    requireOwnerOrRaiser(by, owned.raiser);
    return await this.deps.asks.exclusive(ref, () => this.#decideEnd(by, requestId, ref, why));
  }

  /** The end's one decision, run in the ask's queue on the state it finds there. */
  async #decideEnd(by: string, requestId: string, ref: AskRef, why: EndReason): Promise<RequestEnded> {
    const id = idNumber(ref);
    const row = await this.deps.store.ask(id);
    if (row === undefined) throw new AskNotFoundError(ref);
    const object = await this.deps.store.one<ObjectDb>(planObject(id));
    if (object?.request_json == null) throw new AskRefusedError(`${ref} is not a Request`, 'invalid');
    const stored = storedOf(object.request_json);
    if (stored.ended !== undefined)
      return { ended: false, reason: `${ref} was already ended (${stored.ended.reason})` };
    // A closed or archived Request has nothing to end: say so, never a silent success.
    if (row.state !== 'open' && row.state !== 'answered')
      return { ended: false, reason: `${ref} is already ${row.state}: nothing was ended` };
    // A round whose answer is out with its raiser is not closed under it.
    if (row.state === 'open' && object.answering !== null) throw pendingRefusal();
    const at = this.deps.clock.now();
    const ended = { ...stored, ended: { at: at as Instant, reason: why } };
    // An open one is closed (its cause is gone); an ANSWERED one is not open, but its yes still covers a late joiner until it expires: its
    // cause ended, so it stops covering (and joining). Either way the mark that says so is written in the same transaction.
    const statements: Statement[] = [
      ...(row.state === 'open'
        ? [
            moveAsk(id, row.version, { state: 'dismissed', closedAt: at, closeReason: 'source-gone' }),
            insertMessage(id, by, `ended: ${why}`, at),
          ]
        : []),
      setRequest(id, object.request_json, ended),
    ];
    const done = await this.deps.store.commit({
      request: {
        caller: by,
        requestId,
        digest: digestOf('request.end', [ref, why]),
        result: JSON.stringify({ ended: true }),
      },
      statements,
      changes: [mark(id)],
    });
    // Somebody moved it between the read and the write: it is read again by the next call, never half ended.
    if (!done.ok && done.error.kind === 'stale')
      throw new AskRefusedError(`${ref} changed while it was ended: try again`, 'stale');
    if (!unwrap(done).replayed) this.deps.publish.changed({ ask: ref });
    return { ended: true };
  }

  // ─── the stack and the sweep ────────────────────────────────────────────────────────────────────────────────

  /**
   * The Requests of ONE ferret, newest first, each as its chat shows it (the number, its title, when, and how it ended from the one function that says
   * so): its own and those of a ferret it started (a lead's read of its helpers; the lineage is asked once for each helper). Nothing masked, nothing of what was
   * asked. A helper's are read among the newest 200 Requests of every ferret: an older one of a helper may not be in the list (declared in docs/agenda.md).
   */
  async ferretRequests(ferret: string): Promise<FerretRequests> {
    const own = await this.deps.store.rows<FerretRequestDb>(planFerretRequests(ferret, MOST_FERRET_REQUESTS + 1));
    const others = await this.deps.store.rows<FerretRequestDb>(planFerretRequests(undefined, HELPER_CANDIDATES));
    const helpers = new Map<string, boolean>();
    const mine: FerretRequestDb[] = [...own];
    // Once by its number: a helper's Request its lead waits on too comes from both reads.
    const have = new Set(own.map(row => row.id));
    for (const row of others) {
      if (have.has(row.id)) continue;
      const from = row.from_ferret as string;
      let helper = helpers.get(from);
      if (helper === undefined) {
        helper = await this.deps.lineage.isLeadOf(ferret, from).catch(() => false);
        helpers.set(from, helper);
      }
      if (helper) {
        mine.push(row);
        have.add(row.id);
      }
    }
    mine.sort((a, b) => b.id - a.id);
    const read = ferretRequestsRead(mine.slice(0, MOST_FERRET_REQUESTS));
    return { requests: [...read], ...(mine.length > MOST_FERRET_REQUESTS ? { more: true as const } : {}) };
  }

  /** How the Requests `ids` stand (open, or how each ended: said, at, by) from the one `requestSaid`, whether or not they are on a list now. The owner's read; a number that is no Request is left out. */
  async endsOf(ids: readonly AskId[]): Promise<RequestEnds> {
    if (ids.length === 0) return { requests: [] };
    const rows = await this.deps.store.rows<ShownDb>(planRequestEnds(ids.map(idNumber)));
    return { requests: [...(shownRead(rows).requests ?? [])] };
  }

  /** The Requests waiting for the owner, soonest expiry first. */
  async list(): Promise<readonly RequestSummary[]> {
    const rows = await this.deps.store.rows<KeyedDb & { title: string; urgency: number }>(planOpenRequests(LISTED));
    return rows.map(row => {
      const stored = storedOf(row.request_json as string);
      return {
        id: idText(row.ask_id),
        title: row.title,
        topic: idText(row.topic_id as number),
        expiresAt: stored.expiresAt,
        default: stored.default,
        cause: stored.cause,
        ...(stored.login === undefined ? {} : { login: stored.login }),
        ...(stored.unlocks === undefined ? {} : { unlocks: stored.unlocks }),
        ...(stored.undo === undefined ? {} : { undo: stored.undo }),
        waiting: stored.waiting.length,
        urgency: row.urgency,
      };
    });
  }

  /** Applies the default of every Request whose time has come. One chunk per call; the number applied. */
  async expireDue(): Promise<number> {
    await this.#freeStuck();
    await this.#closeEnded();
    const due = await this.deps.store.rows<{ ask_id: number }>(planDueRequests(this.deps.clock.now(), SWEEP_CHUNK));
    let applied = 0;
    for (const { ask_id } of due)
      if (await this.deps.asks.exclusive(idText(ask_id), () => this.#expire(ask_id))) applied += 1;
    return applied;
  }

  /**
   * Frees the rounds that stayed ANSWERING past their expiry, each OUTSIDE the ask's queue with a short deadline (`settleOverdue`): one try
   * per raiser per sweep. A round it frees (applied: answered; refused: open again) is then expired, or not, by the plan below like any other.
   */
  async #freeStuck(): Promise<void> {
    const stuck = await this.deps.store.rows<{ ask_id: number }>(planStuckRequests(this.deps.clock.now(), STUCK_CHUNK));
    for (const { ask_id } of stuck) await this.deps.asks.settleOverdue(idText(ask_id));
    // A Request that never expires has no default to apply, but its stale answering round is settled all the same.
    const stuckNever = await this.deps.store.rows<{ ask_id: number }>(
      planStuckNeverRequests(this.deps.clock.now(), STUCK_CHUNK),
    );
    for (const { ask_id } of stuckNever) await this.deps.asks.settleOverdue(idText(ask_id));
  }

  /**
   * Closes the Requests an older build ended and left open in the Inbox, once per process: nothing is said to anybody, their default was applied
   * and told when they ended. One whose answer is still with its raiser is left for a later pass.
   */
  async #closeEnded(): Promise<void> {
    if (this.#endedClosed) return;
    const left = await this.deps.store.rows<{ ask_id: number; answering: number }>(planEndedOpenRequests(SWEEP_CHUNK));
    for (const { ask_id } of left.filter(each => each.answering === 0))
      await this.deps.asks.exclusive(idText(ask_id), async () => {
        const row = await this.deps.store.ask(ask_id);
        if (row?.state !== 'open') return;
        const done = await this.deps.store.commit({
          request: {
            caller: SELF,
            requestId: `ended-close:${idText(ask_id)}:v${row.version}`,
            digest: digestOf('request.ended-close', ask_id),
            result: '{}',
          },
          statements: [this.#closed(row, this.deps.clock.now())],
          changes: [mark(ask_id)],
        });
        // Somebody moved it first: the next pass reads it again.
        if (!done.ok && done.error.kind === 'stale') return;
        unwrap(done);
        this.deps.publish.changed({ ask: idText(ask_id) });
      });
    this.#endedClosed = left.length === 0;
  }

  /** The row of a Request that ran out of time, closed: it waits for nobody and takes no answer. `at`: the instant of its last message, if it gets one. */
  #closed(row: AskDb, at: string): Statement {
    return moveAsk(row.id, row.version, {
      state: 'dismissed',
      closedAt: at,
      closeReason: 'expired',
    });
  }

  /**
   * In the ask's queue and ONE transaction: the default as a recorded act and the mark that it happened. A REQUEST (the program raised it) is
   * closed: it ended, it stays a Request and no late press does anything. Any other row (a ferret's, with a request block) is an item: it goes
   * to the Inbox and stays open.
   */
  async #expire(id: number): Promise<boolean> {
    const { store, clock } = this.deps;
    const row = await store.ask(id);
    const object = await store.one<ObjectDb>(planObject(id));
    const at = clock.now();
    if (row === undefined || row.state !== 'open' || object?.request_json == null || object.expired_at !== null)
      return false;
    // The owner's answer is still being applied by the raiser: the default must not follow a yes. The plan never lists such a round
    // (`freeStuck` settles the overdue ones outside this queue), so this is only a round that began answering since the plan was read.
    if (object.answering !== null) return false;
    const stored = storedOf(object.request_json);
    if (stored.expiresAt > at) return false;
    const ref = idText(id);
    const answer = expiryAnswer(stored.default);
    const answerId = expiryAnswerId(ref);
    const text = answer.text;
    const ends = isRequestRow(row);
    const expired = { at: at as Instant, default: stored.default };
    const statements: Statement[] = [
      stampExpired(id, at, { ...stored, ...(ends ? {} : { place: 'inbox' as const }), expired }),
      ends
        ? this.#closed(row, at)
        : {
            sql: "UPDATE asks SET version = version + 1 WHERE id = ? AND state = 'open' AND version = ?",
            params: [id, row.version],
            expectChanges: 1,
          },
      ...insertAct({ answerId, askId: id, raiser: row.raiser, raiseKey: row.raise_key, by: SELF, answer, at }),
      insertMessage(id, SELF, text, at),
    ];
    const done = await store.commit({
      request: { caller: SELF, requestId: `expire:${ref}`, digest: digestOf('request.expire', ref), result: '{}' },
      statements,
      changes: [mark(id)],
      outbox:
        row.raised_by === 'agent' && row.from_ferret !== null
          ? [
              {
                effectId: `deliver:${answerId}`,
                kind: 'deliver',
                payload: JSON.stringify({
                  ferret: row.from_ferret,
                  text: deliveryText(`^${ref}`, row.title, answer, SELF),
                }),
              },
            ]
          : [],
    });
    if (!done.ok && done.error.kind === 'stale') return false;
    if (unwrap(done).replayed) return false;
    this.deps.publish.changed({ ask: ref });
    this.deps.publish.answered({ ask: ref, answerId, raiser: row.raiser });
    return true;
  }

  // ─── the push cap ───────────────────────────────────────────────────────────────────────────────────────────

  /**
   * May an urgent push about this Request go out now? One per cause (problem key) per 10 minutes; a code and the four loudest kinds skip the
   * cap; a Request that has ended is never pushed (the push lives as long as the Request). A push the cap holds back is written on the agenda,
   * so the Log says it, and is never dropped silently.
   */
  async push(
    ref: AskRef,
  ): Promise<
    { readonly push: true } | { readonly push: false; readonly reason: 'ended' | 'capped'; readonly again?: string }
  > {
    const { store, clock } = this.deps;
    const object = await store.one<ObjectDb>(planObject(idNumber(ref)));
    if (object?.request_json == null) throw new AskRefusedError(`${ref} is not a Request`, 'invalid');
    const stored = storedOf(object.request_json);
    return await this.#keyed(stored.problemKey, async () => {
      const id = idNumber(ref);
      const row = await store.ask(id);
      const at = clock.now();
      if (row?.state !== 'open' || stored.place !== 'request' || stored.expiresAt <= at || object.expired_at !== null)
        return { push: false as const, reason: 'ended' as const };
      const last = await store.one<{ last: string | null }>(planLastPush(stored.problemKey));
      const verdict = pushVerdict(stored.cause, last?.last ?? undefined, at);
      if (verdict.push) {
        unwrap(
          await store.commit({
            request: {
              caller: SELF,
              requestId: `push:${ref}:${at}`,
              digest: digestOf('request.push', ref),
              result: '{}',
            },
            statements: [stampPush(id, at)],
          }),
        );
        return { push: true as const };
      }
      unwrap(
        await store.commit({
          request: {
            caller: SELF,
            requestId: `skipped:${ref}:${at}`,
            digest: digestOf('request.skipped', ref),
            result: '{}',
          },
          statements: [
            insertMessage(
              id,
              SELF,
              `push skipped: one urgent push per cause every 10 minutes (next ${verdict.again})`,
              at,
            ),
          ],
          changes: [mark(id)],
        }),
      );
      return { push: false as const, reason: 'capped' as const, again: verdict.again };
    });
  }

  /** Runs `run` after everything already queued for this problem key. */
  async #keyed<T>(key: string, run: () => Promise<T>): Promise<T> {
    const queued = this.#keys.get(key) ?? Promise.resolve();
    const turn = queued.then(run, run);
    const tail = turn.then(
      () => undefined,
      () => undefined,
    );
    this.#keys.set(key, tail);
    try {
      return await turn;
    } finally {
      if (this.#keys.get(key) === tail) this.#keys.delete(key);
    }
  }
}

/** A stamp written by a create has no `joined`; one written by a join has. */
const replayed = (stored: Partial<RequestRaised>): RequestRaised => ({
  id: stored.id as AskId,
  etag: stored.etag as string,
  joined: stored.joined ?? false,
  covered: stored.covered ?? false,
});

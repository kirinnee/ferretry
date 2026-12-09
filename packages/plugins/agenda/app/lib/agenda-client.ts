import { DaemonAgendaSchema, DaemonAgendaActionSchema } from '../../contract/index.ts';
import {
  type AgendaActionRequest,
  AgendaActionRequestSchema,
  type AgendaConversationEntry,
  AgendaConversationPageSchema,
  type AgendaCountResponse,
  type AgendaId,
  type AgendaListSnapshot as AgendaSnapshot,
  AgendaListSnapshotSchema as AgendaSnapshotSchema,
  type AgendaResponse,
  AgendaSeenResponseSchema,
  type AgendaVersion,
  type AgendaVersionList,
  AgendaVersionListSchema,
  AgendaVersionSchema,
  type BoardReopenAttachments,
  isMachineAgendaId,
} from '@ferretry/core-asks/contract';
import { ConcurrencyLimit, ListRefresh, type ListRefreshEnvironment, browserListRefreshEnvironment } from '../shell.ts';
import {
  AGENDA_READ_HEADERS,
  type AgendaCall,
  type AgendaCallInit,
  agendaCall,
  agendaHeldRead,
  DaemonResponseError,
  requestIdHeaders,
} from './agenda-call.ts';
import { isUnkeptReplay } from '@ferretry/core-asks/contract';
import { MACHINE_AGENDA_ID } from '@ferretry/core-asks/contract/v2';
import {
  AgendaOutbox,
  type AgendaOutboxBackend,
  type AgendaOutboxEntry,
  type AgendaOutboxOptions,
  type AgendaOutboxRequest,
  MemoryAgendaOutboxBackend,
  MAY_HAVE_APPLIED,
  SETTLED_ELSEWHERE,
} from '../features/outbox/agenda-outbox.ts';
import { browserAgendaOutboxBackend } from '../features/outbox/agenda-outbox-storage.ts';
import { AgendaRollupStore } from './agenda-rollup.ts';
import { saverModeNow } from './saver-mode.ts';
import { DaemonAgendaStore } from './agenda-store.ts';
import {
  MACHINE_AGENDA_ACT,
  MACHINE_AGENDA_READ,
  MACHINE_AGENDA_ROUTES,
  SESSION_AGENDA_ACT,
  SESSION_AGENDA_CONVERSATION,
  SESSION_AGENDA_READ,
  SESSION_AGENDA_REPLIES,
  SESSION_AGENDA_SEEN,
  SESSION_AGENDA_VERSION,
  SESSION_AGENDA_VERSIONS,
} from './agenda-wire.ts';
import type { DaemonConnection, DaemonId } from './machine.ts';
import { type DaemonSessionScope, daemonConnection, daemonSessionKey, daemonSessionScope } from './machine.ts';

const assertScopeDaemon = (daemon: DaemonConnection, scope: DaemonSessionScope): void => {
  if (daemon.daemonId !== scope.daemonId) throw new Error('attention scope must belong to the requested daemon');
};

const parseSnapshot = (scope: DaemonSessionScope, value: unknown): AgendaSnapshot => {
  const snapshot = (isMachineAgendaId(scope.sessionId) ? DaemonAgendaSchema : AgendaSnapshotSchema).parse(value);
  if (snapshot.sessionId !== scope.sessionId) throw new DaemonResponseError(502, 'daemon returned another session');
  return snapshot;
};

/** A ferret route's parameters: the ferret, and any more the route names. */
const ferretParams = (scope: DaemonSessionScope, more: Readonly<Record<string, string>> = {}) => ({
  ferretId: scope.sessionId,
  ...more,
});

const callAgenda = async (
  daemon: DaemonConnection,
  scope: DaemonSessionScope,
  route: string,
  init: AgendaCallInit,
  client: AgendaCall,
): Promise<unknown> => {
  assertScopeDaemon(daemon, scope);
  // The machine board has only owner list/actions routes. Versions, conversation, seen and held replies belong
  // to session boards; never turn an unsupported machine operation into a session request for its reserved id.
  if (isMachineAgendaId(scope.sessionId) && !MACHINE_AGENDA_ROUTES.has(route))
    throw new DaemonResponseError(404, 'this operation is unavailable on /v1/machine/agenda', 'not-found');
  return await agendaCall(client, route, { ...init, headers: { ...AGENDA_READ_HEADERS, ...init.headers } });
};

/** What each held board body was made into, so a `304` hands back the snapshot it already made (same object, no re-parse). */
const parsedBoards = new WeakMap<object, AgendaSnapshot>();

/**
 * Reads the complete agenda board from exactly the daemon that owns the scope. A ferret's board is read conditionally:
 * the app polls it, and a lead's board is over a megabyte, so a board nobody touched is a bodyless `304` and the
 * snapshot already held. The machine board is small and its store has no cheap version, so it is read whole.
 */
export const fetchAgendaSnapshot = async (
  daemon: DaemonConnection,
  scope: DaemonSessionScope,
  client: AgendaCall,
): Promise<AgendaSnapshot> => {
  if (isMachineAgendaId(scope.sessionId))
    return parseSnapshot(scope, await callAgenda(daemon, scope, MACHINE_AGENDA_READ, {}, client));
  assertScopeDaemon(daemon, scope);
  const read = await agendaHeldRead(client, SESSION_AGENDA_READ, {
    params: ferretParams(scope),
    headers: AGENDA_READ_HEADERS,
  });
  const held = typeof read.body === 'object' && read.body !== null ? parsedBoards.get(read.body) : undefined;
  if (read.unchanged && held !== undefined) return held;
  const snapshot = parseSnapshot(scope, read.body);
  if (typeof read.body === 'object' && read.body !== null) parsedBoards.set(read.body, snapshot);
  return snapshot;
};

/**
 * Reads the mounted full snapshot route and derives its count for a badge
 * without implying that the complete board was loaded into the store.
 */
export const fetchAgendaCount = async (
  daemon: DaemonConnection,
  scope: DaemonSessionScope,
  client: AgendaCall,
): Promise<AgendaCountResponse> => {
  const snapshot = await fetchAgendaSnapshot(daemon, scope, client);
  return { sessionId: snapshot.sessionId, count: snapshot.count };
};

/** The body of one board mutation, validated for the board it is for (a ferret's or the machine's own). */
const actionBody = (scope: DaemonSessionScope, action: AgendaActionRequest): unknown =>
  (isMachineAgendaId(scope.sessionId) ? DaemonAgendaActionSchema : AgendaActionRequestSchema).parse(action);

/**
 * ONE request of an answer, under the request id it was minted (`requestId`): the same id on every resend, so the daemon
 * answers a repeat from its first result. Resolves with the daemon's raw answer; reading it is the caller's.
 */
const sendAgendaRequest = async (
  daemon: DaemonConnection,
  scope: DaemonSessionScope,
  request: AgendaOutboxRequest,
  requestId: string,
  client: AgendaCall,
  signal?: AbortSignal,
): Promise<unknown> => {
  const headers = requestIdHeaders(requestId);
  // `signal` ends a try that waited past the outbox's deadline: the resend that follows is this same request id.
  const aborts = signal === undefined ? {} : { signal };
  if (request.route === 'replies')
    return await callAgenda(
      daemon,
      scope,
      SESSION_AGENDA_REPLIES,
      { params: ferretParams(scope), body: {}, headers, ...aborts },
      client,
    );
  return await (isMachineAgendaId(scope.sessionId)
    ? callAgenda(daemon, scope, MACHINE_AGENDA_ACT, { body: request.body, headers, ...aborts }, client)
    : callAgenda(
        daemon,
        scope,
        SESSION_AGENDA_ACT,
        { params: ferretParams(scope), body: request.body, headers, ...aborts },
        client,
      ));
};

/** Applies one protocol-validated board mutation and returns the daemon's authoritative snapshot. */
export const applyAgendaAction = async (
  daemon: DaemonConnection,
  scope: DaemonSessionScope,
  action: AgendaActionRequest,
  client: AgendaCall,
  requestId: string = crypto.randomUUID(),
): Promise<AgendaSnapshot> =>
  parseSnapshot(
    scope,
    await sendAgendaRequest(daemon, scope, { route: 'act', body: actionBody(scope, action) }, requestId, client),
  );

/** "Send now": the daemon delivers the answers it is holding at once and returns the board without `replies`. */
export const sendAgendaReplies = async (
  daemon: DaemonConnection,
  scope: DaemonSessionScope,
  client: AgendaCall,
  requestId: string = crypto.randomUUID(),
): Promise<AgendaSnapshot> =>
  parseSnapshot(scope, await sendAgendaRequest(daemon, scope, { route: 'replies', body: {} }, requestId, client));

/**
 * Every version an item has been kept as, with the one this device last opened.
 */
export const fetchAgendaVersions = async (
  daemon: DaemonConnection,
  scope: DaemonSessionScope,
  id: AgendaId,
  client: AgendaCall,
): Promise<AgendaVersionList> =>
  AgendaVersionListSchema.parse(
    await callAgenda(daemon, scope, SESSION_AGENDA_VERSIONS, { params: ferretParams(scope, { id }) }, client),
  );

/** One whole version of an item, as it was left. */
export const fetchAgendaVersion = async (
  daemon: DaemonConnection,
  scope: DaemonSessionScope,
  id: AgendaId,
  version: number,
  client: AgendaCall,
): Promise<AgendaVersion> =>
  AgendaVersionSchema.parse(
    await callAgenda(
      daemon,
      scope,
      SESSION_AGENDA_VERSION,
      { params: ferretParams(scope, { id, version: String(version) }) },
      client,
    ),
  );

/** The most fragment reads one call takes: a runaway cursor ends the read instead of looping. */
export const MAX_CONVERSATION_FRAGMENTS = 2_000;

/** Which entries of the stored conversation to read: `from` up to (not including) `until`, of the current thread or a frozen `version`. */
export interface AgendaConversationRange {
  readonly version?: number;
  readonly from?: number;
  readonly until?: number;
}

/** What a conversation read got: the entries read whole, and whether it stopped at its read limit before the end. */
export interface AgendaConversationRead {
  /** The entries from `from`, each read WHOLE and in order; an entry the read stopped inside is not among them. */
  readonly entries: readonly AgendaConversationEntry[];
  /** The read hit {@link MAX_CONVERSATION_FRAGMENTS} before it reached `until` or the end: more is still unread. */
  readonly capped: boolean;
}

/**
 * The item's stored conversation, oldest first, read through `GET …/conversation` in its
 * bounded fragments, each entry's fragments joined verbatim. The item itself carries only a recent tail, so a reader
 * asks for the entries before it (`until`) and, on a later read, only the entries it does not have yet (`from`).
 * A read that stops at its limit SAYS so (`capped`) and never hands back a partial entry as a whole one.
 */
export const fetchAgendaConversation = async (
  daemon: DaemonConnection,
  scope: DaemonSessionScope,
  id: AgendaId,
  range: AgendaConversationRange = {},
  client: AgendaCall,
): Promise<AgendaConversationRead> => {
  const from = range.from ?? 0;
  const until = range.until ?? Number.POSITIVE_INFINITY;
  const entries: AgendaConversationEntry[] = [];
  let cursor: { readonly index: number; readonly offset: number } | undefined = { index: from, offset: 0 };
  let reads = 0;
  while (cursor !== undefined && cursor.index < until && reads < MAX_CONVERSATION_FRAGMENTS) {
    const query: Record<string, string> = { index: String(cursor.index), offset: String(cursor.offset) };
    if (range.version !== undefined) query.version = String(range.version);
    const page = AgendaConversationPageSchema.parse(
      await callAgenda(
        daemon,
        scope,
        SESSION_AGENDA_CONVERSATION,
        { params: ferretParams(scope, { id }), query },
        client,
      ),
    );
    reads += 1;
    if (page.entry !== undefined) {
      const at = page.index - from;
      const earlier = entries[at];
      entries[at] = earlier === undefined ? page.entry : { ...earlier, text: earlier.text + page.entry.text };
    }
    cursor = page.next;
  }
  const capped = cursor !== undefined && cursor.index < until;
  return { entries: capped ? entries.slice(0, (cursor?.index ?? from) - from) : entries, capped };
};

/** Tells the daemon this device opened `version` of an item; answers the mark that stands. */
export const markAgendaVersionSeen = async (
  daemon: DaemonConnection,
  scope: DaemonSessionScope,
  id: AgendaId,
  version: number,
  client: AgendaCall,
): Promise<number> =>
  AgendaSeenResponseSchema.parse(
    await callAgenda(
      daemon,
      scope,
      SESSION_AGENDA_SEEN,
      { params: ferretParams(scope, { id }), body: { version } },
      client,
    ),
  ).seen;

/**
 * How many boards one daemon is asked for at once.
 *
 * THE INBOX READS ONE BOARD PER SESSION THAT HAS AN OPEN ITEM, across the daemon's whole session list —
 * finished children included — and it used to fire them all in one tick. On a busy machine that was
 * dozens of reads queued on the one relay session every panel shares, which ended that session for every
 * caller (`4400`, "too many records waiting on credit") and painted "Tasks are unavailable" on a surface
 * that had asked for nothing unusual. Four keeps the inbox filling quickly and leaves the rest of the
 * daemon's sixteen request slots to the panels a person is looking at.
 */
export const AGENDA_READS_PER_DAEMON = 4;

/** How many boards a machine keeps fresh in the high performance mode after their view closed (beyond the mounted ones). */
export const RECENT_OPENED_BOARDS = 3;

interface ConnectionBinding {
  readonly generation: number;
}

interface InFlight<Value> {
  readonly generation: number;
  readonly promise: Promise<Value>;
}

interface MachineAgendaRead {
  connection: DaemonConnection;
  readonly read: ListRefresh<void>;
}

/**
 * Daemon-scoped attention coordinator, over each machine's client (one machine's half hands its one client; the
 * device's fleet hands the client of the machine each call is for). It keeps request coalescing out of the
 * immutable store and fences every continuation by the machine's generation: a cleared machine cannot publish
 * stale daemon data.
 */
export class DaemonAgendaClient {
  readonly #machineReads = new Map<DaemonId, MachineAgendaRead>();
  readonly #fullInFlight = new Map<string, InFlight<void>>();
  readonly #countInFlight = new Map<string, InFlight<void>>();
  /** Settled-only tails: full reads wait for every write already chained here. */
  readonly #mutationTails = new Map<string, InFlight<void>>();
  readonly #bindings = new Map<DaemonId, ConnectionBinding>();
  readonly #generations = new Map<DaemonId, number>();
  /** Board freshness only: badge reads observe it but may never advance it. */
  readonly #boardRevisions = new Map<string, number>();
  /** Board reads in flight, bounded per daemon: see {@link AGENDA_READS_PER_DAEMON}. */
  readonly #reads = new Map<DaemonId, ConcurrencyLimit>();
  /**
   * The ferret boards a person opened (a tap, a detail view, an answer), BOUNDED: the boards a mounted item view holds
   * ({@link retain}) plus, per machine, the {@link RECENT_OPENED_BOARDS} most recent others. In the high performance mode
   * they are the only boards a background refresh (`asks.changed`, a reconnect) reads: a board that was only listed waits
   * for a tap, and so does one opened long ago and left.
   */
  readonly #recent = new Map<DaemonId, string[]>();
  readonly #mounted = new Map<string, number>();
  /** Every conversation's open and parked items per machine: what the Inbox lists parked items from. */
  readonly rollup: AgendaRollupStore;
  /**
   * THE DURABLE OUTBOX every answer goes through (`features/outbox`): kept on this device under its request id before it
   * is sent, resent under the same id until the daemon has it. IndexedDB in a browser, memory where there is none.
   */
  readonly outbox: AgendaOutbox;

  constructor(
    readonly store: DaemonAgendaStore = new DaemonAgendaStore(),
    private readonly client: AgendaCall | ((daemon: DaemonConnection) => AgendaCall),
    private readonly refreshEnvironment: ListRefreshEnvironment = browserListRefreshEnvironment,
    outbox: Partial<Omit<AgendaOutboxOptions, 'resolve' | 'onAcknowledged'>> & {
      readonly backend?: AgendaOutboxBackend;
    } = {},
  ) {
    this.rollup = new AgendaRollupStore(client);
    this.outbox = new AgendaOutbox({
      ...outbox,
      // No IndexedDB: the answer still goes out from this page, but nothing is kept (the card says so).
      backend: outbox.backend ?? browserAgendaOutboxBackend() ?? new MemoryAgendaOutboxBackend(false),
      resolve: daemonId => this.#senderFor(daemonId as DaemonId),
      // An answer that was queued before a reload reaches the daemon with nobody waiting: its board moved.
      onAcknowledged: entry => this.#answeredElsewhere(entry),
    });
  }

  #senderFor(daemonId: DaemonId): {
    readonly send: (entry: AgendaOutboxEntry, signal?: AbortSignal) => Promise<unknown>;
  } {
    return {
      send: (entry, signal) => {
        const connection = daemonConnection({ daemonId });
        const scope = daemonSessionScope(connection, entry.ferretId);
        return sendAgendaRequest(connection, scope, entry.request, entry.id, this.#clientFor(connection), signal);
      },
    };
  }

  #answeredElsewhere(entry: AgendaOutboxEntry): void {
    const connection = daemonConnection({ daemonId: entry.daemonId });
    const scope = daemonSessionScope(connection, entry.ferretId);
    if (this.store.status(scope) === 'ready') void this.revalidate(connection, scope).catch(() => undefined);
  }

  /** The client of the machine a call is for. */
  #clientFor(daemon: DaemonConnection): AgendaCall {
    return typeof this.client === 'function' ? this.client(daemon) : this.client;
  }

  hydrate(daemon: DaemonConnection, scope: DaemonSessionScope): Promise<void> {
    assertScopeDaemon(daemon, scope);
    if (isMachineAgendaId(scope.sessionId)) {
      const read = this.#machineRead(daemon, scope);
      if (this.store.status(scope) === 'ready') return Promise.resolve();
      return read.request();
    }
    // A ferret's board hydrated by name is one a view asked for (a detail or a panel), not one the list fans out to.
    this.#touch(scope);
    return this.#load(daemon, scope, false);
  }

  /** A mounted item view holds this board open until the returned function is called: it is kept fresh meanwhile. */
  retain(scope: DaemonSessionScope): () => void {
    const key = daemonSessionKey(scope);
    this.#mounted.set(key, (this.#mounted.get(key) ?? 0) + 1);
    let held = true;
    return () => {
      const count = this.#mounted.get(key);
      if (!held || count === undefined) return;
      held = false;
      if (count <= 1) this.#mounted.delete(key);
      else this.#mounted.set(key, count - 1);
    };
  }

  /** Marks the board opened now: the newest of the machine's recent set, the oldest beyond the bound forgotten. */
  #touch(scope: DaemonSessionScope): void {
    const key = daemonSessionKey(scope);
    const kept = [key, ...(this.#recent.get(scope.daemonId) ?? []).filter(held => held !== key)];
    this.#recent.set(scope.daemonId, kept.slice(0, RECENT_OPENED_BOARDS));
  }

  /** A person opened this ferret's board (a tapped card): it is read now and kept fresh in the high performance mode. */
  openBoard(daemon: DaemonConnection, scope: DaemonSessionScope): Promise<void> {
    assertScopeDaemon(daemon, scope);
    this.#touch(scope);
    return this.revalidate(daemon, scope);
  }

  /** Whether a background refresh may read this board now: always in normal mode, only an opened one in the saver mode. */
  #mayRefresh(scope: DaemonSessionScope): boolean {
    return !saverModeNow() || isMachineAgendaId(scope.sessionId) || this.#isOpen(scope);
  }

  #isOpen(scope: DaemonSessionScope): boolean {
    const key = daemonSessionKey(scope);
    return this.#mounted.has(key) || (this.#recent.get(scope.daemonId) ?? []).includes(key);
  }

  /** Refreshes a complete board even when this session is already hydrated. */
  revalidate(daemon: DaemonConnection, scope: DaemonSessionScope): Promise<void> {
    if (isMachineAgendaId(scope.sessionId)) return this.#machineRead(daemon, scope).request();
    return this.#load(daemon, scope, true);
  }

  #machineRead(daemon: DaemonConnection, scope: DaemonSessionScope): ListRefresh<void> {
    assertScopeDaemon(daemon, scope);
    this.#bind(daemon);
    const existing = this.#machineReads.get(daemon.daemonId);
    if (existing !== undefined) {
      existing.connection = daemon;
      return existing.read;
    }
    const entry: MachineAgendaRead = {
      connection: daemon,
      read: new ListRefresh(() => this.#load(entry.connection, scope, true), this.refreshEnvironment),
    };
    this.#machineReads.set(daemon.daemonId, entry);
    return entry.read;
  }

  /**
   * Some ask of the machine changed (Asks' `asks.v2.changed`, which names no ferret: ids are machine-wide). The machine's own
   * ledger is read again, and so is every board this device holds for the machine, conditionally: a board nobody touched
   * costs a bodyless `304`, only a moved one a body.
   */
  noteChanged(daemon: DaemonConnection): void {
    void this.#machineRead(daemon, { daemonId: daemon.daemonId, sessionId: MACHINE_AGENDA_ID })
      .invalidate()
      .catch(() => undefined);
    this.reconnected(daemon);
  }

  /**
   * The machine's event feed is live again after a drop. The bus is a wake-up channel with no memory (`/v1/bus` has no
   * sequence and nothing is replayed to a socket that was away), so an `asks.changed` said while it was down is gone. Every
   * board this device holds for the machine is therefore read again — CONDITIONALLY: a board nobody touched costs a
   * bodyless `304` (`heldRead`), only a moved one a body.
   */
  reconnected(daemon: DaemonConnection): void {
    for (const key of this.store.getSnapshot().snapshots.keys()) {
      const [daemonId, sessionId] = JSON.parse(key) as [string, string];
      if (daemonId !== daemon.daemonId) continue;
      const scope = daemonSessionScope(daemon, sessionId);
      if (this.#mayRefresh(scope)) void this.revalidate(daemon, scope).catch(() => undefined);
    }
  }

  #load(daemon: DaemonConnection, scope: DaemonSessionScope, revalidate: boolean): Promise<void> {
    assertScopeDaemon(daemon, scope);
    const generation = this.#bind(daemon);
    const key = daemonSessionKey(scope);
    const existing = this.#fullInFlight.get(key);
    if (existing?.generation === generation) return existing.promise;
    if (!revalidate && this.store.status(scope) === 'ready') return Promise.resolve();

    const promise = this.#loadAfterMutations(daemon, scope, generation, key).finally(() => {
      if (this.#fullInFlight.get(key)?.promise === promise) this.#fullInFlight.delete(key);
    });
    this.#fullInFlight.set(key, { generation, promise });
    return promise;
  }

  #loadAfterMutations(
    daemon: DaemonConnection,
    scope: DaemonSessionScope,
    generation: number,
    key: string,
  ): Promise<void> {
    const mutation = this.#mutationTails.get(key);
    if (mutation?.generation === generation) {
      // Re-check after this tail: another write may have joined while the read
      // was queued, and it must settle before the GET is allowed to start too.
      return mutation.promise.then(() => this.#loadAfterMutations(daemon, scope, generation, key));
    }
    return this.#loadNow(daemon, scope, generation, key);
  }

  #loadNow(daemon: DaemonConnection, scope: DaemonSessionScope, generation: number, key: string): Promise<void> {
    // A queued read from an unpaired or same-id re-paired connection has no
    // authority to issue transport after its mutation releases the queue.
    if (!this.#currentConnection(daemon, generation)) return Promise.resolve();
    const revision = this.#advanceBoardRevision(key);
    // A live refresh must not replace an already usable board with a loading
    // state. Initial hydration and retries still expose that they are loading.
    if (this.store.status(scope) !== 'ready') this.store.beginLoad(scope);
    // Asked again once a slot is free, for the reason it is asked above: a read that waited behind others
    // may reach its turn after the machine was unpaired or re-paired, and then it sends nothing at all.
    const promise = this.#readLimit(daemon.daemonId)
      .run(async () =>
        this.#currentConnection(daemon, generation)
          ? await fetchAgendaSnapshot(daemon, scope, this.#clientFor(daemon))
          : null,
      )
      .then(snapshot => {
        if (snapshot !== null && this.#current(daemon, generation, key, revision)) {
          this.#advanceBoardRevision(key);
          this.store.applySnapshot(scope, snapshot);
        }
      })
      .catch(error => {
        if (this.#current(daemon, generation, key, revision)) this.store.fail(scope);
        throw error;
      });
    return promise;
  }

  #readLimit(daemonId: DaemonId): ConcurrencyLimit {
    const existing = this.#reads.get(daemonId);
    if (existing !== undefined) return existing;
    const limit = new ConcurrencyLimit(AGENDA_READS_PER_DAEMON);
    this.#reads.set(daemonId, limit);
    return limit;
  }

  hydrateCount(daemon: DaemonConnection, scope: DaemonSessionScope): Promise<void> {
    assertScopeDaemon(daemon, scope);
    // The count route is the same complete machine ledger: it must join the full read.
    if (isMachineAgendaId(scope.sessionId)) return this.hydrate(daemon, scope);
    const generation = this.#bind(daemon);
    const key = daemonSessionKey(scope);
    if (this.store.count(scope) !== undefined) return Promise.resolve();
    const existing = this.#countInFlight.get(key);
    if (existing?.generation === generation) return existing.promise;

    const revision = this.#boardRevisions.get(key) ?? 0;
    const promise = fetchAgendaCount(daemon, scope, this.#clientFor(daemon))
      .then(count => {
        if (this.#current(daemon, generation, key, revision)) this.store.applyCount(scope, count);
      })
      .finally(() => {
        if (this.#countInFlight.get(key)?.promise === promise) this.#countInFlight.delete(key);
      });
    this.#countInFlight.set(key, { generation, promise });
    return promise;
  }

  resolve(
    daemon: DaemonConnection,
    scope: DaemonSessionScope,
    id: string,
    note?: string,
    askVersion?: number,
  ): Promise<void> {
    return this.#mutate(daemon, scope, {
      action: 'resolve',
      id,
      ...(note === undefined ? {} : { note }),
      ...(askVersion === undefined ? {} : { askVersion }),
    });
  }

  respond(
    daemon: DaemonConnection,
    scope: DaemonSessionScope,
    id: string,
    response: AgendaResponse,
    note?: string,
    gate?: true,
    attachments?: BoardReopenAttachments,
    askVersion?: number,
    taskAsk?: string,
  ): Promise<void> {
    return this.#mutate(daemon, scope, {
      action: 'resolve',
      id,
      response,
      ...(note === undefined ? {} : { note }),
      ...(gate === undefined ? {} : { gate }),
      ...(taskAsk !== undefined && gate !== undefined ? { cardAsk: taskAsk } : {}),
      ...(attachments === undefined ? {} : { attachments }),
      ...(askVersion === undefined ? {} : { askVersion }),
    });
  }

  dismiss(
    daemon: DaemonConnection,
    scope: DaemonSessionScope,
    id: string,
    note?: string,
    askVersion?: number,
  ): Promise<void> {
    return this.#mutate(daemon, scope, {
      action: 'dismiss',
      id,
      ...(note === undefined ? {} : { note }),
      ...(askVersion === undefined ? {} : { askVersion }),
    });
  }

  /** Ticks (or unticks) one 0-based step of an item's checklist; every device sees it. */
  progress(
    daemon: DaemonConnection,
    scope: DaemonSessionScope,
    id: string,
    step: number,
    done: boolean,
  ): Promise<void> {
    return this.#mutate(daemon, scope, { action: 'progress', id, step, done });
  }

  /** Tells the ferret a to-do needs more information; the item stays open, waiting on it. */
  needsInfo(daemon: DaemonConnection, scope: DaemonSessionScope, id: string, note?: string): Promise<void> {
    return this.#mutate(daemon, scope, { action: 'needs-info', id, ...(note === undefined ? {} : { note }) });
  }

  /** Asks the ferret to talk an item through before the owner answers; the item stays open, "in discussion". */
  discuss(daemon: DaemonConnection, scope: DaemonSessionScope, id: string, note?: string): Promise<void> {
    return this.#mutate(daemon, scope, { action: 'discuss', id, ...(note === undefined ? {} : { note }) });
  }

  /** Parks an item until `until` (an instant): it leaves the owner's list and comes back on its own. */
  snooze(daemon: DaemonConnection, scope: DaemonSessionScope, id: string, until: string): Promise<void> {
    return this.#mutate(daemon, scope, { action: 'snooze', id, until });
  }

  /** Puts a parked item (snoozed or replied) back on the owner's list now. */
  unsnooze(daemon: DaemonConnection, scope: DaemonSessionScope, id: string): Promise<void> {
    return this.#mutate(daemon, scope, { action: 'unsnooze', id });
  }

  /**
   * Merges `from` into `id`: both conversations and every task are kept, `id` survives and
   * `from` closes as "merged into !id".
   */
  merge(daemon: DaemonConnection, scope: DaemonSessionScope, id: string, from: string): Promise<void> {
    return this.#mutate(daemon, scope, { action: 'merge', id, from });
  }

  /** Unpair one daemon without perturbing any other daemon's cache or work. */
  clearDaemon(daemonId: DaemonId): void {
    this.#machineReads.get(daemonId)?.read.stop();
    this.#machineReads.delete(daemonId);
    this.#generations.set(daemonId, (this.#generations.get(daemonId) ?? 0) + 1);
    this.#bindings.delete(daemonId);
    this.#recent.delete(daemonId);
    for (const key of [...this.#mounted.keys()]) if (JSON.parse(key)[0] === daemonId) this.#mounted.delete(key);
    this.store.clearDaemon(daemonId);
    this.rollup.clearDaemon(daemonId);
    this.#clearInFlight(this.#fullInFlight, daemonId);
    this.#clearInFlight(this.#countInFlight, daemonId);
    this.#clearInFlight(this.#mutationTails, daemonId);
    this.#clearBoardRevisions(daemonId);
  }

  /** Delivers the answers the daemon is holding for this ferret now. */
  sendReplies(daemon: DaemonConnection, scope: DaemonSessionScope): Promise<void> {
    return this.#mutate(daemon, scope, 'replies');
  }

  #mutate(daemon: DaemonConnection, scope: DaemonSessionScope, action: AgendaActionRequest | 'replies'): Promise<void> {
    assertScopeDaemon(daemon, scope);
    const generation = this.#bind(daemon);
    const key = daemonSessionKey(scope);
    // An answer is given on a board the person has open: it is kept fresh like any opened board.
    if (!isMachineAgendaId(scope.sessionId)) this.#touch(scope);
    const revision = this.#advanceBoardRevision(key);
    // Kept on this device first, under the id it is sent with, however many times it is sent.
    const submission = Promise.resolve().then(() =>
      this.outbox.submit({
        daemonId: daemon.daemonId,
        ferretId: scope.sessionId,
        ...(typeof action === 'object' && 'id' in action ? { itemId: String(action.id) } : {}),
        request:
          action === 'replies' ? { route: 'replies', body: {} } : { route: 'act', body: actionBody(scope, action) },
      }),
    );
    // An answer that waited for the signal lands long after the boards were read again: its snapshot is older than
    // theirs, so the board is read once more instead of being replaced by it.
    let waited = false;
    const promise = submission
      .then(async sent => {
        void sent.queued.then(() => {
          waited = true;
        });
        const answer = await sent.settled;
        // Another tab sent it: no answer to apply here, so the board is read again like one that waited.
        // The daemon said it may have applied it (`409 outcome_unknown`): its `reconcile` route is the board, read again here.
        // The daemon applied it but did not keep an answer that big (`200` replayed, `answerKept: false`): same re-read.
        if (answer === SETTLED_ELSEWHERE || answer === MAY_HAVE_APPLIED || isUnkeptReplay(answer)) {
          waited = true;
          return undefined;
        }
        return parseSnapshot(scope, answer);
      })
      .then(snapshot => {
        if (this.#current(daemon, generation, key, revision) && !waited && snapshot !== undefined) {
          this.#advanceBoardRevision(key);
          this.store.applySnapshot(scope, snapshot);
        } else if (waited && this.#currentConnection(daemon, generation)) {
          void this.revalidate(daemon, scope).catch(() => undefined);
        }
      })
      .catch(error => {
        if (this.#current(daemon, generation, key, revision)) this.store.fail(scope);
        throw error;
      });
    // A later read waits for this write to land, but never for a signal that may take minutes to come back: once the
    // answer is left queued the read goes ahead (the board it reads is then refreshed again when the answer lands).
    this.#trackMutation(
      key,
      generation,
      submission.then(
        sent => Promise.race([promise.catch(() => undefined), sent.queued]),
        () => undefined,
      ),
    );
    return promise;
  }

  /** `settled` never rejects: the caller has already turned a failure into "nothing more to wait for". */
  #trackMutation(key: string, generation: number, settled: Promise<void>): void {
    const previous = this.#mutationTails.get(key);
    const tail =
      previous?.generation === generation ? Promise.all([previous.promise, settled]).then(() => undefined) : settled;
    this.#mutationTails.set(key, { generation, promise: tail });
    void tail.then(() => {
      if (this.#mutationTails.get(key)?.promise === tail) this.#mutationTails.delete(key);
    });
  }

  #bind(daemon: DaemonConnection): number {
    const existing = this.#bindings.get(daemon.daemonId);
    if (existing) return existing.generation;
    const generation = this.#generations.get(daemon.daemonId) ?? 0;
    this.#bindings.set(daemon.daemonId, { generation });
    return generation;
  }

  #advanceBoardRevision(key: string): number {
    const revision = (this.#boardRevisions.get(key) ?? 0) + 1;
    this.#boardRevisions.set(key, revision);
    return revision;
  }

  #current(daemon: DaemonConnection, generation: number, key: string, revision: number): boolean {
    return this.#currentConnection(daemon, generation) && (this.#boardRevisions.get(key) ?? 0) === revision;
  }

  #currentConnection(daemon: DaemonConnection, generation: number): boolean {
    const binding = this.#bindings.get(daemon.daemonId);
    return binding !== undefined && binding.generation === generation;
  }

  #clearInFlight<Value>(inFlight: Map<string, InFlight<Value>>, daemonId: DaemonId): void {
    for (const key of inFlight.keys()) {
      const [candidate] = JSON.parse(key) as [string, string];
      if (candidate === daemonId) inFlight.delete(key);
    }
  }

  #clearBoardRevisions(daemonId: DaemonId): void {
    for (const key of this.#boardRevisions.keys()) {
      const [candidate] = JSON.parse(key) as [string, string];
      if (candidate === daemonId) this.#boardRevisions.delete(key);
    }
  }
}

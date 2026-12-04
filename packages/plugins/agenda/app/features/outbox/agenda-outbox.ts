/**
 * THE AGENDA ANSWER OUTBOX (F7974, PR 5): an answer the owner gives is first kept on THIS device, under the request id it
 * will travel under, and only then sent. A phone on a bad link therefore never loses an answer to a dropped request, and
 * never types one twice: the id is minted ONCE per answer, so a resend after a blackout, a reload or a Retry is the same
 * request, and the daemon answers a repeat from its first result (`replayed: true`, PR 4) instead of applying it again.
 *
 * It copies the shape of Conversation's send outbox on purpose (plan R6: ~150 duplicated lines keep each plugin whole).
 *
 *   - ONE IN FLIGHT PER FERRET, IN ORDER: a ferret's answers leave oldest first, and one that cannot leave holds the ones
 *     behind it. Ferrets are independent of each other.
 *   - A FAILURE THAT SAYS NOTHING ABOUT THE ANSWER (no carrier, a timeout, a busy or restarting machine, a locked one)
 *     keeps it queued and tries again by full-jitter backoff (1 s base, 60 s cap), and at every moment it could now get
 *     through (`drainDaemon`: the browser is online, the event feed is live again).
 *   - AN ANSWER THE DAEMON REFUSED (`409 ask_changed`, any other 4xx) is over: it says the daemon's own words and stops.
 *
 * What is stored is what was sent: the request body (an answer's text, its option, attachment ids) beside the ids that say
 * where it goes. No credential, no token and nothing from the answer ever reaches a log from here.
 */

import { RECORD_FORMAT } from '../../shell.ts';

/** What one answer asks of the daemon: a board action (`POST …/agenda`) or "send the held answers now" (`…/replies`). */
export interface AgendaOutboxRequest {
  readonly route: 'act' | 'replies';
  /** The validated body of an `act`; empty for `replies`. Plain JSON, so it survives IndexedDB and a reload. */
  readonly body: unknown;
}

export interface AgendaOutboxEntry {
  /** The stored shape: an entry of another format is read as absent. */
  readonly format: typeof RECORD_FORMAT;
  /** The answer's request id: the daemon's idempotency key. Minted once, never again. */
  readonly id: string;
  readonly daemonId: string;
  /** The board it is for: a ferret's id, or the machine's own agenda id. */
  readonly ferretId: string;
  /** The item the answer is about, for the card that says it is queued. */
  readonly itemId?: string;
  readonly request: AgendaOutboxRequest;
  readonly createdAt: string;
  /** Orders entries made in the same millisecond, and survives a reload. */
  readonly seq: number;
}

/** Where entries are kept: IndexedDB in a browser, a Map in a test. */
export interface AgendaOutboxBackend {
  all(): Promise<readonly AgendaOutboxEntry[]>;
  put(entry: AgendaOutboxEntry): Promise<void>;
  delete(id: string): Promise<void>;
}

export class MemoryAgendaOutboxBackend implements AgendaOutboxBackend {
  readonly #entries = new Map<string, AgendaOutboxEntry>();
  async all(): Promise<readonly AgendaOutboxEntry[]> {
    return [...this.#entries.values()];
  }
  async put(entry: AgendaOutboxEntry): Promise<void> {
    this.#entries.set(entry.id, entry);
  }
  async delete(id: string): Promise<void> {
    this.#entries.delete(id);
  }
}

/** How a machine is asked: ONE entry, under its own request id. Resolves with the daemon's raw answer. */
interface AgendaOutboxSender {
  send(entry: AgendaOutboxEntry): Promise<unknown>;
}

/** The sender for a machine, or `null` when this browser has no way to reach it right now. */
export type AgendaOutboxResolve = (daemonId: string) => AgendaOutboxSender | null;

/** Where an entry stands: waiting for the signal, or being sent this moment. */
type AgendaOutboxPhase = 'queued' | 'sending';

export interface AgendaOutboxStanding extends AgendaOutboxEntry {
  readonly phase: AgendaOutboxPhase;
}

/** An answer the daemon refused after it was queued, for a person who may no longer be looking at its card. */
export interface AgendaOutboxRefusal {
  readonly id: string;
  readonly daemonId: string;
  readonly ferretId: string;
  readonly itemId?: string;
  /** The daemon's own words. */
  readonly message: string;
}

/** The base and the cap of the backoff between tries of a ferret whose answer could not leave. */
const OUTBOX_BACKOFF_BASE_MS = 1_000;
const OUTBOX_BACKOFF_CAP_MS = 60_000;

/** The wait before the try after `failures` failed tries in a row (at least one): uniform in `[0, min(cap, base × 2^(n-1))]`. */
export const backoffDelay = (
  failures: number,
  random: () => number,
  baseMs: number = OUTBOX_BACKOFF_BASE_MS,
  capMs: number = OUTBOX_BACKOFF_CAP_MS,
): number => Math.round(random() * Math.min(capMs, baseMs * 2 ** Math.max(0, failures - 1)));

const statusOf = (error: unknown): number | undefined => {
  let current = error;
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    const status = (current as { readonly status?: unknown }).status;
    if (typeof status === 'number') return status;
    current = (current as { readonly cause?: unknown }).cause;
  }
  return undefined;
};

/**
 * A failure that says nothing about the answer: no answer at all (a dropped session, a timeout, a thrown non-object), the
 * client's own refusal before sending (`0`), a machine that asks for a sign-in or an unlock (401), asked too early or too
 * often (408/425/429) or failing on its side (5xx). Every other status is the daemon having read the answer and said no:
 * waiting would not change it — a 403 (this device's grant does not allow answers) included, which stops and says why.
 */
export const isWaitingFailure = (error: unknown): boolean => {
  const status = statusOf(error);
  if (status === undefined) return true;
  return status === 0 || status === 401 || status === 408 || status === 425 || status === 429 || status >= 500;
};

const reasonOf = (error: unknown): string =>
  error instanceof Error && error.message !== '' ? error.message : 'The machine did not accept this answer.';

/** What a caller waiting on an answer is told when its machine is unpaired before the answer got through. */
class AgendaOutboxWiped extends Error {
  constructor() {
    super('That machine is no longer paired with this browser.');
    this.name = 'AgendaOutboxWiped';
  }
}

const order = (a: AgendaOutboxEntry, b: AgendaOutboxEntry): number =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.seq - b.seq;

const ferretKey = (daemonId: string, ferretId: string): string => `${daemonId}\u0000${ferretId}`;

export interface AgendaOutboxOptions {
  readonly backend: AgendaOutboxBackend;
  readonly resolve: AgendaOutboxResolve;
  readonly mintId?: () => string;
  readonly now?: () => number;
  readonly random?: () => number;
  readonly baseMs?: number;
  readonly capMs?: number;
  readonly setTimer?: (run: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  /** An answer that reached the daemon with nobody waiting on it (it was queued before a reload): its machine's boards moved. */
  readonly onAcknowledged?: (entry: AgendaOutboxEntry, answer: unknown) => void;
}

export interface AgendaOutboxSubmit {
  readonly daemonId: string;
  readonly ferretId: string;
  readonly itemId?: string;
  readonly request: AgendaOutboxRequest;
}

/**
 * A submitted answer: `settled` is the daemon's raw answer (or its refusal), however long the signal takes to come back.
 * `queued` ends only if a try left the answer waiting for the signal (or its machine was unpaired): a caller that must not
 * hold other work behind a signal that may take minutes (a board read) stops waiting there.
 */
export interface AgendaOutboxSubmission {
  readonly id: string;
  readonly settled: Promise<unknown>;
  readonly queued: Promise<void>;
}

interface Waiter {
  readonly resolve: (answer: unknown) => void;
  readonly reject: (reason: unknown) => void;
  readonly queued: () => void;
}

export class AgendaOutbox {
  readonly #backend: AgendaOutboxBackend;
  readonly #resolve: AgendaOutboxResolve;
  readonly #mintId: () => string;
  readonly #clock: () => number;
  readonly #random: () => number;
  readonly #baseMs: number;
  readonly #capMs: number;
  readonly #setTimer: (run: () => void, ms: number) => unknown;
  readonly #clearTimer: (handle: unknown) => void;
  readonly #onAcknowledged: ((entry: AgendaOutboxEntry, answer: unknown) => void) | undefined;
  readonly #entries = new Map<string, AgendaOutboxEntry>();
  readonly #waiters = new Map<string, Waiter>();
  readonly #listeners = new Set<() => void>();
  /** The drain running for a ferret, so a second ask joins it instead of racing it. */
  readonly #flights = new Map<string, Promise<void>>();
  /** The id each ferret's drain is sending right now. */
  readonly #sending = new Map<string, string>();
  /** Failed tries in a row, per ferret; a moment the signal came back resets it. */
  readonly #failures = new Map<string, number>();
  readonly #timers = new Map<string, unknown>();
  #refusals: readonly AgendaOutboxRefusal[] = [];
  #snapshot: readonly AgendaOutboxStanding[] = [];
  #seq = 0;
  #loaded: Promise<void> | null = null;
  #stopped = false;

  constructor(options: AgendaOutboxOptions) {
    this.#backend = options.backend;
    this.#resolve = options.resolve;
    this.#mintId = options.mintId ?? (() => crypto.randomUUID());
    this.#clock = options.now ?? Date.now;
    this.#random = options.random ?? Math.random;
    this.#baseMs = options.baseMs ?? OUTBOX_BACKOFF_BASE_MS;
    this.#capMs = options.capMs ?? OUTBOX_BACKOFF_CAP_MS;
    this.#setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.#clearTimer = options.clearTimer ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.#onAcknowledged = options.onAcknowledged;
  }

  /** Reads what a previous page left behind, and tries it at once. */
  start(): Promise<void> {
    return this.load().then(() => this.drainAll());
  }

  /** Reads what a previous page left behind. A backend that cannot be read is an empty outbox. */
  load(): Promise<void> {
    this.#loaded ??= this.#backend.all().then(
      stored => {
        for (const entry of stored) {
          if (this.#entries.has(entry.id)) continue;
          this.#entries.set(entry.id, entry);
          this.#seq = Math.max(this.#seq, entry.seq);
        }
        this.#publish();
      },
      () => undefined,
    );
    return this.#loaded;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Every answer still on its way, oldest first. The same array until something changes. */
  snapshot = (): readonly AgendaOutboxStanding[] => this.#snapshot;

  /** The answers the daemon refused after they were queued, until the person dismisses them. */
  refusals = (): readonly AgendaOutboxRefusal[] => this.#refusals;

  dismissRefusal(id: string): void {
    this.#refusals = this.#refusals.filter(refusal => refusal.id !== id);
    this.#notify();
  }

  /**
   * Keeps the answer on this device under a fresh request id, then sends it. `settled` ends with the daemon's answer, or its
   * refusal — and not before a try got through, however long the signal takes to come back (`queued` says it is waiting).
   */
  async submit(input: AgendaOutboxSubmit): Promise<AgendaOutboxSubmission> {
    await this.load();
    this.#seq += 1;
    const entry: AgendaOutboxEntry = {
      format: RECORD_FORMAT,
      id: this.#mintId(),
      daemonId: input.daemonId,
      ferretId: input.ferretId,
      ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
      request: input.request,
      createdAt: new Date(this.#clock()).toISOString(),
      seq: this.#seq,
    };
    let queued: () => void = () => undefined;
    const queuedPromise = new Promise<void>(resolve => {
      queued = resolve;
    });
    const settled = new Promise<unknown>((resolve, reject) => {
      this.#waiters.set(entry.id, { resolve, reject, queued });
    });
    // A refusal nobody awaits (the caller went away) must not surface as an unhandled rejection.
    settled.catch(() => undefined);
    this.#entries.set(entry.id, entry);
    this.#publish();
    try {
      await this.#backend.put(entry);
    } catch {
      // Not stored (no IndexedDB, private window): it still goes out from this tab, as a send always did.
    }
    void this.drain(entry.daemonId, entry.ferretId);
    return { id: entry.id, settled, queued: queuedPromise };
  }

  /** The signal may be back: forget the backoff and send every waiting ferret's answers now. */
  drainAll(): Promise<void> {
    const ferrets = new Map<string, { daemonId: string; ferretId: string }>();
    for (const entry of this.#entries.values())
      ferrets.set(ferretKey(entry.daemonId, entry.ferretId), { daemonId: entry.daemonId, ferretId: entry.ferretId });
    return Promise.all(
      [...ferrets.values()].map(({ daemonId, ferretId }) => this.drain(daemonId, ferretId, true)),
    ).then(() => undefined);
  }

  /** The machine may be reachable again (its feed is live, the browser is online): send what waits for it now. */
  async drainDaemon(daemonId: string): Promise<void> {
    await this.load();
    const ferrets = new Set<string>();
    for (const entry of this.#entries.values()) if (entry.daemonId === daemonId) ferrets.add(entry.ferretId);
    await Promise.all([...ferrets].map(ferretId => this.drain(daemonId, ferretId, true)));
  }

  /** Sends one ferret's answers in order, stopping at the first that cannot leave. `signal`: the signal itself came back. */
  drain(daemonId: string, ferretId: string, signal = false): Promise<void> {
    const key = ferretKey(daemonId, ferretId);
    if (signal) {
      this.#failures.delete(key);
      this.#cancelTimer(key);
    }
    const running = this.#flights.get(key);
    if (running !== undefined) return running;
    const flight = this.#drainFerret(daemonId, ferretId).finally(() => {
      this.#flights.delete(key);
      this.#sending.delete(key);
      this.#publish();
    });
    this.#flights.set(key, flight);
    return flight;
  }

  async #drainFerret(daemonId: string, ferretId: string): Promise<void> {
    await this.load();
    const key = ferretKey(daemonId, ferretId);
    this.#cancelTimer(key);
    while (!this.#stopped) {
      const next = [...this.#entries.values()]
        .filter(entry => entry.daemonId === daemonId && entry.ferretId === ferretId)
        .sort(order)[0];
      if (next === undefined) return;
      const sender = this.#resolve(daemonId);
      if (sender === null) {
        // Nothing to dial with: hold, and look again by backoff in case no trigger comes.
        this.#waiters.get(next.id)?.queued();
        this.#retryLater(key, daemonId, ferretId);
        return;
      }
      this.#sending.set(key, next.id);
      this.#publish();
      let answer: unknown;
      try {
        answer = await sender.send(next);
      } catch (failure) {
        // The entry may have been wiped (an unpair) while it was in flight: nothing more to say about it.
        if (!this.#entries.has(next.id)) return;
        this.#sending.delete(key);
        if (isWaitingFailure(failure)) {
          this.#waiters.get(next.id)?.queued();
          this.#retryLater(key, daemonId, ferretId);
          this.#publish();
          return;
        }
        await this.#refuse(next, failure);
        continue;
      }
      this.#sending.delete(key);
      if (!this.#entries.has(next.id)) return;
      this.#failures.delete(key);
      await this.#finish(next);
      const waiter = this.#waiters.get(next.id);
      this.#waiters.delete(next.id);
      if (waiter === undefined) this.#onAcknowledged?.(next, answer);
      else waiter.resolve(answer);
    }
  }

  async #refuse(entry: AgendaOutboxEntry, failure: unknown): Promise<void> {
    const message = reasonOf(failure);
    await this.#finish(entry);
    const waiter = this.#waiters.get(entry.id);
    this.#waiters.delete(entry.id);
    if (waiter === undefined) {
      this.#refusals = [
        ...this.#refusals,
        {
          id: entry.id,
          daemonId: entry.daemonId,
          ferretId: entry.ferretId,
          ...(entry.itemId === undefined ? {} : { itemId: entry.itemId }),
          message,
        },
      ];
      this.#notify();
      return;
    }
    // The daemon's own refusal, as it came: the caller reads its status, code and words.
    waiter.reject(failure);
  }

  /** The entry is over (answered or refused): out of memory and out of storage. */
  async #finish(entry: AgendaOutboxEntry): Promise<void> {
    this.#entries.delete(entry.id);
    this.#publish();
    try {
      await this.#backend.delete(entry.id);
    } catch {
      // A row that could not be deleted is sent once more after a reload, and the daemon's receipt answers it.
    }
  }

  #retryLater(key: string, daemonId: string, ferretId: string): void {
    const failures = (this.#failures.get(key) ?? 0) + 1;
    this.#failures.set(key, failures);
    this.#cancelTimer(key);
    if (this.#stopped) return;
    this.#timers.set(
      key,
      this.#setTimer(
        () => {
          this.#timers.delete(key);
          void this.drain(daemonId, ferretId);
        },
        backoffDelay(failures, this.#random, this.#baseMs, this.#capMs),
      ),
    );
  }

  #cancelTimer(key: string): void {
    const handle = this.#timers.get(key);
    if (handle !== undefined) this.#clearTimer(handle);
    this.#timers.delete(key);
  }

  /**
   * The person unpaired this machine: its answers are not theirs to send any more. They leave memory AND storage, the
   * ones waiting on them are refused, and nothing already in flight lands anywhere. Only the person's own unpair calls
   * this — never a closed session, which a relay can forge (O2).
   */
  async wipe(daemonId: string): Promise<void> {
    await this.load();
    const gone = [...this.#entries.values()].filter(entry => entry.daemonId === daemonId);
    for (const entry of gone) {
      this.#entries.delete(entry.id);
      const waiter = this.#waiters.get(entry.id);
      this.#waiters.delete(entry.id);
      waiter?.queued();
      waiter?.reject(new AgendaOutboxWiped());
    }
    for (const key of [...this.#timers.keys()]) if (key.startsWith(`${daemonId}\u0000`)) this.#cancelTimer(key);
    for (const key of [...this.#failures.keys()]) if (key.startsWith(`${daemonId}\u0000`)) this.#failures.delete(key);
    this.#refusals = this.#refusals.filter(refusal => refusal.daemonId !== daemonId);
    this.#publish();
    await Promise.all(gone.map(entry => this.#backend.delete(entry.id).catch(() => undefined)));
  }

  /** Stops every timer; nothing is sent again from this outbox. */
  stop(): void {
    this.#stopped = true;
    for (const key of [...this.#timers.keys()]) this.#cancelTimer(key);
    this.#listeners.clear();
  }

  #publish(): void {
    const sending = new Set(this.#sending.values());
    this.#snapshot = [...this.#entries.values()]
      .sort(order)
      .map(entry => ({ ...entry, phase: sending.has(entry.id) ? ('sending' as const) : ('queued' as const) }));
    this.#notify();
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

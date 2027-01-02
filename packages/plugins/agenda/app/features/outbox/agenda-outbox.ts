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
 *   - `409 in_flight` is the retry of an answer whose first attempt is STILL RUNNING on the daemon (a dropped response, a
 *     second tab): it waits and tries again under the SAME id, exactly like a timeout. It is never a refusal.
 *   - `409 outcome_unknown` is the daemon saying the first attempt may have happened and it cannot say what it answered (it
 *     restarted mid-answer, or the answer was too big to keep). The entry is over WITHOUT a new id and WITHOUT a refusal: it
 *     settles as {@link MAY_HAVE_APPLIED} and the caller reads the route the daemon names (the board) and shows it.
 *   - AN ANSWER THE DAEMON REFUSED (`409 ask_changed`, any other 4xx) is never sent again. When its caller is gone, or left at once
 *     (`leaves`), its row STAYS on this device with the daemon's words and the owner's own (`refused`, `drafts`) until the owner has
 *     seen it ({@link AgendaOutbox.dismissRefusal}): a page that closes on the press must not lose what the machine did not take.
 *
 * What is stored is what was sent: the request body (an answer's text, its option, attachment ids) beside the ids that say
 * where it goes. No credential, no token and nothing from the answer ever reaches a log from here.
 */

import type { ToldReply } from '@ferretry/core-asks/contract/v2';
import { NOT_SURE } from '../../lib/answer-words.ts';
import { RECORD_FORMAT } from '../../shell.ts';
import { HeldAnswers } from './held-answers.ts';

/**
 * What one answer asks of the daemon: a board action (`act`: `POST …/agenda`, or the machine agenda's own route), or the reply to
 * the round of an agenda object (`round`: `POST /v1/agendas/:id/answer`, under the etag of the round that was on screen).
 */
export interface AgendaOutboxRequest {
  /** `more`: one more line on an item that was answered a moment ago. It is no answer, and goes after the answer. */
  /** `words`: words on an item that is open and that they do not answer: from then on it is with its ferret, and its buttons stay. */
  readonly route: 'act' | 'round' | 'more' | 'words';
  /** The body of the act. Plain JSON, so it survives IndexedDB and a reload. */
  readonly body: unknown;
}

/**
 * The format of a row an app from before the rounds must leave alone: a reply to a round or a line after it (it would send it to the wrong route), and a
 * refused answer (it would send it again). That app reads any format but its own as absent.
 */
export const LATER_ROW_FORMAT = 2 as const;

export interface AgendaOutboxEntry {
  /** The stored shape: an entry of another format is read as absent. */
  readonly format: typeof RECORD_FORMAT | typeof LATER_ROW_FORMAT;
  /** The answer's request id: the daemon's idempotency key. Minted once, never again. */
  readonly id: string;
  readonly daemonId: string;
  /** The board it is for: a ferret's id, or the machine's own agenda id. */
  readonly ferretId: string;
  /** The item the answer is about, for the card that says it is queued. */
  readonly itemId?: string;
  /** The item's title, for a line about an answer whose item is in no list any more. */
  readonly title?: string;
  readonly request: AgendaOutboxRequest;
  /** What a ferret will be told of it, worked out at the press from the item as it was read: drawn in that ferret's chat (`device-replies.ts`). */
  readonly told?: ToldReply;
  /** The owner's own words and picks that went with it, by the key they are kept under on this device: put back when it is refused. */
  readonly drafts?: Readonly<Record<string, string>>;
  /** The daemon said no: in its words. The row is never sent again, and stays until the owner has seen it. */
  readonly refused?: string;
  /** Not sent before this instant (ISO), so an Undo can still take it back (`held-answers.ts`). */
  readonly notBefore?: string;
  readonly createdAt: string;
  /** Orders entries made in the same millisecond, and survives a reload. */
  readonly seq: number;
}

/** Where entries are kept: IndexedDB in a browser, a Map in a test. */
export interface AgendaOutboxBackend {
  /** False for a store that does not outlive the page (no IndexedDB): a put to it keeps nothing, so no card promises it. */
  readonly durable?: boolean;
  all(): Promise<readonly AgendaOutboxEntry[]>;
  put(entry: AgendaOutboxEntry): Promise<void>;
  delete(id: string): Promise<void>;
}

/** The format of {@link LandedRow}: every outbox reads a row of another format than its own as absent, so none ever sends one. */
export const LANDED_ROW_FORMAT = 3 as const;

/**
 * An answer the machine has taken and whose message the ferret's chat has not shown yet (`device-replies.ts`), kept so a reload does not take it
 * out of the chat. It holds the message alone, never the answer: that is over.
 */
export interface LandedRow {
  readonly format: typeof LANDED_ROW_FORMAT;
  /** `landed:<the answer's own id>`: never the id of an answer. */
  readonly id: string;
  readonly daemonId: string;
  readonly createdAt: string;
  readonly told: ToldReply;
  /** The machine said yes; else nobody knows. */
  readonly sure: boolean;
  /** When its try was over, in milliseconds. */
  readonly since: number;
}

/** Where the landed ones are kept: beside the answers, in the same store. */
export interface LandedStore {
  landed(): Promise<readonly LandedRow[]>;
  keepLanded(row: LandedRow): Promise<void>;
  dropLanded(id: string): Promise<void>;
}

export class MemoryAgendaOutboxBackend implements AgendaOutboxBackend, LandedStore {
  readonly #entries = new Map<string, AgendaOutboxEntry>();
  readonly #landed = new Map<string, LandedRow>();
  /** A test stands this in for a durable store; the browser's fallback (no IndexedDB) says `durable: false`. */
  constructor(readonly durable: boolean = true) {}
  async all(): Promise<readonly AgendaOutboxEntry[]> {
    return [...this.#entries.values()];
  }
  async put(entry: AgendaOutboxEntry): Promise<void> {
    this.#entries.set(entry.id, entry);
  }
  async delete(id: string): Promise<void> {
    this.#entries.delete(id);
  }
  async landed(): Promise<readonly LandedRow[]> {
    return [...this.#landed.values()];
  }
  async keepLanded(row: LandedRow): Promise<void> {
    this.#landed.set(row.id, row);
  }
  async dropLanded(id: string): Promise<void> {
    this.#landed.delete(id);
  }
}

/**
 * A lock shared by every tab of this browser, by name: `run` holds it for the whole of `task`. The browser's Web Locks
 * (`navigator.locks`), where it has them; a test hands one over to stand for two tabs.
 */
export interface AgendaOutboxLocks {
  /** `onBusy` is called once if another holder has the lock and this call must wait for it. */
  run<T>(name: string, task: () => Promise<T>, onBusy?: () => void): Promise<T>;
}

/** The browser's cross-tab lock, or `null` where there is none (the outbox then only guards its own page). */
export const browserAgendaOutboxLocks = (
  source: { readonly locks?: unknown } | undefined = (
    globalThis as { readonly navigator?: { readonly locks?: unknown } }
  ).navigator,
): AgendaOutboxLocks | null => {
  try {
    const locks = source?.locks as { request?: unknown } | undefined;
    if (locks === undefined || typeof locks.request !== 'function') return null;
    const request = locks.request.bind(locks) as <T>(
      name: string,
      ...rest: [() => Promise<T>] | [{ readonly ifAvailable: true }, (lock: unknown) => Promise<T>]
    ) => Promise<T>;
    return {
      run: async (name, task, onBusy) => {
        // Ask without waiting first, so a lock another tab holds for a long time is SAID, not silently waited on.
        const taken = await request<{ readonly result: unknown } | null>(name, { ifAvailable: true }, async lock =>
          lock === null ? null : { result: await task() },
        );
        if (taken !== null) return taken.result as never;
        onBusy?.();
        return await request(name, task);
      },
    };
  } catch {
    return null;
  }
};

/**
 * What a waiting caller is told when ANOTHER tab sent its answer first (it was in the shared store, and that tab took it):
 * there is no daemon answer to apply, so the caller reads the board again.
 */
export const SETTLED_ELSEWHERE: unique symbol = Symbol('agenda-outbox-settled-elsewhere');

/**
 * What a waiting caller is told when the daemon said the answer MAY have been applied (`409 outcome_unknown`): there is no
 * answer to apply, the caller reads the board (the daemon's `reconcile` route) and shows "may have applied — here is the board".
 */
export const MAY_HAVE_APPLIED: unique symbol = Symbol('agenda-outbox-may-have-applied');

/** What a waiting caller is told when the owner took the answer back before it was sent: the machine never heard of it. */
export const TAKEN_BACK: unique symbol = Symbol('agenda-outbox-taken-back');

/** How a machine is asked: ONE entry, under its own request id. Resolves with the daemon's raw answer. */
interface AgendaOutboxSender {
  /** `signal` aborts when this try has waited past its deadline: the request must end then. */
  send(entry: AgendaOutboxEntry, signal?: AbortSignal): Promise<unknown>;
}

/** The sender for a machine, or `null` when this browser has no way to reach it right now. */
export type AgendaOutboxResolve = (daemonId: string) => AgendaOutboxSender | null;

/** Where an entry stands: waiting for the signal, or being sent this moment. */
type AgendaOutboxPhase = 'queued' | 'sending';

export interface AgendaOutboxStanding extends AgendaOutboxEntry {
  readonly phase: AgendaOutboxPhase;
  /** False when this device could not store the answer: it goes out only while this page stays open. */
  readonly kept: boolean;
  /** It waits a few seconds for an Undo: that is no answer that cannot leave. */
  readonly held: boolean;
  /** A try could not leave, or another tab sends first: it waits for the next one. */
  readonly waits: boolean;
}

/** Where an entry stands with storage: being written, written (another tab can see it), or not storable. */
type Commit = 'saving' | 'saved' | 'memory-only';

/** An answer the daemon refused after it was queued, for a person who may no longer be looking at its card. */
export interface AgendaOutboxRefusal {
  readonly id: string;
  readonly daemonId: string;
  readonly ferretId: string;
  readonly itemId?: string;
  readonly title?: string;
  /** The daemon's own words. */
  readonly message: string;
  readonly told?: ToldReply;
  readonly createdAt: string;
  /** It was a further line on an item that stays answered. */
  readonly more?: true;
}

/** The base and the cap of the backoff between tries of a ferret whose answer could not leave. */
const OUTBOX_BACKOFF_BASE_MS = 1_000;
const OUTBOX_BACKOFF_CAP_MS = 60_000;
/** How long one try may wait for the daemon's answer before it is abandoned (a retryable failure, same request id). */
const OUTBOX_SEND_TIMEOUT_MS = 30_000;

/** A try that waited past its deadline: no answer, so it says nothing about the answer and is tried again. */
class AgendaOutboxSendTimeout extends Error {
  constructor() {
    super('The machine did not answer in time.');
    this.name = 'AgendaOutboxSendTimeout';
  }
}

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

const codeOf = (error: unknown): string | undefined => {
  let current = error;
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    const code = (current as { readonly code?: unknown }).code;
    if (typeof code === 'string') return code;
    current = (current as { readonly cause?: unknown }).cause;
  }
  return undefined;
};

/** The daemon says the first attempt of this very request id may have happened and it cannot say what it answered. */
const isOutcomeUnknown = (error: unknown): boolean => statusOf(error) === 409 && codeOf(error) === 'outcome_unknown';

/**
 * A failure that says nothing about the answer: no answer at all (a dropped session, a timeout, a thrown non-object), the
 * client's own refusal before sending (`0`), a machine that asks for a sign-in or an unlock (401), asked too early or too
 * often (408/425/429), failing on its side (5xx) or still applying the first attempt of this same id (`409 in_flight`). Every other status is the daemon having read the answer and said no:
 * waiting would not change it — a 403 (this device's grant does not allow answers) included, which stops and says why.
 */
export const isWaitingFailure = (error: unknown): boolean => {
  const status = statusOf(error);
  if (status === undefined) return true;
  if (status === 409) return codeOf(error) === 'in_flight';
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
  /** How long one send may wait for its answer before it is aborted and tried again (default 30 s). */
  readonly sendTimeoutMs?: number;
  readonly setTimer?: (run: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  /**
   * Taken per daemon + ferret around a drain, so two tabs never send the same row or one ferret's rows out of order. Default:
   * the browser's Web Locks; `null` (or a browser without them) keeps the single-tab behaviour.
   */
  readonly locks?: AgendaOutboxLocks | null;
  /**
   * The try of an answer is over and its row is about to leave, told before anybody hears that it left. `sure`: the machine answered yes, with
   * `answer`; else nobody knows (it may have applied, or another tab sent it). A refusal is not told here.
   */
  readonly onOver?: (entry: AgendaOutboxEntry, answer: unknown, sure: boolean) => void;
  /** An answer that reached the daemon with nobody waiting on it (it was queued before a reload): its machine's boards moved. */
  readonly onAcknowledged?: (entry: AgendaOutboxEntry, answer: unknown) => void;
  /** An answer whose caller is gone, or left at once, was refused: its item belongs back in the lists, with the words that went with it. */
  readonly onRefused?: (entry: AgendaOutboxEntry) => void;
  /** The owner took an answer back before it was sent: told before anybody hears that it is gone, so the item is back in its lists by then. */
  readonly onTakenBack?: (entry: AgendaOutboxEntry) => void;
}

export interface AgendaOutboxSubmit {
  readonly daemonId: string;
  readonly ferretId: string;
  readonly itemId?: string;
  readonly title?: string;
  readonly drafts?: Readonly<Record<string, string>>;
  readonly request: AgendaOutboxRequest;
  /** What a ferret will be told of it, by the request id it goes under. */
  readonly told?: (requestId: string) => ToldReply | undefined;
  /** The screen that gave it goes on at once: a refusal is kept on this device for the owner, whoever else hears it. */
  readonly leaves?: boolean;
  /** Keeps it on this device this long before it is sent, so it can be taken back. Never where nothing outlives the page. */
  readonly holdMs?: number;
}

/**
 * A submitted answer: `settled` is the daemon's raw answer (or its refusal), however long the signal takes to come back.
 * `queued` ends only if a try left the answer waiting for the signal (or its machine was unpaired): a caller that must not
 * hold other work behind a signal that may take minutes (a board read) stops waiting there.
 */
export interface AgendaOutboxSubmission {
  readonly id: string;
  /** Whether it is on this device now: `false` where nothing outlives the page, so a screen must not leave it behind. */
  readonly kept: boolean;
  readonly settled: Promise<unknown>;
  readonly queued: Promise<void>;
}

interface Waiter {
  readonly resolve: (answer: unknown) => void;
  readonly reject: (reason: unknown) => void;
  readonly queued: () => void;
  readonly leaves: boolean;
}

export class AgendaOutbox {
  readonly #backend: AgendaOutboxBackend;
  readonly #resolve: AgendaOutboxResolve;
  readonly #mintId: () => string;
  readonly #clock: () => number;
  readonly #random: () => number;
  readonly #baseMs: number;
  readonly #capMs: number;
  readonly #sendTimeoutMs: number;
  readonly #setTimer: (run: () => void, ms: number) => unknown;
  readonly #clearTimer: (handle: unknown) => void;
  readonly #onOver: ((entry: AgendaOutboxEntry, answer: unknown, sure: boolean) => void) | undefined;
  readonly #onAcknowledged: ((entry: AgendaOutboxEntry, answer: unknown) => void) | undefined;
  readonly #onRefused: ((entry: AgendaOutboxEntry) => void) | undefined;
  readonly #onTakenBack: ((entry: AgendaOutboxEntry) => void) | undefined;
  readonly #locks: AgendaOutboxLocks | null;
  readonly #entries = new Map<string, AgendaOutboxEntry>();
  /** Whether each entry is stored yet: nothing leaves before its row is durable (or known to be unstorable). */
  readonly #commits = new Map<string, Commit>();
  /** Ids this page has finished or wiped: a stale read of the shared store must never bring one back. */
  readonly #gone = new Set<string>();
  readonly #waiters = new Map<string, Waiter>();
  readonly #listeners = new Set<() => void>();
  /** The drain running for a ferret, so a second ask joins it instead of racing it. */
  readonly #flights = new Map<string, Promise<void>>();
  /** The id each ferret's drain is sending right now. */
  readonly #sending = new Map<string, string>();
  /** Failed tries in a row, per ferret; a moment the signal came back resets it. */
  readonly #failures = new Map<string, number>();
  readonly #timers = new Map<string, unknown>();
  /**
   * Ferrets woken (a commit, a reconnect, a backoff timer, an offer) while their drain was running or LEAVING: the drain
   * cannot be trusted to look again, so a fresh one starts once it has cleared. The value: whether a wake was the signal.
   */
  readonly #wake = new Map<string, boolean>();
  /** Ferrets whose lock another tab holds: their answers count as queued while they wait for it. */
  readonly #busy = new Set<string>();
  /** The answers the daemon refused and the owner has not seen yet, by id: on this device, and never sent again. */
  readonly #refused = new Map<string, AgendaOutboxEntry>();
  /** The answers that wait a few seconds for an Undo. */
  readonly #held: HeldAnswers;
  #refusals: readonly AgendaOutboxRefusal[] = [];
  #snapshot: readonly AgendaOutboxStanding[] = [];
  #seq = 0;
  #loaded: Promise<void> | null = null;
  #stores = false;
  #stopped = false;

  constructor(options: AgendaOutboxOptions) {
    this.#backend = options.backend;
    this.#resolve = options.resolve;
    this.#mintId = options.mintId ?? (() => crypto.randomUUID());
    this.#clock = options.now ?? Date.now;
    this.#random = options.random ?? Math.random;
    this.#baseMs = options.baseMs ?? OUTBOX_BACKOFF_BASE_MS;
    this.#capMs = options.capMs ?? OUTBOX_BACKOFF_CAP_MS;
    this.#sendTimeoutMs = options.sendTimeoutMs ?? OUTBOX_SEND_TIMEOUT_MS;
    this.#setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.#clearTimer = options.clearTimer ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.#onOver = options.onOver;
    this.#onAcknowledged = options.onAcknowledged;
    this.#onRefused = options.onRefused;
    this.#locks = options.locks === undefined ? browserAgendaOutboxLocks() : options.locks;
    this.#held = new HeldAnswers({
      now: this.#clock,
      setTimer: this.#setTimer,
      clearTimer: this.#clearTimer,
      send: entry => {
        this.#publish();
        void this.drain(entry.daemonId, entry.ferretId);
      },
    });
    this.#onTakenBack = options.onTakenBack;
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
          this.#adopt(entry);
        }
        this.#stores = this.#backend.durable !== false;
        this.#publish();
      },
      () => undefined,
    );
    return this.#loaded;
  }

  /**
   * Whether this device is known to keep what it is given: its store was read, and has refused nothing. A screen then goes on in the very press and the row is
   * written behind it; only where that is not known it waits to hear (`kept`).
   */
  get stores(): boolean {
    return this.#stores;
  }

  /** A row from the store becomes an entry of this page, already stored. */
  #adopt(entry: AgendaOutboxEntry): void {
    // Refused here, and the store still holds the row without that mark (it could not be written): it is never sent again.
    if (this.#gone.has(entry.id) || this.#refused.has(entry.id)) return;
    if (entry.refused !== undefined) {
      this.#refusedElsewhere(entry);
      return;
    }
    if (this.#entries.has(entry.id)) return;
    this.#entries.set(entry.id, entry);
    this.#commits.set(entry.id, 'saved');
    this.#held.watch(entry);
    this.#seq = Math.max(this.#seq, entry.seq);
  }

  /** A row that says it was refused: by a page before this one, or by another tab while this one waited for it. */
  #refusedElsewhere(entry: AgendaOutboxEntry): void {
    this.#entries.delete(entry.id);
    this.#commits.delete(entry.id);
    this.#refused.set(entry.id, entry);
    const waiter = this.#waiters.get(entry.id);
    this.#waiters.delete(entry.id);
    waiter?.reject(new Error(entry.refused));
    // Read back after a reload too: the row may hold the only copy of the words that went with it.
    this.#onRefused?.(entry);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Every answer still on its way, oldest first. The same array until something changes. */
  snapshot = (): readonly AgendaOutboxStanding[] => this.#snapshot;

  /** The answers the daemon refused after they were queued, until the person dismisses them. They outlive a reload. */
  refusals = (): readonly AgendaOutboxRefusal[] => this.#refusals;

  /** The owner has seen it (or answers the item again): the row leaves this device. */
  dismissRefusal(id: string): void {
    if (!this.#refused.delete(id)) return;
    this.#gone.add(id);
    this.#publish();
    void this.#backend.delete(id).catch(() => undefined);
  }

  /**
   * Keeps the answer on this device under a fresh request id, then sends it. `settled` ends with the daemon's answer, or its
   * refusal — and not before a try got through, however long the signal takes to come back (`queued` says it is waiting).
   */
  async submit(input: AgendaOutboxSubmit): Promise<AgendaOutboxSubmission> {
    await this.load();
    this.#seq += 1;
    const id = this.#mintId();
    const told = input.told?.(id);
    let entry: AgendaOutboxEntry = {
      format: input.request.route === 'act' ? RECORD_FORMAT : LATER_ROW_FORMAT,
      id,
      daemonId: input.daemonId,
      ferretId: input.ferretId,
      ...(input.itemId === undefined ? {} : { itemId: input.itemId }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.drafts === undefined ? {} : { drafts: input.drafts }),
      request: input.request,
      ...(told === undefined ? {} : { told }),
      ...(input.holdMs === undefined || this.#backend.durable === false
        ? {}
        : { notBefore: new Date(this.#clock() + input.holdMs).toISOString() }),
      createdAt: new Date(this.#clock()).toISOString(),
      seq: this.#seq,
    };
    let queued!: () => void;
    const queuedPromise = new Promise<void>(resolve => {
      queued = resolve;
    });
    const settled = new Promise<unknown>((resolve, reject) => {
      this.#waiters.set(entry.id, { resolve, reject, queued, leaves: input.leaves === true });
    });
    // A refusal nobody awaits (the caller went away) must not surface as an unhandled rejection.
    settled.catch(() => undefined);
    this.#entries.set(entry.id, entry);
    this.#commits.set(entry.id, 'saving');
    // Another tab holds this ferret's lock: this answer waits for it too, and must not hold a board read meanwhile.
    if (this.#busy.has(ferretKey(entry.daemonId, entry.ferretId))) queued();
    this.#publish();
    // NOTHING LEAVES BEFORE ITS ROW IS DURABLE: a send that landed before the put could be lost with the page, and a
    // delete that ran before the put would leave a finished answer in the store. The drain holds at an entry still saving.
    let commit: Commit = 'saved';
    try {
      await this.#backend.put(entry);
      // A store that does not outlive the page (no IndexedDB) kept nothing: it goes out from this page alone.
      if (this.#backend.durable === false) commit = 'memory-only';
    } catch {
      // Not stored (no IndexedDB, private window): it still goes out from this tab, but no card promises it survives.
      this.#stores = false;
      commit = 'memory-only';
    }
    if (this.#entries.has(entry.id)) {
      // What no page after this one could send does not wait: it would be lost with the page.
      if (commit === 'memory-only' && entry.notBefore !== undefined) {
        const { notBefore: _never, ...now } = entry;
        entry = now;
        this.#entries.set(entry.id, entry);
      }
      this.#held.watch(entry);
      this.#commits.set(entry.id, commit);
      this.#publish();
    } else if (commit === 'saved') {
      // Wiped (or finished) while the put was open: the row it wrote must not outlive the entry.
      await this.#backend.delete(entry.id).catch(() => undefined);
    }
    void this.drain(entry.daemonId, entry.ferretId);
    return { id: entry.id, kept: commit === 'saved', settled, queued: queuedPromise };
  }

  /**
   * Takes back an answer that still waits for its instant: `true` when the machine will never hear of it, `false` when it is too late (it
   * is being sent, or another tab has sent it). Where its row cannot be taken off this device it stays an answer, and the failure is told.
   */
  async takeBack(id: string): Promise<boolean> {
    const entry = this.#entries.get(id);
    if (entry === undefined || !this.#held.holds(entry)) return false;
    // From here on this page never sends it, whatever wakes a drain meanwhile.
    this.#entries.delete(id);
    this.#gone.add(id);
    this.#held.forget(id);
    let here: boolean;
    try {
      here = (await this.#backend.all()).some(row => row.id === id);
      await this.#backend.delete(id);
    } catch (failure) {
      this.#gone.delete(id);
      this.#entries.set(id, entry);
      this.#held.watch(entry);
      this.#publish();
      void this.drain(entry.daemonId, entry.ferretId);
      throw failure;
    }
    this.#commits.delete(id);
    const waiter = this.#waiters.get(id);
    this.#waiters.delete(id);
    if (here) this.#onTakenBack?.(entry);
    this.#publish();
    waiter?.queued();
    waiter?.resolve(here ? TAKEN_BACK : SETTLED_ELSEWHERE);
    return here;
  }

  /** Nobody can press Undo any more (the page is hidden or closed): what waited for it is sent now. */
  sendHeld(): void {
    this.#held.letGo();
  }

  /** The signal may be back: forget the backoff and send every waiting ferret's answers now. */
  async drainAll(): Promise<void> {
    const ferrets = await this.#recoverable(() => true);
    await Promise.all(ferrets.map(({ daemonId, ferretId }) => this.drain(daemonId, ferretId, true)));
  }

  /** The machine may be reachable again (its feed is live, the browser is online): send what waits for it now. */
  async drainDaemon(daemonId: string): Promise<void> {
    await this.load();
    const ferrets = await this.#recoverable(entry => entry.daemonId === daemonId);
    await Promise.all(ferrets.map(({ ferretId }) => this.drain(daemonId, ferretId, true)));
  }

  /**
   * The ferrets a recovery must drain: the ones this page knows, plus the ones a FRESH read of the shared store names — a
   * row another tab saved (and then closed) is not in this page's memory, and `load` only ever read the store once. Which
   * rows are sent, and in which order, stays with each drain's own reconcile under the ferret's lock.
   */
  async #recoverable(
    wanted: (entry: AgendaOutboxEntry) => boolean,
  ): Promise<readonly { readonly daemonId: string; readonly ferretId: string }[]> {
    const ferrets = new Map<string, { readonly daemonId: string; readonly ferretId: string }>();
    const note = (entry: AgendaOutboxEntry): void => {
      if (wanted(entry)) ferrets.set(ferretKey(entry.daemonId, entry.ferretId), entry);
    };
    for (const entry of this.#entries.values()) note(entry);
    const stored = await this.#backend.all().catch((): readonly AgendaOutboxEntry[] => []);
    for (const row of stored) if (row.refused === undefined && !this.#gone.has(row.id)) note(row);
    return [...ferrets.values()].map(({ daemonId, ferretId }) => ({ daemonId, ferretId }));
  }

  /** Sends one ferret's answers in order, stopping at the first that cannot leave. `signal`: the signal itself came back. */
  drain(daemonId: string, ferretId: string, signal = false): Promise<void> {
    const key = ferretKey(daemonId, ferretId);
    const running = this.#flights.get(key);
    if (running !== undefined) {
      // ONE RULE for every wake-up: a drain running — or leaving, its lock not yet given back — may never look again, so it
      // is followed by a new one. A backoff timer stays until a drain really starts (and cancels it).
      this.#wake.set(key, (this.#wake.get(key) ?? false) || signal);
      return running;
    }
    if (signal) {
      this.#failures.delete(key);
      this.#cancelTimer(key);
    }
    const flight = this.#drainFerret(daemonId, ferretId).finally(() => {
      this.#busy.delete(key);
      this.#flights.delete(key);
      this.#sending.delete(key);
      this.#publish();
      const woken = this.#wake.get(key);
      this.#wake.delete(key);
      // A wake that is not the signal and finds a retry already set (the drain failed and backed off) has nothing to add.
      if (woken !== undefined && !this.#stopped && (woken || !this.#timers.has(key)))
        void this.drain(daemonId, ferretId, woken);
    });
    this.#flights.set(key, flight);
    return flight;
  }

  async #drainFerret(daemonId: string, ferretId: string): Promise<void> {
    await this.load();
    const key = ferretKey(daemonId, ferretId);
    this.#cancelTimer(key);
    // One drain per daemon + ferret across every tab of this browser: whoever holds the lock sends, the others wait.
    if (this.#locks === null) return this.#drainLocked(daemonId, ferretId);
    return this.#locks.run(
      `fy-agenda-outbox:${key}`,
      () => {
        this.#busy.delete(key);
        return this.#drainLocked(daemonId, ferretId);
      },
      () => {
        // Another tab is sending this ferret's answers, maybe for a long while: ours count as queued until it lets go.
        this.#busy.add(key);
        this.#hold(daemonId, ferretId);
      },
    );
  }

  /** The drain proper, with this ferret's lock held (or alone in its browser). */
  async #drainLocked(daemonId: string, ferretId: string): Promise<void> {
    const key = ferretKey(daemonId, ferretId);
    while (!this.#stopped) {
      // The store is the truth between tabs: what another tab sent while this one waited is gone, what it queued is ours to order.
      await this.#reconcile(daemonId, ferretId);
      const next = [...this.#entries.values()]
        // One that waits for an Undo is passed over: it goes by itself when its time has come, and holds nobody up.
        .filter(entry => entry.daemonId === daemonId && entry.ferretId === ferretId && !this.#held.holds(entry))
        .sort(order)[0];
      if (next === undefined) return;
      // The head is still being written: it goes (and what is behind it) once the write lands, which wakes a drain again.
      if (this.#commits.get(next.id) === 'saving') return;
      const sender = this.#resolve(daemonId);
      if (sender === null) {
        // Nothing to dial with: hold, and look again by backoff in case no trigger comes.
        this.#hold(daemonId, ferretId);
        this.#retryLater(key, daemonId, ferretId);
        return;
      }
      this.#sending.set(key, next.id);
      this.#publish();
      let answer: unknown;
      try {
        answer = await this.#attempt(sender, next);
      } catch (failure) {
        // The entry may have been wiped (an unpair) while it was in flight: nothing more to say about it.
        if (!this.#entries.has(next.id)) return;
        this.#sending.delete(key);
        if (isWaitingFailure(failure)) {
          this.#hold(daemonId, ferretId);
          this.#retryLater(key, daemonId, ferretId);
          this.#publish();
          return;
        }
        if (isOutcomeUnknown(failure)) {
          // May have applied: over, and never sent again. Nobody knows, so the words stay and the owner is told, as for a refusal.
          const waiter = this.#waiters.get(next.id);
          this.#waiters.delete(next.id);
          waiter?.queued();
          this.#onOver?.(next, undefined, false);
          if (waiter === undefined || waiter.leaves) await this.#keepRefused(next, NOT_SURE);
          else await this.#finish(next);
          waiter?.resolve(MAY_HAVE_APPLIED);
          continue;
        }
        await this.#refuse(next, failure);
        continue;
      }
      this.#sending.delete(key);
      if (!this.#entries.has(next.id)) return;
      this.#failures.delete(key);
      this.#onOver?.(next, answer, true);
      await this.#finish(next);
      const waiter = this.#waiters.get(next.id);
      this.#waiters.delete(next.id);
      if (waiter === undefined) this.#onAcknowledged?.(next, answer);
      else waiter.resolve(answer);
    }
  }

  /** One send with a deadline: past it the request is aborted and the try fails as a timeout (waiting, same request id). */
  async #attempt(sender: AgendaOutboxSender, entry: AgendaOutboxEntry): Promise<unknown> {
    const controller = new AbortController();
    let timer: unknown;
    const expired = new Promise<never>((_, reject) => {
      timer = this.#setTimer(() => {
        const timeout = new AgendaOutboxSendTimeout();
        controller.abort(timeout);
        reject(timeout);
      }, this.#sendTimeoutMs);
    });
    expired.catch(() => undefined);
    try {
      return await Promise.race([sender.send(entry, controller.signal), expired]);
    } finally {
      this.#clearTimer(timer);
    }
  }

  /**
   * The head of a ferret's queue cannot leave, so NONE of its answers will for now: every caller waiting on one stops
   * holding other work (a board read) behind a signal that may take minutes. Send order is kept by the drain, not by them.
   */
  #hold(daemonId: string, ferretId: string): void {
    for (const entry of this.#entries.values())
      if (entry.daemonId === daemonId && entry.ferretId === ferretId) this.#waiters.get(entry.id)?.queued();
  }

  /** Brings this page's entries for one ferret into line with the shared store (called with the ferret's lock held). */
  async #reconcile(daemonId: string, ferretId: string): Promise<void> {
    let stored: readonly AgendaOutboxEntry[];
    try {
      stored = await this.#backend.all();
    } catch {
      return;
    }
    const mine = (entry: AgendaOutboxEntry): boolean => entry.daemonId === daemonId && entry.ferretId === ferretId;
    const present = new Set<string>();
    for (const row of stored) {
      if (!mine(row)) continue;
      present.add(row.id);
      this.#adopt(row);
    }
    for (const entry of [...this.#entries.values()]) {
      if (!mine(entry) || present.has(entry.id) || this.#commits.get(entry.id) !== 'saved') continue;
      // Stored once, gone now: another tab sent it (or its machine was unpaired there). There is no answer to apply here.
      this.#onOver?.(entry, undefined, false);
      this.#entries.delete(entry.id);
      this.#commits.delete(entry.id);
      this.#gone.add(entry.id);
      this.#held.forget(entry.id);
      const waiter = this.#waiters.get(entry.id);
      this.#waiters.delete(entry.id);
      if (waiter === undefined) this.#onAcknowledged?.(entry, undefined);
      else waiter.resolve(SETTLED_ELSEWHERE);
    }
    this.#publish();
  }

  async #refuse(entry: AgendaOutboxEntry, failure: unknown): Promise<void> {
    const waiter = this.#waiters.get(entry.id);
    if (waiter === undefined || waiter.leaves) await this.#keepRefused(entry, reasonOf(failure));
    else await this.#finish(entry);
    this.#waiters.delete(entry.id);
    // The daemon's own refusal, as it came: the caller reads its status, code and words.
    waiter?.reject(failure);
  }

  /** Nobody is there to read it: the row is WRITTEN with its reason before anything else is sent, so it outlives this page. */
  async #keepRefused(entry: AgendaOutboxEntry, reason: string): Promise<void> {
    const refused: AgendaOutboxEntry = { ...entry, format: LATER_ROW_FORMAT, refused: reason };
    this.#entries.delete(entry.id);
    this.#commits.delete(entry.id);
    this.#refused.set(entry.id, refused);
    // Before anybody hears of it: a page open on the item marks it seen at once, and the item must be back in its lists by then.
    this.#onRefused?.(refused);
    this.#publish();
    await this.#backend.put(refused).catch(() => undefined);
    // Seen or wiped while it was being written: the row must not come back.
    if (!this.#refused.has(entry.id)) await this.#backend.delete(entry.id).catch(() => undefined);
  }

  /** The entry is over (answered or refused): out of memory and out of storage. */
  async #finish(entry: AgendaOutboxEntry): Promise<void> {
    this.#entries.delete(entry.id);
    this.#commits.delete(entry.id);
    this.#gone.add(entry.id);
    this.#held.forget(entry.id);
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
      this.#commits.delete(entry.id);
      this.#gone.add(entry.id);
      this.#held.forget(entry.id);
      const waiter = this.#waiters.get(entry.id);
      this.#waiters.delete(entry.id);
      waiter?.queued();
      waiter?.reject(new AgendaOutboxWiped());
    }
    for (const key of [...this.#timers.keys()]) if (key.startsWith(`${daemonId}\u0000`)) this.#cancelTimer(key);
    for (const key of [...this.#wake.keys()]) if (key.startsWith(`${daemonId}\u0000`)) this.#wake.delete(key);
    for (const key of [...this.#failures.keys()]) if (key.startsWith(`${daemonId}\u0000`)) this.#failures.delete(key);
    for (const [id, entry] of [...this.#refused]) if (entry.daemonId === daemonId) this.#refused.delete(id);
    this.#publish();
    // The store is shared by every tab: a row another tab wrote for this machine goes too.
    const stored = await this.#backend.all().catch((): readonly AgendaOutboxEntry[] => []);
    const ids = new Set([...gone, ...stored.filter(row => row.daemonId === daemonId)].map(entry => entry.id));
    for (const id of ids) this.#gone.add(id);
    await Promise.all([...ids].map(id => this.#backend.delete(id).catch(() => undefined)));
  }

  /** Stops every timer; nothing is sent again from this outbox. */
  stop(): void {
    this.#stopped = true;
    this.#wake.clear();
    this.#held.stop();
    for (const key of [...this.#timers.keys()]) this.#cancelTimer(key);
    this.#listeners.clear();
  }

  /** Nothing of this ferret's goes out this moment: its next try is set for later, or another tab holds its lock. */
  #stuck(key: string): boolean {
    return this.#timers.has(key) || this.#busy.has(key);
  }

  #publish(): void {
    const sending = new Set(this.#sending.values());
    this.#snapshot = [...this.#entries.values()].sort(order).map(entry => ({
      ...entry,
      phase: sending.has(entry.id) ? ('sending' as const) : ('queued' as const),
      kept: this.#commits.get(entry.id) !== 'memory-only',
      held: this.#held.holds(entry),
      waits: !sending.has(entry.id) && this.#stuck(ferretKey(entry.daemonId, entry.ferretId)),
    }));
    this.#refusals = [...this.#refused.values()].sort(order).map(entry => ({
      id: entry.id,
      daemonId: entry.daemonId,
      ferretId: entry.ferretId,
      ...(entry.itemId === undefined ? {} : { itemId: entry.itemId }),
      ...(entry.title === undefined ? {} : { title: entry.title }),
      message: entry.refused ?? '',
      createdAt: entry.createdAt,
      ...(entry.told === undefined ? {} : { told: entry.told }),
      ...(entry.request.route === 'more' ? { more: true as const } : {}),
    }));
    this.#notify();
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

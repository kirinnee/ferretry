// THE PHONE OUTBOX, TICK ONE.
//
// Every message a person sends first lands here — on this device, durably — before any request is made. A
// message typed with no connection ("thank you", mid-reconnect, on a train) is therefore kept, shows ✓ and
// "waiting for connection", and goes out by itself when the machine answers (docs/message-delivery.md, "The
// outbox"). The ticks that follow belong to the daemon's queue and ledger under the SAME id.
//
// IDEMPOTENT BY ID. The entry's id is the request id the send travels under, and the daemon reuses it as
// the queue message id and answers a repeat from its first record. So an outbox that is unsure whether a
// request arrived (a lost answer, a reload mid-send) just sends again: a retry never types a message twice.
//
// IN ORDER, PER FERRET. A ferret's entries leave one at a time, oldest first, and one that waits for a connection
// holds the ones behind it: the reader typed them in that order, and the ferret should read them so. One that was
// REFUSED holds nothing: it stays as "Not sent" for the person, and the next one goes. Ferrets are independent of each other.

import { clockOfInstant, RECORD_FORMAT } from '@ferretry/app';
import { ownWordsOf } from '@ferretry/core-asks/contract/v2';
import type { DraftSent, DraftSnapshot } from '../../contract/index.ts';
import { attachmentErrorMessage } from './attachments.ts';
import { fullJitterDelay } from '../features/outbox-backoff/full-jitter.ts';
import { NO_ANSWER_REASON, isNoAnswer } from './send-no-answer.ts';
import { type AboutItem, carrierDelivery, messageText } from './seam.ts';
import { plainName } from '../../contract/stored-file-names.ts';

/** A file chosen for a message that has not been uploaded yet; it goes up as part of the drain, before the send. */
export interface OutboxFile {
  readonly name: string;
  readonly type: string;
  readonly blob: Blob;
}

export interface OutboxEntry {
  /** The stored shape (§9.4): an entry of another format is read as absent. */
  readonly format: typeof RECORD_FORMAT;
  /** The send's id AND its request id: the daemon's idempotency key and, once queued, its message id. */
  readonly id: string;
  readonly daemonId: string;
  readonly ferretId: string;
  readonly message: string;
  /**
   * The Agenda items this message is about (the composer's "re" chips), sent as the `!A3` prefix the daemon reads.
   * Kept apart from the words so an edit shows only what was typed, and added on EVERY attempt — a message that
   * leaves after a reload or a reconnect is still about the item it was typed for.
   */
  readonly references?: readonly string[];
  /** The item it is a reply to, as it stood on the screen at the press, for the same reason. */
  readonly about?: AboutItem;
  /** Files already on the daemon. */
  readonly attachmentIds: readonly string[];
  /** The name each of `attachmentIds` goes by in this message, in the same order (the number a person wrote). Absent: the stored names. */
  readonly attachmentNames?: readonly string[];
  /** What each uploaded file is called and its type, kept beside its id so the bubble can draw it before the machine's record lists it. */
  readonly uploaded?: readonly { readonly id: string; readonly name: string; readonly type: string }[];
  /** Files still to upload; emptied (into `attachmentIds`) as each one goes up. */
  readonly files: readonly OutboxFile[];
  /** The explicit "send now" — the daemon's `now` flag; it keeps the message's place in the order. */
  readonly now: boolean;
  readonly createdAt: string;
  /** Orders entries made in the same millisecond, and survives a reload. */
  readonly seq: number;
  /** Why it still waits, in plain words; absent before the first attempt. */
  readonly reason?: string;
  /** A machine answered "no" (not "I can't be reached"): the person must edit or cancel it. */
  readonly refused?: true;
  /** A request with these words left and nothing proved that it did not arrive: only the machine knows whether the ferret has them. */
  readonly out?: true;
  /** Written, or let go by the person's own press, in a build where a refusal holds nothing. A row without it may have stood behind one for days. */
  readonly passes?: true;
  /** It stood behind a refusal, not only without a connection: once its words are old it goes by the person's press alone ({@link HELD_WORDS_MS}). */
  readonly held?: true;
  /**
   * What this message takes out of the owner's shared draft, sent WITH it so the daemon clears exactly
   * that once the message lands — however much later, and whether or not a composer is still open.
   */
  readonly sharedDraft?: DraftSent;
  /** Where it is right now; in memory only, never stored. An entry read from storage is `waiting` until it is tried. */
  readonly phase?: OutboxPhase;
  /** What the machine made of a `sent` entry (`queued`, `delivered`); in memory only. */
  readonly disposition?: string;
  /** When the machine accepted a `sent` entry (ISO); in memory only. It is the row's own "confirmed" time until the machine's record shows it. */
  readonly landedAt?: string;
  /**
   * While the send is still working out the shared-draft clear it carries, no outbox sends the entry before this instant
   * (epoch ms). It is STORED, so a second tab or a reload that finds the entry leaves it to the one preparing it; the words
   * are recoverable at once, and an entry whose preparer died is sent after this passes.
   */
  readonly holdUntil?: number;
  /** Kept only while the clear is not known, and read only by a page that found the entry: see {@link DraftPassed}. */
  readonly passed?: DraftPassed;
}

/**
 * What the machine's shared draft may still hold when the page that made a send goes before its last edits are answered: the
 * draft of a page closed right after Enter keeps the words as far as they had come. The next page takes exactly those out with
 * the send, and leaves any other text alone: somebody wrote it since.
 */
export interface DraftPassed extends Pick<DraftSent, 'slot' | 'generation' | 'epoch' | 'remove'> {
  readonly texts: readonly string[];
}

/**
 * Where a message that left the box is, in plain terms: a request is out (`sending`), nothing could be sent yet
 * (`waiting`), or the machine accepted it and this device keeps the row until the machine's own record has it (`sent`).
 */
export type OutboxPhase = 'sending' | 'waiting' | 'sent';

/** Where entries are kept. IndexedDB in a browser; a Map in a test. */
export interface OutboxBackend {
  all(): Promise<readonly OutboxEntry[]>;
  put(entry: OutboxEntry): Promise<void>;
  delete(id: string): Promise<void>;
  /** Entries live only as long as this tab: a `put` that resolves is no copy that survives it. */
  readonly volatile?: true;
}

export class MemoryOutboxBackend implements OutboxBackend {
  readonly volatile = true as const;
  readonly #entries = new Map<string, OutboxEntry>();
  async all(): Promise<readonly OutboxEntry[]> {
    return [...this.#entries.values()];
  }
  async put(entry: OutboxEntry): Promise<void> {
    this.#entries.set(entry.id, entry);
  }
  async delete(id: string): Promise<void> {
    this.#entries.delete(id);
  }
}

/** What the outbox needs from a machine: send under an id, and upload one file to a ferret. */
export interface OutboxSender {
  send(
    ferretId: string,
    input: {
      readonly message: string;
      readonly attachmentIds?: string[];
      readonly attachmentNames?: string[];
      readonly now?: boolean;
      readonly sharedDraft?: DraftSent;
    },
    requestId: string,
  ): Promise<unknown>;
  /** The id of the stored file; with the name the store gave it when that is known (a message names its files only when the store knows one by another name). */
  upload(ferretId: string, file: OutboxFile): Promise<string | { readonly id: string; readonly filename: string }>;
  /** The machine's shared draft as it stands, for an entry whose page went before its clear was known. */
  draft?(ferretId: string, slot: DraftSent['slot']): Promise<DraftStands>;
}

/** Where the machine's shared draft stands. */
type DraftStands = Pick<DraftSnapshot, 'generation' | 'epoch' | 'rev' | 'text'>;

/** The machine's sender, or `null` when this browser has no way to dial it right now. */
export type OutboxResolve = (daemonId: string) => Promise<OutboxSender | null>;

/** How one `submit` ended, for a composer that wants to say something about it. */
export type OutboxOutcome =
  | { readonly kind: 'sent'; readonly result: unknown }
  | { readonly kind: 'waiting'; readonly reason: string }
  | { readonly kind: 'refused'; readonly reason: string; readonly error: unknown };

/** A way to send ONE entry other than the machine's own client — the composer's, which carries its reference prefix. */
export interface OutboxVia {
  readonly id?: string;
  readonly send: OutboxSender['send'];
}

/** `typed`: it is still on this device, but the ferret has its words already, so nothing was changed. */
export type OutboxChange = 'edited' | 'cancelled' | 'elsewhere' | 'typed';

/**
 * What the machine says about a message whose request got no answer: it `never` came, it was still waiting there and the
 * change was made (`changed`), or the ferret `has` it. A machine that cannot be asked throws, and nothing is changed.
 */
export type OutboxReach = 'never' | 'changed' | 'has';

export const WAITING_REASON = 'waiting for connection';

const statusOf = (error: unknown): number | undefined => {
  let current = error;
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const status = (current as { readonly status?: unknown }).status;
    if (typeof status === 'number') return status;
    current = current.cause;
  }
  return undefined;
};

/**
 * What a request that never got an answer throws: the session client's "never left" and session failures, a deadline.
 */
const NETWORK_ERROR_NAMES: ReadonlySet<string> = new Set([
  'SendNoAnswerError',
  'RelayRequestNotSentError',
  'RelaySessionError',
  'AbortError',
  'TimeoutError',
]);

/**
 * A bare `fetch` that never reached the machine rejects with a `TypeError` whose words each browser picks:
 * Chromium's "Failed to fetch", Firefox's "NetworkError when attempting to fetch resource.", WebKit's "Load
 * failed". ONLY those count as offline: any other `TypeError` is a bug in this app, and treating it as "no
 * connection" retried it every few seconds forever behind a calm "waiting for connection".
 */
const FETCH_NETWORK_FAILURE = /^(?:failed to fetch|networkerror when attempting to fetch resource\.?|load failed)$/iu;

/**
 * A failure that says nothing about the message itself: no carrier, a timeout, a machine that is down or
 * busy. Everything else is an answer — the daemon read the message and said no, or this app failed — and
 * waiting would not help, so it is shown rather than retried.
 */
const isWaitingFailure = (error: unknown): boolean => {
  if (carrierDelivery(error) !== undefined) return true;
  const status = statusOf(error);
  // `0` is the client's own refusal before sending (`plugin_paused`): nothing was said about the message.
  if (status !== undefined) return status === 0 || status === 408 || status === 429 || status >= 500;
  if (!(error instanceof Error)) return false;
  if (NETWORK_ERROR_NAMES.has(error.name)) return true;
  return error.name === 'TypeError' && FETCH_NETWORK_FAILURE.test(error.message.trim());
};

/**
 * Whether a failed send is known NOT to have reached the machine: it never left, or the machine read it and said no. A 409
 * can be "typed, not proven", and a timeout or a server fault says nothing.
 */
const provedAbsent = (error: unknown): boolean => {
  if (error instanceof Error && error.name === 'RelayRequestNotSentError') return true;
  // A connection that broke in the middle also has the status 0: its own mark is asked first.
  const delivery = carrierDelivery(error);
  if (delivery !== undefined) return delivery === 'unsent';
  const status = statusOf(error);
  return status !== undefined && status < 500 && status !== 408 && status !== 409;
};

/** A refusal about this DEVICE, not the message: the machine wants its passkey first, and the person did not give it. */
const isLockRefusal = (error: unknown): boolean => {
  let current = error;
  // An upload's failure may stand around the machine's own answer.
  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    const { code } = current as { readonly code?: unknown };
    if (code === 'unlock_required' || code === 'grant_step_up_required') return true;
    current = current.cause;
  }
  return false;
};

const reasonOf = (error: unknown): string =>
  error instanceof Error && error.message !== '' ? error.message : 'the machine refused it';

const order = (a: OutboxEntry, b: OutboxEntry): number =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.seq - b.seq;

const ferretKey = (daemonId: string, ferretId: string): string => `${daemonId}\u0000${ferretId}`;

export interface SendOutboxOptions {
  readonly backend: OutboxBackend;
  readonly resolve: OutboxResolve;
  readonly mintId: () => string;
  readonly now?: () => number;
  /** A number in [0, 1) for the retry's full jitter (D3c); `Math.random` by default. */
  readonly random?: () => number;
  /** The retry's first ceiling and its cap (1 s and 60 s by default). */
  readonly retryBaseMs?: number;
  readonly retryCapMs?: number;
  readonly setTimer?: (run: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

export interface OutboxEnqueue {
  /**
   * The caller's own id for this message (Voice's phone fallback, `conversation.enqueue-send`): the entry is stored and sent under
   * it, so a reload or a second call with the same id is the SAME entry, and the machine's send ledger drops a repeat. Without
   * one the outbox mints its own, as a typed send always did.
   */
  readonly id?: string;
  readonly daemonId: string;
  readonly ferretId: string;
  readonly message: string;
  readonly attachmentIds?: readonly string[];
  readonly attachmentNames?: readonly string[];
  /** See {@link OutboxEntry.uploaded}: known at once for a file the composer uploaded when it was picked. */
  readonly uploaded?: readonly { readonly id: string; readonly name: string; readonly type: string }[];
  readonly files?: readonly OutboxFile[];
  readonly now?: boolean;
  /** The Agenda items it is about; see {@link OutboxEntry.references}. */
  readonly references?: readonly string[];
  /** See {@link OutboxEntry.about}. */
  readonly about?: AboutItem | undefined;
  /**
   * See {@link OutboxEntry.sharedDraft}. A promise is the clear that is still being worked out: the row shows at once
   * and the send leaves when it settles.
   */
  readonly sharedDraft?: DraftSent | Promise<DraftSent | undefined>;
  /** See {@link OutboxEntry.passed}. */
  readonly passed?: DraftPassed;
}

/**
 * How long an entry still preparing its clear is the preparer's alone. The clear's own wait is one second; a page opened
 * again waits this out before it sends what the closed one left, so it is short.
 */
const PREPARING_HOLD_MS = 3_000;
/**
 * How long words that stood behind a refusal may still go by themselves, counted from the press. Older ones say when they were written and wait
 * for the person: a "yes, do it" of yesterday can mean something else by now, and a person's message starts a stopped ferret.
 */
const HELD_WORDS_MS = 10 * 60_000;
/** A time further ahead than this is a device's clock moved back, and says nothing about the age: such words count as old. */
const CLOCK_SLACK_MS = 60_000;

/** A landed entry is dropped after this long, or beyond this many, even if the machine's record never showed it. */
const LANDED_KEEP_MS = 10 * 60_000;
const LANDED_KEEP_MAX = 50;

const browserOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false;

/** The entry once the person has touched it: no refusal, no hold, and it goes whatever its age. */
const released = (entry: OutboxEntry): OutboxEntry => {
  const { reason: _reason, refused: _refused, held: _held, ...rest } = entry;
  return { ...rest, passes: true };
};

/** The entry as it is written to this device: the in-memory phase is not part of the stored shape. */
const toStored = (entry: OutboxEntry): OutboxEntry => {
  const { phase: _phase, disposition: _disposition, landedAt: _landedAt, ...rest } = entry;
  return rest;
};

export class SendOutbox {
  readonly #backend: OutboxBackend;
  readonly #resolve: OutboxResolve;
  readonly #mintId: () => string;
  readonly #clock: () => number;
  readonly #random: () => number;
  readonly #retryBase: number | undefined;
  readonly #retryCap: number | undefined;
  /** Retry rounds scheduled since a send last succeeded (or the outbox was wiped): the exponent of the next retry's ceiling. */
  #rounds = 0;
  readonly #setTimer: (run: () => void, ms: number) => unknown;
  readonly #clearTimer: (handle: unknown) => void;
  readonly #entries = new Map<string, OutboxEntry>();
  readonly #listeners = new Set<() => void>();
  /** The drain running for a ferret, so a second ask joins it instead of racing it. */
  readonly #flights = new Map<string, Promise<void>>();
  /** The ferrets whose drain just ended with a refusal. */
  readonly #refusals = new Set<string>();
  /** Machines that wanted their passkey and did not get it: nothing asks for it again by itself, until the machine recovers or the person sends. */
  readonly #locked = new Set<string>();
  /** The id each ferret's drain is sending right now. */
  readonly #sending = new Map<string, string>();
  /** The entries whose fate the machine is being asked right now: such a one does not leave, and holds its place. */
  readonly #asking = new Set<string>();
  readonly #outcomes = new Map<string, OutboxOutcome>();
  /** Messages the machine accepted whose own record this device has not seen yet: still drawn, never sent again. */
  readonly #landed = new Map<string, { readonly entry: OutboxEntry; readonly at: number }>();
  /** The entries a page before this one, or another tab, made: nobody here works out their clear. */
  readonly #found = new Set<string>();
  /** The clear each entry still waits for. A drain never sends an entry before its preparation is done. */
  readonly #preparing = new Map<string, Promise<void>>();
  #pruneTimer: unknown = null;
  #snapshot: readonly OutboxEntry[] = [];
  #shown: readonly OutboxEntry[] = [];
  #seq = 0;
  #timer: unknown = null;
  #loaded: Promise<void> | null = null;

  constructor(options: SendOutboxOptions) {
    this.#backend = options.backend;
    this.#resolve = options.resolve;
    this.#mintId = options.mintId;
    this.#clock = options.now ?? Date.now;
    this.#random = options.random ?? Math.random;
    this.#retryBase = options.retryBaseMs;
    this.#retryCap = options.retryCapMs;
    this.#setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms));
    this.#clearTimer = options.clearTimer ?? (handle => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  /** Reads what a previous page left behind. Safe to call twice; a backend that cannot be read is an empty outbox. */
  load(): Promise<void> {
    this.#loaded ??= this.#backend.all().then(
      stored => {
        const refusedBefore = new Set<string>();
        for (const found of [...stored].sort(order)) {
          const key = ferretKey(found.daemonId, found.ferretId);
          if (found.refused === true) refusedBefore.add(key);
          const stuck = found.refused !== true && found.passes !== true && refusedBefore.has(key);
          const entry: OutboxEntry = stuck ? { ...found, held: true } : found;
          if (this.#entries.has(entry.id)) continue;
          // Stored, so it stays known when the person takes the refused one away before the next page.
          if (stuck && found.held !== true) void this.#persist(entry);
          this.#entries.set(entry.id, entry);
          this.#found.add(entry.id);
          this.#seq = Math.max(this.#seq, entry.seq);
        }
        this.#publish();
        this.#scheduleRetry();
      },
      () => undefined,
    );
    return this.#loaded;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Every entry, oldest first. The same array until something changes, so it can feed `useSyncExternalStore`. */
  snapshot = (): readonly OutboxEntry[] => this.#snapshot;

  /** Every entry still to be sent AND every one the machine accepted but has not shown yet — what a chat draws. */
  shown = (): readonly OutboxEntry[] => this.#shown;

  /** The machine's own record has these ids: the rows kept for them are dropped. */
  confirm(ids: Iterable<string>): void {
    let changed = false;
    for (const id of ids) changed = this.#landed.delete(id) || changed;
    if (changed) this.#publish();
  }

  entriesFor(daemonId: string, ferretId?: string): readonly OutboxEntry[] {
    return this.#snapshot.filter(
      entry => entry.daemonId === daemonId && (ferretId === undefined || entry.ferretId === ferretId),
    );
  }

  /** Writes the message to this device and returns. Nothing is requested until {@link submit} or {@link drain}. */
  async enqueue(input: OutboxEnqueue): Promise<OutboxEntry> {
    const entry = this.#insert(input, 'waiting');
    await this.#persist(entry);
    return entry;
  }

  /**
   * Puts the message in the outbox NOW — the row is in {@link snapshot} before this returns, with nothing awaited — then
   * saves it on this device, waits for the clear it carries, and sends. `result` says how THIS entry ended.
   */
  start(
    input: OutboxEnqueue,
    via?: OutboxVia,
  ): {
    readonly entry: OutboxEntry;
    readonly result: Promise<{ readonly outcome: OutboxOutcome; readonly stored: boolean }>;
    /** Settles when this device has (or could not keep) its own copy: `true` only once the commit survives this tab. */
    readonly durable: Promise<boolean>;
    /** Settles once the entry has left the outbox: sent, refused and taken back, or cancelled. */
    readonly gone: Promise<void>;
  } {
    this.#locked.delete(input.daemonId);
    const entry = this.#insert(input, browserOffline() ? 'waiting' : 'sending');
    const kept = this.#persist(entry);
    const clear = input.sharedDraft instanceof Promise ? input.sharedDraft : undefined;
    // Registered in this very tick: any drain that reaches the entry first (a reconnect, the retry timer) waits for it.
    if (clear !== undefined) {
      const preparing = this.#carry(entry.id, clear).finally(() => this.#preparing.delete(entry.id));
      this.#preparing.set(entry.id, preparing);
    }
    const result = (async () => {
      const preparing = this.#preparing.get(entry.id);
      if (preparing !== undefined) await preparing;
      const saved = await kept;
      await this.drain(
        entry.daemonId,
        entry.ferretId,
        via === undefined ? undefined : { id: entry.id, send: via.send },
      );
      const outcome = this.#outcomes.get(entry.id) ?? { kind: 'waiting', reason: WAITING_REASON };
      this.#outcomes.delete(entry.id);
      return { outcome, stored: saved };
    })();
    return {
      entry,
      result,
      durable: kept.then(saved => saved && this.#backend.volatile !== true),
      gone: this.#gone(entry.id),
    };
  }

  #gone(id: string): Promise<void> {
    return new Promise(resolve => {
      const check = (): boolean => {
        if (this.#entries.has(id)) return false;
        off();
        resolve();
        return true;
      };
      const off = this.subscribe(() => void check());
      check();
    });
  }

  /** Enqueues, drains the ferret and says how THIS entry ended. */
  async submit(
    input: OutboxEnqueue,
    via?: OutboxVia,
  ): Promise<{ readonly entry: OutboxEntry; readonly outcome: OutboxOutcome; readonly stored: boolean }> {
    const started = this.start(input, via);
    return { entry: started.entry, ...(await started.result) };
  }

  /** The entry in memory, in order, drawn at once. */
  #insert(input: OutboxEnqueue, phase: OutboxPhase): OutboxEntry {
    const existing = input.id === undefined ? undefined : this.#entries.get(input.id);
    if (existing !== undefined) return existing;
    this.#seq += 1;
    const entry: OutboxEntry = {
      format: RECORD_FORMAT,
      id: input.id ?? this.#mintId(),
      daemonId: input.daemonId,
      ferretId: input.ferretId,
      message: input.message,
      ...(input.references === undefined || input.references.length === 0 ? {} : { references: [...input.references] }),
      ...(input.about === undefined ? {} : { about: input.about }),
      attachmentIds: [...(input.attachmentIds ?? [])],
      ...(input.attachmentNames === undefined ? {} : { attachmentNames: [...input.attachmentNames] }),
      ...(input.uploaded === undefined || input.uploaded.length === 0 ? {} : { uploaded: [...input.uploaded] }),
      files: [...(input.files ?? [])],
      now: input.now === true,
      ...(input.sharedDraft === undefined || input.sharedDraft instanceof Promise
        ? {}
        : { sharedDraft: input.sharedDraft }),
      createdAt: new Date(this.#clock()).toISOString(),
      seq: this.#seq,
      phase,
      passes: true,
      ...(input.passed === undefined ? {} : { passed: input.passed }),
      ...(input.sharedDraft instanceof Promise ? { holdUntil: this.#clock() + PREPARING_HOLD_MS } : {}),
    };
    this.#entries.set(entry.id, entry);
    this.#publish();
    return entry;
  }

  /** The clear a send waited for arrives: it rides with the entry from now on, on this device too. */
  async #carry(id: string, clear: Promise<DraftSent | undefined>): Promise<void> {
    const sharedDraft = await clear.catch(() => undefined);
    const live = this.#entries.get(id);
    if (live === undefined) return;
    const { holdUntil: _holdUntil, ...ready } = live;
    const { passed: _passed, ...known } = ready;
    const next: OutboxEntry = sharedDraft === undefined ? ready : { ...known, sharedDraft };
    this.#entries.set(id, next);
    // Published, so every reader of the snapshot — a drain included — sees the clear, not the entry without it.
    this.#publish();
    await this.#persist(next);
  }

  /**
   * Sends one ferret's entries in order, stopping at the first that waits for a connection. One that was REFUSED never holds the ones
   * behind it: it stays for the person, and a page loaded anew may keep one nobody can see here (the machine has it on record, and that
   * row is the one the chat draws), so whatever stood behind it would never leave.
   */
  drain(daemonId: string, ferretId: string, via?: OutboxVia): Promise<void> {
    const key = ferretKey(daemonId, ferretId);
    const running = this.#flights.get(key);
    if (running !== undefined) return running;
    const flight = this.#drainFerret(daemonId, ferretId, via).finally(() => {
      this.#flights.delete(key);
      // This flight ended with a refusal, so its sender hears it now; what stands behind goes at once, in a flight of its own.
      const refused = this.#refusals.delete(key) && !this.#locked.has(daemonId);
      if (refused && this.#next(daemonId, ferretId) !== undefined) void this.drain(daemonId, ferretId);
      else this.#scheduleRetry();
    });
    this.#flights.set(key, flight);
    return flight;
  }

  /** Tries every ferret that has something waiting. */
  async drainAll(): Promise<void> {
    await this.load();
    const ferrets = new Map<string, OutboxEntry>();
    for (const entry of this.#snapshot)
      if (!this.#locked.has(entry.daemonId)) ferrets.set(ferretKey(entry.daemonId, entry.ferretId), entry);
    await Promise.all([...ferrets.values()].map(entry => this.drain(entry.daemonId, entry.ferretId)));
  }

  /** Tries only one machine's ferrets — what a reconnect of that machine asks for. */
  async drainDaemon(daemonId: string): Promise<void> {
    this.#locked.delete(daemonId);
    await this.load();
    const ferrets = new Set(this.entriesFor(daemonId).map(entry => entry.ferretId));
    await Promise.all([...ferrets].map(ferretId => this.drain(daemonId, ferretId)));
  }

  /**
   * Changes an entry's words while it is still on this device. `elsewhere`: it has left; ask the daemon's queue.
   *
   * A repeat of an id is answered from the machine's first record. So the words of an entry whose request may have arrived are
   * never changed here alone: the ferret would have the old ones while this page shows the new ones as sent. `ask` makes the
   * change at the machine, or says that the message never came.
   */
  async edit(id: string, text: string, ask?: (text: string) => Promise<OutboxReach>): Promise<OutboxChange> {
    const found = await this.#settled(id);
    if (found === undefined) return 'elsewhere';
    const whole = found.about !== undefined || found.references !== undefined ? ownWordsOf(text) : text;
    if (found.out === true && ask !== undefined) {
      const reach = await this.#asked(
        id,
        async () => await ask(messageText(whole, found.references ?? [], found.about)),
      );
      if (reach === 'has') return 'typed';
      if (reach === 'changed') {
        await this.#drop(id);
        return 'edited';
      }
    }
    const entry = this.#entries.get(id);
    if (entry === undefined) return 'elsewhere';
    const { out: _out, ...rest } = released(entry);
    // The request that got no answer may still be on its way. Under its id it would be the machine's first record, and the
    // new words its repeat: so the new words go under an id of their own, in the same place.
    const anew = entry.out === true && ask !== undefined;
    // What it is about is kept beside the words, so an editor that gives back the whole text gives the words of it.
    const next: OutboxEntry = { ...rest, ...(anew ? { id: this.#mintId() } : {}), message: whole };
    if (anew) this.#entries.delete(id);
    this.#entries.set(next.id, next);
    this.#publish();
    await this.#persist(next);
    if (anew) await this.#backend.delete(id).catch(() => undefined);
    this.#scheduleRetry();
    return 'edited';
  }

  /**
   * The person's own "Send again" on a refused entry: it goes now, under the same id, however old its words are. `false`: it was refused
   * once more, or it is no longer on this device.
   */
  async sendAgain(id: string): Promise<boolean> {
    const entry = await this.#settled(id);
    if (entry === undefined) return false;
    this.#locked.delete(entry.daemonId);
    const next: OutboxEntry = { ...released(entry), phase: 'waiting' };
    this.#entries.set(id, next);
    this.#publish();
    await this.#persist(next);
    // A flight under way may already be past it: then it goes in the next one.
    await this.drain(entry.daemonId, entry.ferretId);
    if (this.#waits(id)) await this.drain(entry.daemonId, entry.ferretId);
    return this.#entries.get(id)?.refused !== true;
  }

  #waits(id: string): boolean {
    const entry = this.#entries.get(id);
    return entry !== undefined && entry.refused !== true;
  }

  /**
   * Takes an entry back before it has left. `elsewhere`: it has left; ask the daemon's queue. One whose request may have
   * arrived is taken back at the machine first (`ask`). A refused one is only put away: it does not go again.
   */
  async cancel(id: string, ask?: () => Promise<OutboxReach>): Promise<OutboxChange> {
    const entry = await this.#settled(id);
    if (entry === undefined) return 'elsewhere';
    if (entry.out === true && entry.refused !== true && ask !== undefined && (await this.#asked(id, ask)) === 'has')
      return 'typed';
    if (!this.#entries.has(id)) return 'elsewhere';
    await this.#drop(id);
    return 'cancelled';
  }

  /** Asks the machine about one entry, which does not leave meanwhile. */
  async #asked(id: string, ask: () => Promise<OutboxReach>): Promise<OutboxReach> {
    this.#asking.add(id);
    try {
      return await ask();
    } finally {
      this.#asking.delete(id);
      this.#scheduleRetry();
    }
  }

  async #drop(id: string): Promise<void> {
    this.#entries.delete(id);
    this.#publish();
    await this.#backend.delete(id).catch(() => undefined);
  }

  /**
   * The person's own unpair: every entry is dropped, in this tab and on this device, and nothing is retried. Never called
   * for a `4403` (the daemon's word, which a relay can forge): words the person typed are not lost on a refusal.
   */
  async wipe(): Promise<void> {
    this.stop();
    const ids = [...this.#entries.keys()];
    this.#entries.clear();
    this.#landed.clear();
    this.#rounds = 0;
    this.#publish();
    await Promise.all(ids.map(id => this.#backend.delete(id).catch(() => undefined)));
  }

  has(id: string): boolean {
    return this.#entries.has(id);
  }

  stop(): void {
    if (this.#timer !== null) this.#clearTimer(this.#timer);
    this.#timer = null;
    if (this.#pruneTimer !== null) this.#clearTimer(this.#pruneTimer);
    this.#pruneTimer = null;
  }

  /** The entry once any send of it that is in flight has finished — an edit must not race its own request. */
  async #settled(id: string): Promise<OutboxEntry | undefined> {
    await this.load();
    const entry = this.#entries.get(id);
    if (entry === undefined) return undefined;
    const flight = this.#flights.get(ferretKey(entry.daemonId, entry.ferretId));
    if (flight !== undefined && this.#sending.get(ferretKey(entry.daemonId, entry.ferretId)) === id) await flight;
    return this.#entries.get(id);
  }

  /** Words that stood behind a refusal and are no longer of the moment. */
  #tooOld(entry: OutboxEntry): boolean {
    if (entry.held !== true) return false;
    const age = this.#clock() - Date.parse(entry.createdAt);
    return !(age >= -CLOCK_SLACK_MS && age <= HELD_WORDS_MS);
  }

  /** The machine wants its passkey: what waits for it here now stands behind a refusal, and its words can grow old there. */
  async #lock(daemonId: string, refused: string): Promise<void> {
    this.#locked.add(daemonId);
    const behind = this.#snapshot.filter(
      entry => entry.daemonId === daemonId && entry.id !== refused && entry.refused !== true && entry.held !== true,
    );
    for (const entry of behind) this.#entries.set(entry.id, { ...entry, held: true });
    this.#publish();
    await Promise.all(behind.map(entry => this.#persist({ ...entry, held: true })));
  }

  /** The oldest entry of a ferret that may leave. */
  #next(daemonId: string, ferretId: string): OutboxEntry | undefined {
    const oldest = this.#snapshot.find(
      entry => entry.daemonId === daemonId && entry.ferretId === ferretId && entry.refused !== true,
    );
    return oldest !== undefined && this.#asking.has(oldest.id) ? undefined : oldest;
  }

  async #drainFerret(daemonId: string, ferretId: string, via?: OutboxVia): Promise<void> {
    const key = ferretKey(daemonId, ferretId);
    await this.load();
    for (;;) {
      const head = this.#next(daemonId, ferretId);
      if (head === undefined) return;
      // Another tab's entry, or one a reload found, still has its clear being worked out by the one that made it.
      if (head.holdUntil !== undefined && !this.#preparing.has(head.id)) {
        if (head.holdUntil > this.#clock()) return;
        // The hold ran out, but what this tab loaded is old: the preparer may since have stored the clear, or taken the
        // message back. The stored row is the truth — gone means nobody sends it.
        const stored = await this.#backend.all().catch(() => undefined);
        const row = stored?.find(entry => entry.id === head.id);
        if (stored !== undefined && row === undefined) {
          this.#entries.delete(head.id);
          this.#publish();
          continue;
        }
        if (row !== undefined) {
          this.#entries.set(head.id, { ...row, phase: 'waiting' });
          this.#publish();
        }
      }
      // Whichever path started this drain, an entry still working out its clear is not sent until it has it; what
      // goes is the entry as it is AFTER the wait, not the one the loop first saw.
      const preparing = this.#preparing.get(head.id);
      if (preparing !== undefined) await preparing;
      const next = this.#entries.get(head.id);
      if (next === undefined || next.refused === true) continue;
      if (this.#tooOld(next)) {
        const reason = `written ${clockOfInstant(next.createdAt, { now: this.#clock() })?.short ?? 'earlier'}. It stood behind a message that was not sent, so it did not go by itself`;
        await this.#hold(next, { kind: 'refused', reason, error: new Error(reason) });
        continue;
      }
      // The person may have pressed Cancel or Edit during the waits above: what is being asked about does not leave.
      if (this.#asking.has(next.id)) return;
      this.#sending.set(key, next.id);
      let proceed: boolean;
      try {
        proceed = await this.#leave(next, via);
      } finally {
        this.#sending.delete(key);
      }
      if (!proceed) {
        if (this.#entries.get(next.id)?.refused === true) this.#refusals.add(key);
        return;
      }
    }
  }

  /** One entry's way out: upload its files, send it, forget it. `false` stops the ferret's drain. */
  async #leave(entry: OutboxEntry, via?: OutboxVia): Promise<boolean> {
    let sender: OutboxSender | null;
    try {
      sender = await this.#resolve(entry.daemonId);
    } catch {
      sender = null;
    }
    const viaThis = via !== undefined && via.id === entry.id;
    this.#setPhase(entry.id, 'sending');
    if (sender === null && (!viaThis || entry.files.length > 0))
      return await this.#hold(entry, { kind: 'waiting', reason: WAITING_REASON });
    let current = await this.#withFoundClear(entry, sender);
    for (const file of entry.files) {
      try {
        const uploadedAs = await (sender as OutboxSender).upload(entry.ferretId, file);
        const attachmentId = typeof uploadedAs === 'string' ? uploadedAs : uploadedAs.id;
        // Named only when the store knows the file by another name: an older daemon refuses a field it does not know.
        const calledByStore = typeof uploadedAs === 'string' ? undefined : uploadedAs.filename;
        current = {
          ...current,
          attachmentIds: [...current.attachmentIds, attachmentId],
          attachmentNames: [
            ...(current.attachmentNames ?? current.attachmentIds.map(() => '')),
            calledByStore === undefined || calledByStore === file.name ? '' : file.name,
          ],
          uploaded: [...(current.uploaded ?? []), { id: attachmentId, name: file.name, type: file.type }],
          files: current.files.filter(candidate => candidate !== file),
        };
        // Written before the send: a reload after this must not upload the same file again.
        if (this.#entries.has(entry.id)) {
          this.#entries.set(entry.id, current);
          await this.#persist(current);
        }
      } catch (error) {
        return await this.#hold(
          current,
          isWaitingFailure(error)
            ? { kind: 'waiting', reason: `${WAITING_REASON} — ${plainName(file.name)} is not uploaded yet` }
            : {
                kind: 'refused',
                reason: `${plainName(file.name)} could not be uploaded: ${attachmentErrorMessage(error)}`,
                error,
              },
        );
      }
    }
    // Marked before it leaves, so that a page closed in the middle knows it too. Not waited for: the send never waits for this device's storage.
    const before = current.out;
    if (this.#entries.has(entry.id)) {
      this.#entries.set(entry.id, { ...(this.#entries.get(entry.id) as OutboxEntry), out: true });
      void this.#persist({ ...current, out: true });
    }
    try {
      const result = await (viaThis ? via : (sender as OutboxSender)).send(
        entry.ferretId,
        {
          message: messageText(current.message, current.references ?? [], current.about),
          ...(current.attachmentIds.length === 0 ? {} : { attachmentIds: [...current.attachmentIds] }),
          ...(current.attachmentNames === undefined || current.attachmentNames.every(name => name === '')
            ? {}
            : { attachmentNames: [...current.attachmentNames] }),
          ...(current.now ? { now: true } : {}),
          ...(current.sharedDraft === undefined ? {} : { sharedDraft: current.sharedDraft }),
        },
        current.id,
      );
      this.#entries.delete(current.id);
      this.#rounds = 0;
      this.#outcomes.set(current.id, { kind: 'sent', result });
      this.#land(current, result);
      await this.#backend.delete(current.id).catch(() => undefined);
      return true;
    } catch (error) {
      // An earlier request of it that may have arrived is not undone by a later one that did not leave.
      const maybeThere = before === true || !provedAbsent(error);
      return await this.#hold(
        maybeThere ? { ...current, out: true } : current,
        isWaitingFailure(error)
          ? { kind: 'waiting', reason: isNoAnswer(error) ? NO_ANSWER_REASON : WAITING_REASON }
          : { kind: 'refused', reason: reasonOf(error), error },
      );
    }
  }

  /**
   * The clear of an entry whose page went before it was known: worked out against the draft as it stands now, when that is
   * still one of the texts the message passed through on its way. Any other text is somebody's, and stays; a draft that
   * cannot be read never holds the message back.
   */
  async #withFoundClear(entry: OutboxEntry, sender: OutboxSender | null): Promise<OutboxEntry> {
    const { passed } = entry;
    if (passed === undefined || entry.sharedDraft !== undefined || !this.#found.has(entry.id)) return entry;
    const stands = await sender?.draft?.(entry.ferretId, passed.slot).catch(() => undefined);
    if (stands === undefined || stands.generation !== passed.generation || stands.epoch !== passed.epoch) return entry;
    if (!passed.texts.includes(stands.text)) return entry;
    const { slot, generation, epoch, remove } = passed;
    const clear: DraftSent = {
      ...(slot === undefined ? {} : { slot }),
      generation,
      epoch,
      base: stands.rev,
      text: [-stands.text.length],
      ...(remove === undefined ? {} : { remove }),
    };
    return { ...entry, sharedDraft: clear };
  }

  /** Keeps an entry that could not leave, with the reason it says. Always `false`: the drain stops here. */
  async #hold(entry: OutboxEntry, outcome: Exclude<OutboxOutcome, { kind: 'sent' }>): Promise<false> {
    this.#outcomes.set(entry.id, outcome);
    // Here, so that a file refused for want of the passkey counts as much as the message itself.
    if (outcome.kind === 'refused' && isLockRefusal(outcome.error)) await this.#lock(entry.daemonId, entry.id);
    const held = this.#entries.get(entry.id);
    if (held === undefined) return false;
    const { out: _out, ...live } = held;
    const next: OutboxEntry = {
      ...live,
      ...(entry.out === true ? { out: true as const } : {}),
      attachmentIds: entry.attachmentIds,
      ...(entry.attachmentNames === undefined ? {} : { attachmentNames: entry.attachmentNames }),
      files: entry.files,
      reason: outcome.reason,
      phase: 'waiting',
      ...(outcome.kind === 'refused' ? { refused: true as const } : {}),
    };
    this.#entries.set(entry.id, next);
    this.#publish();
    await this.#persist(next);
    return false;
  }

  /** Writes an entry to this device's storage; `false` when storage refused it and it lives only in this tab. */
  async #persist(entry: OutboxEntry): Promise<boolean> {
    return await this.#backend.put(toStored(entry)).then(
      () => true,
      () => false,
    );
  }

  /** The machine accepted it: the row stays, as `sent`, until the machine's own record has it; the stored copy goes. */
  #land(entry: OutboxEntry, result: unknown): void {
    const disposition = (result as { readonly disposition?: unknown } | null | undefined)?.disposition;
    const now = this.#clock();
    this.#landed.set(entry.id, {
      entry: {
        ...entry,
        files: [],
        phase: 'sent',
        landedAt: new Date(now).toISOString(),
        ...(typeof disposition === 'string' ? { disposition } : {}),
      },
      at: now,
    });
    this.#publish();
  }

  /** Lets go of landed rows the machine's record never showed: older than the keep time, or beyond the cap. */
  #prune(): void {
    const now = this.#clock();
    for (const [id, landed] of this.#landed) if (now - landed.at > LANDED_KEEP_MS) this.#landed.delete(id);
    for (const id of [...this.#landed.keys()].slice(0, Math.max(0, this.#landed.size - LANDED_KEEP_MAX)))
      this.#landed.delete(id);
  }

  /** One timer for the oldest landed row, so a row is let go on time even when nothing else happens. */
  #armPrune(): void {
    if (this.#pruneTimer !== null) this.#clearTimer(this.#pruneTimer);
    this.#pruneTimer = null;
    let oldest: number | undefined;
    for (const landed of this.#landed.values()) oldest = oldest === undefined ? landed.at : Math.min(oldest, landed.at);
    if (oldest === undefined) return;
    const wait = Math.max(0, oldest + LANDED_KEEP_MS - this.#clock()) + 1;
    this.#pruneTimer = this.#setTimer(() => {
      this.#pruneTimer = null;
      this.#publish();
    }, wait);
  }

  #setPhase(id: string, phase: OutboxPhase): void {
    const live = this.#entries.get(id);
    if (live === undefined || live.phase === phase) return;
    this.#entries.set(id, { ...live, phase });
    this.#publish();
  }

  #publish(): void {
    this.#prune();
    this.#armPrune();
    this.#snapshot = [...this.#entries.values()].sort(order);
    this.#shown =
      this.#landed.size === 0
        ? this.#snapshot
        : [...this.#snapshot, ...[...this.#landed.values()].map(l => l.entry)].sort(order);
    for (const listener of this.#listeners) listener();
  }

  /** While anything waits for a connection, look again after a while: a reconnect signal can be missed. */
  #scheduleRetry(): void {
    // A drain in flight looks again itself when it ends: what it is sending is not "waiting" yet.
    if (this.#timer !== null || this.#flights.size > 0) return;
    const waiting = this.#snapshot.filter(entry => entry.refused !== true && !this.#locked.has(entry.daemonId));
    if (waiting.length === 0) return;
    // An entry only held for the page that made it goes when its hold ends, not at the back-off's random moment after it.
    const now = this.#clock();
    const holds = waiting.flatMap(({ id, holdUntil }) =>
      holdUntil === undefined || holdUntil <= now || this.#preparing.has(id) ? [] : [holdUntil - now],
    );
    const heldFor = Math.min(PREPARING_HOLD_MS, ...holds);
    const backOff = fullJitterDelay(this.#rounds, {
      random: this.#random,
      ...(this.#retryBase === undefined ? {} : { baseMs: this.#retryBase }),
      ...(this.#retryCap === undefined ? {} : { capMs: this.#retryCap }),
    });
    if (holds.length < waiting.length) this.#rounds += 1;
    const delay = holds.length === 0 ? backOff : holds.length === waiting.length ? heldFor : Math.min(heldFor, backOff);
    this.#timer = this.#setTimer(() => {
      this.#timer = null;
      void this.drainAll();
    }, delay);
  }
}

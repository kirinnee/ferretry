import type { SyncVersion } from '@ferretry/kernel/contract';
import type { JsonValue } from '@ferretry/std';
import { applyChange, SyncApplyError } from './apply.ts';
import { type HeldObject, olderThan, type SyncCache } from './cache.ts';
import { EchoLedger } from './echo.ts';
import { type DaemonFrame, parseDaemonFrame, subscribeText, unsubscribeText } from './frames.ts';
import {
  CACHE_READ_MS,
  FLUSH_AFTER_MS,
  MAX_APPEND_ITEMS,
  MAX_FLUSH_COMMITS,
  MAX_FOLLOWED,
  MAX_GAPS,
  MAX_IDLE_ENTRIES,
} from './limits.ts';
import {
  LinkKeeper,
  type LinkState,
  type SyncTransport,
  type TimerPort,
  WAKE_PROBE_MS,
  type WakePort,
} from './resume.ts';

/**
 * How one KIND of object (the text before the first `:` of its id) shows the acts a person made: given a row the daemon
 * sent (a snapshot, an appended item, the value after a patch), the request ids it carries. The store settles each one's
 * echo in the SAME update that publishes the row, so a screen never draws the act twice. A kind with no entry here settles
 * no echo by itself.
 */
interface ObjectKind {
  requestIds(row: JsonValue): readonly string[];
  /** Whether this app can read a document of this kind. A throw refuses it too. */
  validate?(value: JsonValue): boolean;
}

/** How current one object's copy is. */
type ObjectStatus =
  /** Nothing held and nothing yet answered. */
  | 'loading'
  /** The daemon has said, on this link, that the value is current (a reset, a change or an idle). */
  | 'live'
  /** A copy the device holds that the link has not confirmed since it was last up: draw it with its "as of". */
  | 'stale'
  /** The daemon says it is not this device's, or is not there. */
  | 'gone'
  /** A document could not be read: the last readable value stays a copy while a fresh reset is requested. */
  | 'unreadable'
  /** The fresh reset could not be read either: this object waits for another connection or an explicit retry. */
  | 'unsupported';

/** One object as a screen reads it. A new object is made on every change, so `===` says whether it moved. */
export interface ObjectView {
  readonly id: string;
  /** A wipe starts another generation, including for a copy held by a stopped store. */
  readonly generation: number;
  readonly status: ObjectStatus;
  readonly value: JsonValue | undefined;
  readonly version: SyncVersion | undefined;
  /** When the copy was last known current (epoch ms), for the "As of 3:42 PM" label. */
  readonly asOf: number | undefined;
  /** Records the source says are missing (never what they said). */
  readonly gaps: readonly string[];
  /** The page is not the whole state: older state exists and is read by a request. */
  readonly more: boolean;
}

export type Connection = 'connecting' | 'live' | 'offline';

export interface SyncStoreDeps {
  readonly daemonId: string;
  readonly transport: SyncTransport;
  readonly cache: SyncCache;
  readonly timers: TimerPort;
  readonly wake: WakePort;
  readonly now: () => number;
  readonly random: () => number;
  /** How each kind of object names the acts it shows (see {@link ObjectKind}). */
  readonly kinds?: Readonly<Record<string, ObjectKind>>;
  /** Whether a stream's structured refusal means "unlock this machine first" (the shell's passkey handler reads it). */
  readonly needsUnlock?: (refusal: { readonly status: number; readonly body: unknown }) => boolean;
  /**
   * Told when what this device kept of the machine must go (the held store was wiped: a standing moved, a refusal, an
   * unpair). The store then forgets every value and echo body, drops what it had not written, and asks the daemon afresh.
   * Returns the cancel.
   */
  readonly wiped?: (listener: () => void) => () => void;
}

interface Entry {
  view: ObjectView;
  unreadable?: boolean;
  /** A reset not yet saved successfully: preserve its contradiction through coalescing and failed writes. */
  reset?: true;
  /** Open `follow` calls. At zero the object is unsubscribed but its copy is kept. */
  followers: number;
  /** The version this device last asked the daemon to resume from: what a reset in answer is read against. */
  asked: SyncVersion | 'none' | undefined;
  /** When it was last followed or changed (epoch ms): least recently used goes first. */
  usedAt: number;
}

const blank = (id: string, generation: number): ObjectView => ({
  id,
  generation,
  status: 'loading',
  value: undefined,
  version: undefined,
  asOf: undefined,
  gaps: [],
  more: false,
});

/**
 * The device's copy of what the daemon syncs (§14, "Device Sync"): objects by id, each resumed by the version held.
 *
 * It is the only thing that owns the link ({@link LinkKeeper}), the only writer of the cache, and holds no queue of
 * actions: what a person did is in {@link echo}, which cannot send anything. A copy loaded from the cache is `stale`
 * until the link says otherwise — a screen draws it at once with its "as of" and never as if it were live.
 */
export class SyncStore {
  readonly echo: EchoLedger;
  readonly #entries = new Map<string, Entry>();
  readonly #listeners = new Set<() => void>();
  /** What is waiting to be written: the row as it was when it changed, so an evicted copy is still written. */
  readonly #dirty = new Map<string, HeldObject>();
  readonly #dropped = new Set<string>();
  readonly #keeper: LinkKeeper;
  #connection: Connection = 'offline';
  #cancelFlush: (() => void) | undefined;
  /** The one write in flight (and what it loops over: whatever changed meanwhile is the next commit, never a queue). */
  #job: Promise<void> | undefined;
  #wiping: Promise<void> = Promise.resolve();
  /** Moves at every purge: a load or a write that began under an older one is dropped. */
  #generation = 0;
  #cancelWiped: (() => void) | undefined;
  #inFrame = false;
  #started = false;
  #disposed = false;
  #lifecycle = 0;
  #cancelLoad: (() => void) | undefined;
  /** Whether the device's copy has been read into memory. */
  #read = false;
  /** What was live when the tab went to rest, until the machine speaks of it again (see {@link rest}). */
  readonly #unanswered = new Set<string>();
  #cancelDoubt: (() => void) | undefined;

  constructor(private readonly deps: SyncStoreDeps) {
    this.echo = new EchoLedger(deps.now);
    // An echo that changes by itself (an act begun, answered, lost) is a view change; one the daemon's own row settles is
    // published with that row, in one update.
    this.echo.subscribe(() => {
      if (!this.#inFrame) this.#changed();
    });
    this.#keeper = new LinkKeeper({
      ...(deps.needsUnlock === undefined ? {} : { isUnlockRefusal: deps.needsUnlock }),
      transport: deps.transport,
      timers: deps.timers,
      wake: deps.wake,
      random: deps.random,
      onOpen: () => this.#opened(),
      onFrame: frame => this.#received(frame),
      onDown: () => this.#down(),
      probe: () => this.#resubscribe(),
    });
    this.#watchWipes();
  }

  #watchWipes(): void {
    this.#cancelWiped ??= this.deps.wiped?.(() => this.#purge());
  }

  /** Read what the device already holds, then dial. The cached copies are on screen before the daemon says a word. */
  async start(): Promise<void> {
    if (this.#disposed || this.#started) return;
    this.#started = true;
    this.#watchWipes();
    const lifecycle = ++this.#lifecycle;
    const generation = this.#generation;
    // Started again, what the device holds is in memory already: the link is dialled in this very moment.
    if (!this.#read) await this.#load(lifecycle, generation);
    if (!this.#started || lifecycle !== this.#lifecycle) return;
    this.#cancelLoad = undefined;
    if (this.#keeper.state === 'stopped') {
      this.#connection = 'connecting';
      this.#cancelDoubt?.();
      this.#cancelDoubt =
        this.#unanswered.size === 0 ? undefined : this.deps.timers.after(WAKE_PROBE_MS, () => this.#doubt());
      this.#keeper.start();
      this.#changed();
    }
  }

  /** Reads the device's copy, for at most {@link CACHE_READ_MS}; one that comes later is still taken. */
  #load(lifecycle: number, generation: number): Promise<void> {
    return new Promise<void>(resolve => {
      const cancel = this.deps.timers.after(CACHE_READ_MS, resolve);
      const finish = (): void => {
        cancel();
        resolve();
      };
      this.#cancelLoad = finish;
      void this.deps.cache
        .load(this.deps.daemonId)
        .then(held => {
          if (!this.#started || lifecycle !== this.#lifecycle || generation !== this.#generation) return;
          this.#read = true;
          this.#hydrate(held);
        })
        .catch(() => {
          // A cache that will not read is an empty one: the daemon answers with a reset.
        })
        .finally(finish);
    });
  }

  #hydrate(held: readonly HeldObject[]): void {
    for (const row of held) {
      if (!this.#valid(row.id, row.value)) continue;
      const entry = this.#entries.get(row.id);
      if (
        entry !== undefined &&
        (entry.view.status !== 'loading' || entry.view.value !== undefined || entry.view.version !== undefined)
      )
        continue;
      this.#entries.set(row.id, {
        followers: entry?.followers ?? 0,
        asked: entry?.asked,
        usedAt: row.usedAt,
        view: {
          ...blank(row.id, this.#generation),
          status: 'stale',
          value: row.value,
          version: row.version,
          asOf: row.asOf,
          more: row.more,
          gaps: row.gaps,
        },
      });
    }
    this.#changed();
    // A slow read may finish after the first subscribe, but never replaces a live answer.
    if (this.#keeper.state === 'open') this.#resubscribe();
  }

  /** Leave: write what is pending, close the link, and drop every subscription (the copies are kept in the cache). */
  stop(): Promise<void> {
    return this.#leave(false);
  }

  /**
   * Leave for as long as nobody looks (a hidden tab). The copies keep their standing: shown again ({@link start}) they are
   * asked about as after any wake, and one the machine has not spoken of within {@link WAKE_PROBE_MS}, or whose link fails, is
   * `stale` then. Said at once, "as of" would come and go over the chat at every return.
   */
  rest(): Promise<void> {
    return this.#leave(true);
  }

  async #leave(resting: boolean): Promise<void> {
    if (!this.#started) {
      if (!resting && this.#unanswered.size > 0) this.#down();
      return;
    }
    this.#started = false;
    this.#lifecycle += 1;
    this.#cancelLoad?.();
    this.#cancelLoad = undefined;
    this.#keeper.stop();
    if (resting)
      for (const entry of this.#wanted()) if (entry.view.status === 'live') this.#unanswered.add(entry.view.id);
    this.#down(resting);
    // Nothing new can arrive after stopping the keeper. Drain generations queued behind an old write or wipe.
    for (;;) {
      const wiping = this.#wiping;
      await this.flush();
      if (this.#job === undefined && this.#dirty.size === 0 && this.#dropped.size === 0 && wiping === this.#wiping)
        break;
    }
    this.#changed();
  }

  /** Forget this machine (an unpair): the copies, here and in the cache. */
  async forget(): Promise<void> {
    if (this.#disposed) return;
    this.#purge(false);
    await this.stop();
    this.#entries.clear();
    this.#dirty.clear();
    this.#dropped.clear();
    this.echo.clear();
    await this.#wiping;
    this.#cancelWiped?.();
    this.#cancelWiped = undefined;
    this.#changed();
  }

  /** Retire a replaced store: drop pending writes and memory, leave the saved copy, and release its wipe listener. */
  dispose(): Promise<void> {
    if (!this.#disposed) {
      this.#disposed = true;
      this.#started = false;
      this.#lifecycle += 1;
      this.#generation += 1;
      this.#cancelLoad?.();
      this.#cancelLoad = undefined;
      this.#cancelDoubt?.();
      this.#cancelFlush?.();
      this.#cancelFlush = undefined;
      this.#keeper.stop();
      this.#cancelWiped?.();
      this.#cancelWiped = undefined;
      this.#connection = 'offline';
      this.#dirty.clear();
      this.#dropped.clear();
      this.#entries.clear();
      this.echo.clear();
      this.#changed();
      this.#listeners.clear();
    }
    // A transaction already handed to the cache can finish; no queued follow-up or new write is allowed.
    return Promise.all([this.#job, this.#wiping]).then(() => undefined);
  }

  /**
   * What this device kept of the machine must go NOW (the held store was wiped): every value and echo body leaves memory,
   * nothing unwritten is written, a write in flight is followed by a wipe of the cache, and every followed object is asked
   * for again as new, so the daemon says what is true under its present standing.
   */
  #purge(restart = true): void {
    if (this.#disposed) return;
    this.#generation += 1;
    // Invalidate callbacks before clearing echoes: that clear can notify a reentrant observer.
    this.#keeper.stop();
    this.#cancelFlush?.();
    this.#cancelFlush = undefined;
    this.#dirty.clear();
    this.#dropped.clear();
    for (const [id, entry] of [...this.#entries]) {
      if (entry.followers === 0) this.#entries.delete(id);
      else {
        entry.view = blank(id, this.#generation);
        entry.asked = undefined;
        entry.unreadable = false;
        entry.reset = undefined;
      }
    }
    this.echo.clear();
    this.#wiping = Promise.all([this.#job, this.#wiping])
      .then(() => this.deps.cache.wipe(this.deps.daemonId))
      .catch(() => undefined);
    // A frame has no generation on the wire. A fresh socket makes every callback of the old one obsolete.
    this.#connection = this.#started && restart ? 'connecting' : 'offline';
    if (this.#started && restart) this.#keeper.start();
    this.#changed();
  }

  /** Follow an object until the returned release is called. The first follower subscribes; the last unsubscribes. */
  follow(id: string): () => void {
    if (this.#disposed) return () => undefined;
    this.#watchWipes();
    let entry = this.#entries.get(id);
    if (entry === undefined) {
      if (this.#followed() >= MAX_FOLLOWED)
        throw new RangeError(`a device follows at most ${MAX_FOLLOWED} objects at once`);
      entry = { followers: 0, view: blank(id, this.#generation), asked: undefined, usedAt: this.deps.now() };
      this.#entries.set(id, entry);
    } else if (entry.followers === 0 && this.#followed() >= MAX_FOLLOWED) {
      throw new RangeError(`a device follows at most ${MAX_FOLLOWED} objects at once`);
    }
    entry.followers += 1;
    entry.usedAt = this.deps.now();
    const ended = entry.view.status === 'gone';
    if (ended) this.#put(entry, { status: 'loading' });
    if (entry.followers === 1 || ended) this.#subscribe([id]);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const held = this.#entries.get(id);
      if (held === undefined || held.followers === 0) return;
      held.followers -= 1;
      if (held.followers === 0) {
        held.usedAt = this.deps.now();
        this.#keeper.send(unsubscribeText([id]));
        if (held.view.status === 'live') this.#put(held, { status: 'stale' });
        this.#trim();
      }
    };
  }

  get(id: string): ObjectView | undefined {
    return this.#entries.get(id)?.view;
  }

  connection(): Connection {
    return this.#connection;
  }

  /** Why the link is not live, for a screen that says it: `refused` and `locked` wait for a person or a wake, `waiting` retries. */
  link(): LinkState {
    return this.#keeper.state;
  }

  /** Every change to anything, for `useSyncExternalStore`: the snapshot (`get`, `connection`) is stable between calls. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** A person asked to try the link again after a refusal. */
  retry(): void {
    if (this.#disposed) return;
    if (this.#readAgain() && this.#keeper.state === 'open') this.#resubscribe();
    this.#keeper.connect();
  }

  /**
   * Write a bounded batch to the cache (or say that it could not: it is a cache). One commit is in flight at a time;
   * one more coalesces what arrives meanwhile. Further live changes wait for the next flush; stop drains until quiet.
   */
  flush(): Promise<void> {
    this.#cancelFlush?.();
    this.#cancelFlush = undefined;
    if (this.#job === undefined && (this.#dirty.size > 0 || this.#dropped.size > 0)) this.#job = this.#writes();
    return Promise.all([this.#job, this.#wiping]).then(() => undefined);
  }

  async #writes(): Promise<void> {
    const generation = this.#generation;
    const wiping = this.#wiping;
    try {
      await wiping;
      for (let batch = 0; batch < MAX_FLUSH_COMMITS && (this.#dirty.size > 0 || this.#dropped.size > 0); batch += 1) {
        if (generation !== this.#generation) return;
        const rows = [...this.#dirty.values()];
        const drop = [...this.#dropped];
        const keep = new Set(this.#wanted().map(entry => entry.view.id));
        this.#dirty.clear();
        this.#dropped.clear();
        try {
          await this.deps.cache.commit(this.deps.daemonId, rows, drop, keep);
          if (generation === this.#generation) {
            for (const row of rows) {
              const entry = this.#entries.get(row.id);
              if (row.reset === true && entry !== undefined) entry.reset = undefined;
            }
          }
        } catch {
          // A cache that will not write is a cache: memory is the truth.
        }
        // A purge during the write has already cleared what was waiting; the loop ends with nothing left.
        if (generation !== this.#generation) return;
      }
    } finally {
      this.#job = undefined;
      if (this.#dirty.size > 0 || this.#dropped.size > 0) this.#scheduleFlush();
    }
  }

  #followed(): number {
    let count = 0;
    for (const entry of this.#entries.values()) if (entry.followers > 0) count += 1;
    return count;
  }

  #wanted(): Entry[] {
    return [...this.#entries.values()].filter(entry => entry.followers > 0);
  }

  #opened(): void {
    this.#connection = 'live';
    this.#readAgain();
    this.#resubscribe();
    this.#changed();
  }

  #down(resting = false): void {
    this.#connection = 'offline';
    this.echo.linkLost();
    this.#cancelDoubt?.();
    this.#cancelDoubt = undefined;
    if (!resting) {
      this.#unanswered.clear();
      for (const entry of this.#entries.values())
        if (entry.view.status === 'live') this.#put(entry, { status: 'stale' });
    }
    this.#changed();
  }

  /** The tab is back, and the machine has said nothing yet of these. */
  #doubt(): void {
    this.#cancelDoubt = undefined;
    for (const id of this.#unanswered) {
      const entry = this.#entries.get(id);
      if (entry?.view.status === 'live') this.#put(entry, { status: 'stale' });
    }
    this.#unanswered.clear();
    this.#changed();
  }

  /** Subscribe to everything wanted from the version each copy is at. Returns whether anything was asked. */
  #resubscribe(): boolean {
    return this.#subscribe(this.#wanted().map(entry => entry.view.id));
  }

  #subscribe(ids: readonly string[]): boolean {
    const objects = ids.flatMap(id => {
      const entry = this.#entries.get(id);
      if (entry === undefined || entry.view.status === 'unsupported') return [];
      const from = entry.view.version ?? ('none' as const);
      entry.asked = from;
      return [{ id, from }];
    });
    return objects.length > 0 && this.#keeper.send(subscribeText(objects));
  }

  /** Handles one frame; whether it was one this store can read (an unreadable one drops the link: backoff, then dial again). */
  #received(raw: string | Uint8Array): boolean {
    const frame = parseDaemonFrame(raw);
    // A frame this store cannot read means the two ends no longer speak the same thing: the link is lost and dialled again on
    // the backoff, and every copy stays on screen as stale until the daemon says otherwise.
    if (frame === undefined) {
      this.#keeper.fail('the machine sent something this page cannot read');
      return false;
    }
    const entry = this.#entries.get(frame.object);
    if (entry === undefined || entry.followers === 0 || entry.view.status === 'unsupported') return true;
    this.#unanswered.delete(frame.object);
    const shown = this.#apply(entry, frame);
    entry.usedAt = this.deps.now();
    // The daemon's row and the end of the echo that stood for it are ONE update: the echo is settled before anyone is told.
    this.#inFrame = true;
    this.echo.confirmMany(shown);
    this.#inFrame = false;
    this.#changed();
    return true;
  }

  /** Applies one frame; returns the request ids of the acts the daemon's own row now shows (their echoes are done). */
  #apply(entry: Entry, frame: DaemonFrame): readonly string[] {
    const held = entry.view.version;
    switch (frame.t) {
      case 'sync-reset': {
        // A reset OLDER than what is held is a delayed answer (another tab, a late frame) unless the daemon said, in answer
        // to the version this device asked from, that it is behind it: only that explicit answer rolls a view back.
        const asked = entry.asked;
        const rollback =
          asked !== undefined &&
          asked !== 'none' &&
          held !== undefined &&
          sameVersion(held, asked) &&
          olderThan(frame.version, asked);
        if (held !== undefined && olderThan(frame.version, held) && !rollback) return [];
        if (!this.#valid(entry.view.id, frame.snapshot)) {
          this.#unreadable(entry, entry.asked === 'none');
          return [];
        }
        entry.unreadable = false;
        entry.asked = undefined;
        this.#put(entry, {
          status: 'live',
          value: frame.snapshot,
          version: frame.version,
          asOf: this.deps.now(),
          gaps: [],
          more: frame.more,
        });
        entry.reset = true;
        this.#save(entry);
        return this.#acts(entry.view.id, frame.snapshot);
      }
      case 'sync-idle':
        if (held !== undefined && sameVersion(held, frame.version)) {
          entry.asked = undefined;
          this.#put(entry, { status: 'live', asOf: this.deps.now() });
          this.#save(entry);
          return [];
        }
        this.#askAgain(entry);
        return [];
      case 'sync-gone':
        this.#put(entry, { status: 'gone', value: undefined, version: undefined, gaps: [], more: false });
        this.#dirty.delete(entry.view.id);
        this.#dropped.add(entry.view.id);
        this.#scheduleFlush();
        return [];
      case 'sync-change': {
        if (held === undefined || held.epoch !== frame.version.epoch) {
          this.#askAgain(entry);
          return [];
        }
        if (frame.version.seq <= held.seq) return [];
        try {
          const value = applyChange(entry.view.value, frame.change);
          // A list the device would grow past its bound is read again as a fresh, bounded page.
          if (Array.isArray(value) && value.length > MAX_APPEND_ITEMS) {
            this.#askAgain(entry);
            return [];
          }
          if (!this.#valid(entry.view.id, value)) {
            this.#unreadable(entry, false);
            return [];
          }
          entry.unreadable = false;
          const gaps =
            frame.change.op === 'gap' ? [...entry.view.gaps, frame.change.reason].slice(-MAX_GAPS) : entry.view.gaps;
          entry.asked = undefined;
          this.#put(entry, { status: 'live', value, version: frame.version, asOf: this.deps.now(), gaps });
          this.#save(entry);
          return frame.change.op === 'append'
            ? frame.change.items.flatMap(item => this.#acts(entry.view.id, item))
            : frame.change.op === 'gap'
              ? []
              : this.#acts(entry.view.id, value);
        } catch (error) {
          if (!(error instanceof SyncApplyError)) throw error;
          this.#askAgain(entry);
          return [];
        }
      }
    }
  }

  /** The request ids a row of this object's kind carries; none for a kind that said nothing, or a reader that fails. */
  #acts(id: string, row: JsonValue | undefined): readonly string[] {
    const kind = this.deps.kinds?.[id.slice(0, Math.max(0, id.indexOf(':')))];
    if (kind === undefined || row === undefined) return [];
    try {
      return kind.requestIds(row);
    } catch {
      return [];
    }
  }

  #valid(id: string, value: JsonValue | undefined): boolean {
    const kind = this.deps.kinds?.[id.slice(0, Math.max(0, id.indexOf(':')))];
    if (kind?.validate === undefined) return true;
    try {
      return value !== undefined && kind.validate(value);
    } catch {
      return false;
    }
  }

  #unreadable(entry: Entry, fresh: boolean): void {
    const unsupported = entry.unreadable === true && fresh;
    entry.unreadable = true;
    this.#put(entry, { status: unsupported ? 'unsupported' : 'unreadable', version: undefined });
    if (unsupported) this.#keeper.send(unsubscribeText([entry.view.id]));
    else this.#subscribe([entry.view.id]);
  }

  /** A new connection, retry or recovered standing gives unreadable objects one fresh attempt. */
  #readAgain(): boolean {
    let changed = false;
    for (const entry of this.#entries.values()) {
      if (entry.view.status !== 'unreadable' && entry.view.status !== 'unsupported') continue;
      entry.unreadable = false;
      this.#put(entry, { status: entry.view.value === undefined ? 'loading' : 'stale' });
      changed = true;
    }
    if (changed) this.#changed();
    return changed;
  }

  /** The copy and the daemon disagree: ask for the object as new (`none`), and the daemon answers with a reset. */
  #askAgain(entry: Entry): void {
    this.#put(entry, { status: entry.view.status === 'unreadable' ? 'unreadable' : 'stale', version: undefined });
    this.#subscribe([entry.view.id]);
  }

  #put(entry: Entry, change: Partial<Omit<ObjectView, 'id'>>): void {
    entry.view = { ...entry.view, ...change };
  }

  #save(entry: Entry): void {
    const view = entry.view;
    if (view.version === undefined) return;
    const reset = entry.reset === true || this.#dirty.get(view.id)?.reset === true;
    this.#dirty.set(view.id, {
      id: view.id,
      version: view.version,
      value: view.value,
      asOf: view.asOf ?? 0,
      more: view.more,
      gaps: view.gaps,
      usedAt: entry.usedAt,
      ...(reset ? { reset: true as const } : {}),
    });
    this.#dropped.delete(view.id);
    this.#scheduleFlush();
  }

  /** Over the bound, the least recently used copies of objects nobody follows leave memory (their rows stay in the cache). */
  #trim(): void {
    const idle = [...this.#entries.values()].filter(entry => entry.followers === 0);
    if (idle.length <= MAX_IDLE_ENTRIES) return;
    idle.sort((a, b) => a.usedAt - b.usedAt);
    for (const entry of idle.slice(0, idle.length - MAX_IDLE_ENTRIES)) this.#entries.delete(entry.view.id);
  }

  #scheduleFlush(): void {
    this.#cancelFlush ??= this.deps.timers.after(FLUSH_AFTER_MS, () => {
      this.#cancelFlush = undefined;
      void this.flush();
    });
  }

  #changed(): void {
    for (const listener of [...this.#listeners]) listener();
  }
}

const sameVersion = (a: SyncVersion, b: SyncVersion): boolean => a.epoch === b.epoch && a.seq === b.seq;

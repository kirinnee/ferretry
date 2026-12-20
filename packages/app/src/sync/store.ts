import type { SyncVersion } from '@ferretry/kernel/contract';
import type { JsonValue } from '@ferretry/std';
import { applyChange, SyncApplyError } from './apply.ts';
import type { HeldObject, SyncCache } from './cache.ts';
import { EchoLedger } from './echo.ts';
import { type DaemonFrame, parseDaemonFrame, subscribeText, unsubscribeText } from './frames.ts';
import { LinkKeeper, type SyncTransport, type TimerPort, type WakePort } from './resume.ts';

/** The most objects one link follows: the daemon's own bound (§14), so a device never has a sixty-fifth refused. */
export const MAX_FOLLOWED = 64;
/** Changes are written to the cache this long after the last one: a burst is one transaction. */
export const FLUSH_AFTER_MS = 250;

/** How current one object's copy is. */
type ObjectStatus =
  /** Nothing held and nothing yet answered. */
  | 'loading'
  /** The daemon has said, on this link, that the value is current (a reset, a change or an idle). */
  | 'live'
  /** A copy the device holds that the link has not confirmed since it was last up: draw it with its "as of". */
  | 'stale'
  /** The daemon says it is not this device's, or is not there. */
  | 'gone';

/** One object as a screen reads it. A new object is made on every change, so `===` says whether it moved. */
export interface ObjectView {
  readonly id: string;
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
}

interface Entry {
  view: ObjectView;
  /** Open `follow` calls. At zero the object is unsubscribed but its copy is kept. */
  followers: number;
}

const blank = (id: string): ObjectView => ({
  id,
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
  readonly #dirty = new Set<string>();
  readonly #dropped = new Set<string>();
  readonly #keeper: LinkKeeper;
  #connection: Connection = 'offline';
  #cancelFlush: (() => void) | undefined;
  #flushing: Promise<void> = Promise.resolve();
  #started = false;

  constructor(private readonly deps: SyncStoreDeps) {
    this.echo = new EchoLedger(deps.now);
    this.#keeper = new LinkKeeper({
      transport: deps.transport,
      timers: deps.timers,
      wake: deps.wake,
      random: deps.random,
      onOpen: () => this.#opened(),
      onFrame: frame => this.#received(frame),
      onDown: () => this.#down(),
      probe: () => this.#resubscribe(),
    });
  }

  /** Read what the device already holds, then dial. The cached copies are on screen before the daemon says a word. */
  async start(): Promise<void> {
    if (this.#started) return;
    this.#started = true;
    let held: readonly HeldObject[] = [];
    try {
      held = await this.deps.cache.load(this.deps.daemonId);
    } catch {
      // A cache that will not read is an empty one: the daemon answers every object with a reset.
    }
    if (!this.#started) return;
    for (const row of held) {
      if (this.#entries.has(row.id)) continue;
      this.#entries.set(row.id, {
        followers: 0,
        view: { ...blank(row.id), status: 'stale', value: row.value, version: row.version, asOf: row.asOf },
      });
    }
    this.#changed();
    this.#connection = 'connecting';
    this.#keeper.start();
  }

  /** Leave: write what is pending, close the link, and drop every subscription (the copies are kept in the cache). */
  async stop(): Promise<void> {
    if (!this.#started) return;
    this.#started = false;
    this.#keeper.stop();
    this.#connection = 'offline';
    await this.flush();
    this.#changed();
  }

  /** Forget this machine (an unpair): the copies, here and in the cache. */
  async forget(): Promise<void> {
    await this.stop();
    this.#entries.clear();
    this.#dirty.clear();
    this.#dropped.clear();
    await this.deps.cache.wipe(this.deps.daemonId).catch(() => undefined);
    this.#changed();
  }

  /** Follow an object until the returned release is called. The first follower subscribes; the last unsubscribes. */
  follow(id: string): () => void {
    let entry = this.#entries.get(id);
    if (entry === undefined) {
      if (this.#followed() >= MAX_FOLLOWED)
        throw new RangeError(`a device follows at most ${MAX_FOLLOWED} objects at once`);
      entry = { followers: 0, view: blank(id) };
      this.#entries.set(id, entry);
    } else if (entry.followers === 0 && this.#followed() >= MAX_FOLLOWED) {
      throw new RangeError(`a device follows at most ${MAX_FOLLOWED} objects at once`);
    }
    entry.followers += 1;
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
        this.#keeper.send(unsubscribeText([id]));
        if (held.view.status === 'live') this.#put(held, { status: 'stale' });
      }
    };
  }

  get(id: string): ObjectView | undefined {
    return this.#entries.get(id)?.view;
  }

  connection(): Connection {
    return this.#connection;
  }

  /** Every change to anything, for `useSyncExternalStore`: the snapshot (`get`, `connection`) is stable between calls. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** A person asked to try the link again after a refusal. */
  retry(): void {
    this.#keeper.connect();
  }

  /** Write what is pending to the cache, as ONE transaction, and say when it landed (or that it could not: it is a cache). */
  flush(): Promise<void> {
    this.#cancelFlush?.();
    this.#cancelFlush = undefined;
    const rows: HeldObject[] = [];
    for (const id of this.#dirty) {
      const view = this.#entries.get(id)?.view;
      if (view?.version !== undefined)
        rows.push({ id, version: view.version, value: view.value, asOf: view.asOf ?? 0 });
    }
    const drop = [...this.#dropped];
    this.#dirty.clear();
    this.#dropped.clear();
    if (rows.length === 0 && drop.length === 0) return this.#flushing;
    this.#flushing = this.#flushing
      .then(() => this.deps.cache.commit(this.deps.daemonId, rows, drop))
      .catch(() => undefined);
    return this.#flushing;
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
    this.#resubscribe();
    this.#changed();
  }

  #down(): void {
    this.#connection = 'offline';
    this.echo.linkLost();
    for (const entry of this.#entries.values()) {
      if (entry.view.status === 'live') this.#put(entry, { status: 'stale' });
    }
    this.#changed();
  }

  /** Subscribe to everything wanted from the version each copy is at. Returns whether anything was asked. */
  #resubscribe(): boolean {
    return this.#subscribe(this.#wanted().map(entry => entry.view.id));
  }

  #subscribe(ids: readonly string[]): boolean {
    const objects = ids.flatMap(id => {
      const view = this.#entries.get(id)?.view;
      return view === undefined ? [] : [{ id, from: view.version ?? ('none' as const) }];
    });
    return objects.length > 0 && this.#keeper.send(subscribeText(objects));
  }

  #received(raw: string | Uint8Array): void {
    const frame = parseDaemonFrame(raw);
    // A frame this store cannot read means the two ends no longer speak the same thing: every object is asked for again.
    if (frame === undefined) {
      this.#resubscribe();
      return;
    }
    const entry = this.#entries.get(frame.object);
    if (entry === undefined || entry.followers === 0) return;
    this.#apply(entry, frame);
    this.#changed();
  }

  #apply(entry: Entry, frame: DaemonFrame): void {
    const held = entry.view.version;
    switch (frame.t) {
      case 'sync-reset':
        this.#put(entry, {
          status: 'live',
          value: frame.snapshot,
          version: frame.version,
          asOf: this.deps.now(),
          gaps: [],
          more: frame.more,
        });
        this.#save(entry);
        return;
      case 'sync-idle':
        if (held !== undefined && sameVersion(held, frame.version)) {
          this.#put(entry, { status: 'live', asOf: this.deps.now() });
          this.#save(entry);
          return;
        }
        this.#askAgain(entry);
        return;
      case 'sync-gone':
        this.#put(entry, { status: 'gone', value: undefined, version: undefined, gaps: [], more: false });
        this.#dirty.delete(entry.view.id);
        this.#dropped.add(entry.view.id);
        this.#scheduleFlush();
        return;
      case 'sync-change': {
        if (held === undefined || held.epoch !== frame.version.epoch) {
          this.#askAgain(entry);
          return;
        }
        if (frame.version.seq <= held.seq) return;
        try {
          const value = applyChange(entry.view.value, frame.change);
          const gaps = frame.change.op === 'gap' ? [...entry.view.gaps, frame.change.reason] : entry.view.gaps;
          this.#put(entry, { status: 'live', value, version: frame.version, asOf: this.deps.now(), gaps });
          this.#save(entry);
          return;
        } catch (error) {
          if (!(error instanceof SyncApplyError)) throw error;
          this.#askAgain(entry);
          return;
        }
      }
    }
  }

  /** The copy and the daemon disagree: ask for the object as new (`none`), and the daemon answers with a reset. */
  #askAgain(entry: Entry): void {
    this.#put(entry, { status: 'stale', version: undefined });
    this.#subscribe([entry.view.id]);
  }

  #put(entry: Entry, change: Partial<Omit<ObjectView, 'id'>>): void {
    entry.view = { ...entry.view, ...change };
  }

  #save(entry: Entry): void {
    this.#dirty.add(entry.view.id);
    this.#dropped.delete(entry.view.id);
    this.#scheduleFlush();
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

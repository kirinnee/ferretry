import { type ProjectIndex, ProjectFolderRefused } from './build.ts';

/** A read of an index older than this answers the old one and starts a rebuild (owner decision D5: no watcher). */
export const STALE_AFTER_MS = 30_000;

/** The most projects held in memory at once; the oldest idle one goes first. A project's index is a few MB
 * of names, and some tens of MB for one at the file cap. */
export const MAX_CACHED_PROJECTS = 16;

/** The most names held in memory at once, over every project: the oldest idle lists go first, never the newest one. */
export const MAX_HELD_NAMES = 400_000;

/**
 * The most builds that run at once, across every project. A build walks a disk and holds descriptors, and it is the one
 * thing here a caller can ask for by naming a project; the rest wait their turn rather than all starting together.
 */
export const MAX_CONCURRENT_BUILDS = 2;

/** Every held project is building or waiting to, so there is no room to take another: say so, retry later. */
export class IndexCacheBusy extends Error {
  constructor() {
    super('every project index slot is busy building');
    this.name = 'IndexCacheBusy';
  }
}

interface Entry {
  index: ProjectIndex | undefined;
  /** When `index` was last built, or a rebuild last failed (so a broken project is not retried on every read). */
  checkedMs: number;
  running: Promise<ProjectIndex> | undefined;
  /** Bumped each time something is known to have changed the folder ({@link ProjectIndexCache.invalidate}). */
  changes: number;
  /** The `changes` value the last finished build started under: an index built under an older one is already out of date. */
  builtAt: number;
}

/** Whether a build is due: the index is old, or something changed the folder after the build that made it began. */
const due = (entry: Entry, nowMs: number, staleMs: number): boolean =>
  entry.builtAt !== entry.changes || nowMs - entry.checkedMs >= staleMs;

/** What a reader gets: an index, and whether a newer one is being built behind it. */
export interface CachedIndex {
  readonly index: ProjectIndex;
  readonly rebuilding: boolean;
}

/** What a badge gets: the index if there is one yet, and whether one is being built. */
export interface CachedStatus {
  readonly index: ProjectIndex | undefined;
  readonly rebuilding: boolean;
}

/**
 * The indexes in memory, one per project: built on the first read, answered from memory after that, and rebuilt behind a
 * read once they are {@link STALE_AFTER_MS} old (stale-while-revalidate).
 *
 * MEMORY ONLY, deliberately. A list of every file name written into `state/` is one more place names could leak from
 * (backups, copies) for no real speed gain: a rebuild costs a second or so for an ordinary project and some seconds for a very large one. One build per
 * project runs at a time and a second request joins it; at most {@link MAX_CONCURRENT_BUILDS} run at once and the rest
 * queue; at most {@link MAX_CACHED_PROJECTS} projects are held, and when every one of them is building another is
 * refused ({@link IndexCacheBusy}) rather than held past the bound. The clock is injected so staleness is proved without
 * waiting.
 *
 * A rebuild the privacy policy refuses (`ProjectFolderRefused('private')`) DISCARDS the index it had: what was private is
 * no longer answered from memory. A rebuild that merely failed keeps the old one.
 */
export class ProjectIndexCache {
  private readonly entries = new Map<string, Entry>();
  private building = 0;
  /** Builds queued for a slot, each remembering the entry it was asked for, so evicting that entry can cancel it. */
  private readonly waiting: {
    readonly entry: Entry;
    readonly begin: () => void;
    readonly cancel: (e: Error) => void;
  }[] = [];

  constructor(
    /** `patient`: nobody waits for this build, so it may take longer (a first build has a reader on an open connection). */
    private readonly build: (
      path: string,
      holdSlot: (work: Promise<unknown>) => void,
      patient: boolean,
    ) => Promise<ProjectIndex>,
    private readonly nowMs: () => number,
    private readonly staleMs: number = STALE_AFTER_MS,
    private readonly maxNames: number = MAX_HELD_NAMES,
  ) {}

  /** How many projects are held (an index, or a build in flight). */
  size(): number {
    return this.entries.size;
  }

  /**
   * Forgets a project's index at once: what the place was is no longer what is registered. A build of it still WAITING
   * for a slot is cancelled (its waiting readers are told the folder is unavailable) rather than left in the queue, which
   * would let evicted work pile up past the bound; one already RUNNING keeps its slot until it ends, so it stays counted.
   */
  evict(key: string): void {
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    this.entries.delete(key);
    const queued = this.waiting.findIndex(waiter => waiter.entry === entry);
    if (queued >= 0) this.waiting.splice(queued, 1)[0]?.cancel(new ProjectFolderRefused('unavailable'));
  }

  /**
   * Marks a project's index out of date: something (a ferret's turn ended in it) may have changed its files. Nothing is
   * built now — the next read answers the old index at once and rebuilds behind it, so a burst of turn ends costs one
   * build, not one each. A build already running began before this change, so it does not clear it: it is answered, then
   * the next read rebuilds. A project not held has nothing to mark (its first read builds anyway) and is NOT created here,
   * so a quiet project is never held in memory by a ferret's activity.
   */
  invalidate(key: string): void {
    const entry = this.entries.get(key);
    if (entry !== undefined) entry.changes += 1;
  }

  /**
   * The index to answer with. The FIRST read waits for the build (and throws what it throws: a refused folder); a later
   * one never waits — an old index is answered at once and, when it is stale, rebuilt behind the answer.
   */
  async read(key: string, path: string): Promise<CachedIndex> {
    const entry = this.entry(key);
    if (entry.index === undefined) {
      const index = await this.run(key, entry, path);
      return { index, rebuilding: entry.running !== undefined };
    }
    if (entry.running === undefined && due(entry, this.nowMs(), this.staleMs)) this.background(key, entry, path);
    return { index: entry.index, rebuilding: entry.running !== undefined };
  }

  /** The state without waiting: a project never built starts its first build and answers none yet. */
  status(key: string, path: string): CachedStatus {
    const entry = this.entry(key);
    if (entry.index === undefined || (entry.running === undefined && due(entry, this.nowMs(), this.staleMs)))
      this.background(key, entry, path);
    return { index: entry.index, rebuilding: entry.running !== undefined };
  }

  /** Starts a rebuild now (or joins the one running) and answers without waiting for it. */
  rescan(key: string, path: string): CachedStatus {
    const entry = this.entry(key);
    this.background(key, entry, path);
    return { index: entry.index, rebuilding: true };
  }

  private entry(key: string): Entry {
    const held = this.entries.get(key);
    if (held !== undefined) {
      // Most recently used goes last, so the first key is the oldest.
      this.entries.delete(key);
      this.entries.set(key, held);
      return held;
    }
    // Room is made BEFORE the new one is held, so a full cache of running builds never grows past its bound.
    for (const [other, candidate] of this.entries) {
      if (this.entries.size < MAX_CACHED_PROJECTS) break;
      if (candidate.running === undefined) this.entries.delete(other);
    }
    if (this.entries.size >= MAX_CACHED_PROJECTS) throw new IndexCacheBusy();
    const entry: Entry = { index: undefined, checkedMs: 0, running: undefined, changes: 0, builtAt: 0 };
    this.entries.set(key, entry);
    return entry;
  }

  /** Lets the oldest lists nobody is building go until the names held fit {@link MAX_HELD_NAMES}; `newest` stays. */
  private makeRoom(newest: Entry): void {
    let names = 0;
    for (const held of this.entries.values()) names += held.index?.files.length ?? 0;
    for (const [key, held] of this.entries) {
      if (names <= this.maxNames) return;
      if (held === newest || held.running !== undefined) continue;
      this.entries.delete(key);
      names -= held.index?.files.length ?? 0;
    }
  }

  /** Starts the build now when one of the {@link MAX_CONCURRENT_BUILDS} slots is free (synchronously), else when one is. */
  private start(path: string, entry: Entry): Promise<ProjectIndex> {
    if (this.building >= MAX_CONCURRENT_BUILDS)
      return new Promise<ProjectIndex>((resolve, reject) => {
        this.waiting.push({
          entry,
          begin: () => {
            this.start(path, entry).then(resolve, reject);
          },
          cancel: reject,
        });
      });
    this.building += 1;
    // Work the build leaves running behind its answer (a read in flight at its deadline): the slot is not free until it stops.
    const outliving: Promise<unknown>[] = [];
    const release = async (): Promise<void> => {
      for (let work = outliving.splice(0); work.length > 0; work = outliving.splice(0)) await Promise.allSettled(work);
      this.building -= 1;
      this.waiting.shift()?.begin();
    };
    let started: Promise<ProjectIndex>;
    try {
      // Whoever reads while there is no index yet waits for this very build; behind an index nobody does.
      started = this.build(path, work => void outliving.push(work), entry.index !== undefined);
    } catch (error) {
      started = Promise.reject(error);
    }
    // A side branch: giving the slot back never delays what the caller is told.
    started.then(release, release);
    return started;
  }

  /** One build per project: a second caller gets the promise already running. */
  private run(key: string, entry: Entry, path: string): Promise<ProjectIndex> {
    // What the build is told it is building for: a change that arrives after this is not covered by it.
    const changes = entry.changes;
    const first = entry.index === undefined;
    entry.running ??= this.start(path, entry)
      .then(
        index => {
          entry.index = index;
          entry.checkedMs = this.nowMs();
          entry.builtAt = changes;
          this.makeRoom(entry);
          return index;
        },
        (error: unknown) => {
          // A failed rebuild is not retried on every read until something else changes (the stale interval holds it off).
          entry.builtAt = changes;
          // What the privacy policy refuses is not answered from memory any longer; a hiccup keeps what there is.
          if (error instanceof ProjectFolderRefused && error.reason === 'private') {
            entry.index = undefined;
            if (this.entries.get(key) === entry) this.entries.delete(key);
          }
          throw error;
        },
      )
      .finally(() => {
        entry.running = undefined;
        // The first build ran out of the time a reader can wait: what it found is answered, and one that may take longer
        // follows at once, so a large project on a slow machine is whole a little later instead of never.
        if (first && entry.index?.late === true && this.entries.get(key) === entry) this.background(key, entry, path);
      });
    return entry.running;
  }

  /** A build nobody waits on: its failure keeps the index there is, and is not retried until the next stale interval. */
  private background(key: string, entry: Entry, path: string): void {
    this.run(key, entry, path).catch(() => {
      entry.checkedMs = this.nowMs();
    });
  }
}

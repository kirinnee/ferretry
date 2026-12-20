/** A cache may be removed only on committed Ferrets lineage, never on an incomplete roster or a missing disk record. */
export type RetentionStanding = 'present' | 'gone' | 'unavailable';

/** Disposable disk folds, separate from the exact request index inside each fold (which is never evicted). */
export const CONTEXT_FOLD_LIMIT = 2_000;
const BATCH = 32;

export interface ContextRetentionDeps {
  readonly standing: (ferret: string) => Promise<RetentionStanding>;
  readonly list: () => Promise<readonly string[]>;
  readonly remove: (ferret: string) => Promise<void>;
  readonly discard: (ferret: string) => void;
  readonly info?: (ferret: string) => Promise<{ readonly live: boolean; readonly createdAt: number } | undefined>;
  readonly yieldToLoop: () => Promise<void>;
}

/** Committed deletion, crash-orphan cleanup, and serialized admission to a bounded, rebuildable disk cache. */
export class ContextRetention {
  #sweeping: Promise<void> | undefined;
  #serial: Promise<void> = Promise.resolve();
  #loaded = false;
  readonly #names = new Set<string>();
  readonly #writing = new Set<string>();
  readonly #pins = new Map<string, number>();
  readonly #evicting = new Map<string, Promise<boolean>>();
  constructor(private readonly deps: ContextRetentionDeps) {}

  /** A read already in progress cannot be evicted; one arriving during eviction waits and rebuilds afterwards. */
  async read<T>(ferret: string, work: () => Promise<T>): Promise<T> {
    for (;;) {
      const evicting = this.#evicting.get(ferret);
      if (evicting === undefined) break;
      await evicting;
    }
    const release = this.hold([ferret]);
    try {
      return await work();
    } finally {
      release();
    }
  }

  /** Keep an entire requested working set until its analysis/background batch is finished. */
  hold(ferrets: readonly string[]): () => void {
    const unique = [...new Set(ferrets)];
    for (const ferret of unique) this.#pins.set(ferret, (this.#pins.get(ferret) ?? 0) + 1);
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      for (const ferret of unique) {
        const remaining = (this.#pins.get(ferret) ?? 1) - 1;
        if (remaining === 0) this.#pins.delete(ferret);
        else this.#pins.set(ferret, remaining);
      }
    };
  }

  async check(ferret: string): Promise<RetentionStanding> {
    const standing = await this.deps.standing(ferret).catch(() => 'unavailable' as const);
    if (standing === 'gone') {
      this.deps.discard(ferret);
      await this.deps.remove(ferret).then(
        () => {
          // An in-flight writer keeps a conservative reservation until the next listing, even if purge wins first.
          if (!this.#writing.has(ferret)) this.#names.delete(ferret);
        },
        () => undefined,
      );
    }
    return standing;
  }

  /** Evict BEFORE writing. Failed enumeration/removal skips caching; the caller still owns its in-memory answer. */
  async write(ferret: string, work: () => Promise<void>): Promise<void> {
    await this.#run(async () => {
      if (!this.#loaded && !(await this.#load())) return;
      if ((await this.check(ferret)) !== 'present') return;
      const target = this.#names.has(ferret) ? CONTEXT_FOLD_LIMIT : CONTEXT_FOLD_LIMIT - 1;
      if (!(await this.#trim(target, undefined, true))) return;
      // Reserve even if the disk write fails after landing: the count is always an upper bound, never an undercount.
      this.#names.add(ferret);
      this.#writing.add(ferret);
      try {
        await work();
      } finally {
        this.#writing.delete(ferret);
      }
    }).catch(() => undefined);
  }

  async sweep(signal?: AbortSignal): Promise<void> {
    this.#sweeping ??= this.#run(async () => {
      if (!(await this.#load())) return;
      const names = [...this.#names];
      for (let index = 0; index < names.length; index += 1) {
        if (signal?.aborted) return;
        await this.check(names[index] as string);
        if ((index + 1) % BATCH === 0) await this.deps.yieldToLoop();
      }
      await this.#trim(CONTEXT_FOLD_LIMIT, signal, false);
    }).finally(() => {
      this.#sweeping = undefined;
    });
    await this.#sweeping;
  }

  async #run(work: () => Promise<void>): Promise<void> {
    const next = this.#serial.then(work);
    this.#serial = next.catch(() => undefined);
    await next;
  }

  async #load(): Promise<boolean> {
    const names = await this.deps.list().catch(() => undefined);
    this.#loaded = names !== undefined;
    if (names === undefined) return false;
    this.#names.clear();
    for (const name of names) this.#names.add(name);
    return true;
  }

  async #trim(target: number, signal: AbortSignal | undefined, stopOnFailure: boolean): Promise<boolean> {
    if (this.#names.size <= target) return true;
    const candidates: { ferret: string; live: boolean; createdAt: number }[] = [];
    const names = [...this.#names];
    // State is refreshed at eviction, so a ferret that ended since its last write goes before live ones.
    for (let index = 0; index < names.length; index += 1) {
      if (signal?.aborted) return false;
      const ferret = names[index] as string;
      if (!this.#pins.has(ferret)) {
        const info = await this.deps.info?.(ferret).catch(() => undefined);
        candidates.push({ ferret, live: info?.live ?? true, createdAt: info?.createdAt ?? 0 });
      }
      if ((index + 1) % BATCH === 0) await this.deps.yieldToLoop();
    }
    candidates.sort(
      (a, b) => Number(a.live) - Number(b.live) || a.createdAt - b.createdAt || a.ferret.localeCompare(b.ferret),
    );
    let removed = 0;
    for (const candidate of candidates) {
      if (this.#names.size <= target) break;
      if (signal?.aborted) return false;
      if (this.#pins.has(candidate.ferret)) continue;
      if (!(await this.#evict(candidate.ferret))) {
        if (stopOnFailure) return false;
        continue;
      }
      removed += 1;
      if (removed % BATCH === 0) await this.deps.yieldToLoop();
    }
    return this.#names.size <= target;
  }

  async #evict(ferret: string): Promise<boolean> {
    const removal = Promise.resolve().then(async () => {
      try {
        await this.deps.remove(ferret);
        this.#names.delete(ferret);
        this.deps.discard(ferret);
        return true;
      } catch {
        return false;
      }
    });
    this.#evicting.set(ferret, removal);
    try {
      return await removal;
    } finally {
      this.#evicting.delete(ferret);
    }
  }
}

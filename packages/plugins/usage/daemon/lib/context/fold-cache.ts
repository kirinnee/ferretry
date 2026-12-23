import type { FoldStore } from './fold-reads.ts';
import type { FerretFold, FoldSnapshot } from './fold-state.ts';

/** The snapshots kept beside their folds: the newest this many, and no more than the cache's bytes (they count in them). */
export const SNAPSHOT_LIMIT = 64;

interface Entry {
  readonly fold: FerretFold;
  readonly bytes: number;
  readonly header: number;
  snapshot?: { readonly key: string; readonly value: FoldSnapshot; readonly bytes: number };
}

/** Estimated JS heap, conservatively four times JSON characters (UTF-16 plus object/index overhead). */
export const FOLD_CACHE_LIMITS = { count: 2_000, bytes: 128 * 1024 * 1024, perFold: 4 * 1024 * 1024 } as const;
/** The limits of a cache of its own (the Insights index keeps a small one, so a recount never pushes a running ferret's fold out of the shared one). */
export interface FoldCacheLimits {
  readonly count: number;
  readonly bytes: number;
  readonly perFold: number;
}
export const INDEX_FOLD_LIMITS: FoldCacheLimits = { count: 8, bytes: 16 * 1024 * 1024, perFold: 4 * 1024 * 1024 };
export const estimatedFoldBytes = (fold: FerretFold): number => 4 * JSON.stringify(fold).length;

/**
 * The fields of a fold that move WITHOUT a page being folded (a validation-only or empty read keeps the newest place in the
 * file and why the figures are a floor), as the JSON characters they take. A fold's weight is its whole JSON, so the weight of a
 * read that folded nothing is the known weight plus the change of these and nothing else: exactly what weighing it would say.
 */
const headerChars = (fold: FerretFold): number =>
  JSON.stringify({
    offset: fold.offset,
    size: fold.size,
    file: fold.file,
    checkpoint: fold.checkpoint,
    launchesWhy: fold.launchesWhy,
    attributedWith: fold.attributedWith,
    spendFromOffset: fold.spendFromOffset,
    ownerCreatedAt: fold.ownerCreatedAt,
    incompleteUsage: fold.incompleteUsage,
  }).length;

/** What a store weighs a written fold at: whole when something was folded or it is new, else the known weight moved by its header. */
export function weighFold(
  prior: { readonly fold: FerretFold; readonly bytes: number; readonly header: number } | undefined,
  fold: FerretFold,
  folded: boolean,
): { readonly bytes: number; readonly header: number } {
  const header = headerChars(fold);
  if (!folded && prior?.fold === fold) return { bytes: prior.bytes + 4 * (header - prior.header), header };
  return { bytes: estimatedFoldBytes(fold), header };
}

/** One disposable LRU for Context and sessionSpend. No disk, roster scan or retention job. */
export class MemoryFoldCache implements FoldStore {
  readonly #entries = new Map<string, Entry>();
  /** The ferrets that hold a snapshot, the least recently used first. */
  readonly #snapshots = new Set<string>();
  readonly #reading = new Set<string>();
  #bytes = 0;

  constructor(private readonly limits: FoldCacheLimits = FOLD_CACHE_LIMITS) {}

  pin(ferret: string): () => void {
    this.#reading.add(ferret);
    return () => this.#reading.delete(ferret);
  }

  async read(ferret: string): Promise<FerretFold | undefined> {
    const entry = this.#entries.get(ferret);
    if (entry === undefined) return undefined;
    this.#entries.delete(ferret);
    this.#entries.set(ferret, entry);
    return entry.fold;
  }

  remove(ferret: string): void {
    const entry = this.#entries.get(ferret);
    if (entry !== undefined) this.#bytes -= entry.bytes + (entry.snapshot?.bytes ?? 0);
    this.#entries.delete(ferret);
    this.#snapshots.delete(ferret);
  }

  /** The snapshot made of this very fold in its present state (`key` names the state), or none. It is handed out again as it is. */
  snapshot(ferret: string, fold: FerretFold, key: string): FoldSnapshot | undefined {
    const snapshot = this.#entries.get(ferret)?.snapshot;
    if (snapshot?.key !== key || this.#entries.get(ferret)?.fold !== fold) return undefined;
    this.#snapshots.delete(ferret);
    this.#snapshots.add(ferret);
    return snapshot.value;
  }

  /** Keeps a snapshot beside its fold (counted in the bytes); the oldest snapshots make room, a fold never does. */
  keepSnapshot(ferret: string, fold: FerretFold, key: string, value: FoldSnapshot): void {
    const entry = this.#entries.get(ferret);
    if (entry?.fold !== fold) return;
    this.#dropSnapshot(ferret);
    const bytes = 4 * JSON.stringify(value).length;
    this.#makeRoom(bytes, SNAPSHOT_LIMIT);
    if (this.#snapshots.size >= SNAPSHOT_LIMIT || this.#bytes + bytes > this.limits.bytes) return;
    entry.snapshot = { key, value, bytes };
    this.#bytes += bytes;
    this.#snapshots.add(ferret);
  }

  #dropSnapshot(ferret: string): void {
    const entry = this.#entries.get(ferret);
    if (entry?.snapshot !== undefined) this.#bytes -= entry.snapshot.bytes;
    if (entry !== undefined) entry.snapshot = undefined;
    this.#snapshots.delete(ferret);
  }

  /** Drops the oldest snapshots until `bytes` more (and one more snapshot, under `count`) fit. */
  #makeRoom(bytes: number, count: number): void {
    for (const other of this.#snapshots) {
      if (this.#snapshots.size < count && this.#bytes + bytes <= this.limits.bytes) break;
      this.#dropSnapshot(other);
    }
  }

  /** `folded`: a page was folded into this fold since it was last written (omitted: assume so). Only then is it weighed whole again. */
  async write(ferret: string, fold: FerretFold, folded = true): Promise<boolean> {
    const prior = this.#entries.get(ferret);
    const { bytes, header } = weighFold(prior, fold, folded);
    // Nothing folded: it is the same fold, and what was made of it still stands (its key says if its place moved).
    const carried = !folded && prior?.fold === fold ? prior.snapshot : undefined;
    this.remove(ferret);
    if (bytes > this.limits.perFold) return false;
    // A snapshot never costs a fold its place: the oldest snapshots go first, so the folds are kept as they were without any.
    this.#makeRoom(bytes, Number.POSITIVE_INFINITY);
    for (const [key] of this.#entries) {
      if (this.#entries.size < this.limits.count && this.#bytes + bytes <= this.limits.bytes) break;
      if (!this.#reading.has(key)) this.remove(key);
    }
    if (this.#entries.size >= this.limits.count || this.#bytes + bytes > this.limits.bytes) return false;
    this.#entries.set(ferret, { fold, bytes, header, ...(carried === undefined ? {} : { snapshot: carried }) });
    this.#bytes += bytes + (carried?.bytes ?? 0);
    if (carried !== undefined) this.#snapshots.add(ferret);
    return true;
  }
}

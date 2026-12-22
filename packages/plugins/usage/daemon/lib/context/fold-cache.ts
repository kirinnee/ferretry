import type { FoldStore } from './fold-reads.ts';
import type { FerretFold } from './fold-state.ts';

/** Estimated JS heap, conservatively four times JSON characters (UTF-16 plus object/index overhead). */
export const FOLD_CACHE_LIMITS = { count: 2_000, bytes: 128 * 1024 * 1024, perFold: 4 * 1024 * 1024 } as const;
export const estimatedFoldBytes = (fold: FerretFold): number => 4 * JSON.stringify(fold).length;

/** One disposable LRU for Context and sessionSpend. No disk, roster scan or retention job. */
export class MemoryFoldCache implements FoldStore {
  readonly #entries = new Map<string, { fold: FerretFold; bytes: number }>();
  readonly #reading = new Set<string>();
  #bytes = 0;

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
    if (entry !== undefined) this.#bytes -= entry.bytes;
    this.#entries.delete(ferret);
  }

  async write(ferret: string, fold: FerretFold): Promise<boolean> {
    const bytes = estimatedFoldBytes(fold);
    this.remove(ferret);
    if (bytes > FOLD_CACHE_LIMITS.perFold) return false;
    for (const [key] of this.#entries) {
      if (this.#entries.size < FOLD_CACHE_LIMITS.count && this.#bytes + bytes <= FOLD_CACHE_LIMITS.bytes) break;
      if (!this.#reading.has(key)) this.remove(key);
    }
    if (this.#entries.size >= FOLD_CACHE_LIMITS.count || this.#bytes + bytes > FOLD_CACHE_LIMITS.bytes) return false;
    this.#entries.set(ferret, { fold, bytes });
    this.#bytes += bytes;
    return true;
  }
}

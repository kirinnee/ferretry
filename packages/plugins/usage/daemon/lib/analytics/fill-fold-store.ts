import { FOLD_CACHE_LIMITS, weighFold } from '../context/fold-cache.ts';
import type { FoldStore } from '../context/fold-reads.ts';
import type { FerretFold } from '../context/fold-state.ts';

/** How many folds the filler keeps, and their total estimated size. Enough to continue a read that stopped at a limit. */
export const FILL_FOLD_LIMITS = { count: 3, bytes: 16 * 1024 * 1024 } as const;

/**
 * THE FOLD CACHE OF THE COMMANDS FILLER, apart from Context's.
 *
 * Walking a thousand old sessions through Context's shared cache (64 MiB, 2,000 folds) would push out the folds of the pages
 * somebody is looking at, so the filler's reader has this store of its own: a few folds, oldest out first, enough to continue a
 * read that stopped at a limit on the next pass. It shares nothing with the other reader, so no fold is ever mutated by two
 * readers. A fold over a fold's size cap is refused, as the shared cache refuses it (the reader then says it is paused).
 */
export class FillFoldStore implements FoldStore {
  readonly #entries = new Map<string, { fold: FerretFold; bytes: number; header: number }>();
  #bytes = 0;

  async read(ferret: string): Promise<FerretFold | undefined> {
    return this.#entries.get(ferret)?.fold;
  }

  remove(ferret: string): void {
    const entry = this.#entries.get(ferret);
    if (entry !== undefined) this.#bytes -= entry.bytes;
    this.#entries.delete(ferret);
  }

  async write(ferret: string, fold: FerretFold, folded = true): Promise<boolean> {
    const { bytes, header } = weighFold(this.#entries.get(ferret), fold, folded);
    this.remove(ferret);
    if (bytes > FOLD_CACHE_LIMITS.perFold) return false;
    while (this.#entries.size >= FILL_FOLD_LIMITS.count || this.#bytes + bytes > FILL_FOLD_LIMITS.bytes) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.remove(oldest);
    }
    this.#entries.set(ferret, { fold, bytes, header });
    this.#bytes += bytes;
    return true;
  }
}

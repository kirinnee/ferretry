import type { FoldStore } from './fold-reads.ts';
import type { FerretFold } from './fold-state.ts';

/** Estimated JS heap, conservatively four times JSON characters (UTF-16 plus object/index overhead). */
export const FOLD_CACHE_LIMITS = { count: 2_000, bytes: 128 * 1024 * 1024, perFold: 4 * 1024 * 1024 } as const;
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
  readonly #entries = new Map<string, { fold: FerretFold; bytes: number; header: number }>();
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

  /** `folded`: a page was folded into this fold since it was last written (omitted: assume so). Only then is it weighed whole again. */
  async write(ferret: string, fold: FerretFold, folded = true): Promise<boolean> {
    const { bytes, header } = weighFold(this.#entries.get(ferret), fold, folded);
    this.remove(ferret);
    if (bytes > FOLD_CACHE_LIMITS.perFold) return false;
    for (const [key] of this.#entries) {
      if (this.#entries.size < FOLD_CACHE_LIMITS.count && this.#bytes + bytes <= FOLD_CACHE_LIMITS.bytes) break;
      if (!this.#reading.has(key)) this.remove(key);
    }
    if (this.#entries.size >= FOLD_CACHE_LIMITS.count || this.#bytes + bytes > FOLD_CACHE_LIMITS.bytes) return false;
    this.#entries.set(ferret, { fold, bytes, header });
    this.#bytes += bytes;
    return true;
  }
}

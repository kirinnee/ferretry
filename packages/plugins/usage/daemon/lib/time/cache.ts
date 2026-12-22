import type { TimeFold } from './fold.ts';

/**
 * The Time fold's OWN small cache: at most 16 ferrets and 32 MB, least recently read out first. It is not Context's cache (that
 * one is shared with the cost reader and is never to hold spans), and it lives in memory only: a restart reads the files again.
 */
export const TIME_CACHE_LIMITS = { ferrets: 16, bytes: 32 * 1024 * 1024 } as const;

/** What one span, background command or open call is held as, in bytes: measured at about half of this for the largest fields. */
const ROW_BYTES = 220;
const BASE_BYTES = 8 * 1024;

/**
 * The estimated heap of a fold. Bounded by construction: spans are cut to 6,000 and the other lists have
 * their own caps, so a fold is never more than about 1.5 MB and sixteen of them are well under the 32 MB.
 */
export const estimatedTimeBytes = (fold: TimeFold): number =>
  BASE_BYTES +
  ROW_BYTES *
    (fold.spans.length +
      fold.closedBeside.length +
      fold.longest.length +
      fold.calls.length +
      Object.keys(fold.openBeside).length +
      Object.keys(fold.running).length +
      fold.recentCalls.length +
      fold.recentRequests.length);

export class TimeFoldCache {
  readonly #entries = new Map<string, { fold: TimeFold; bytes: number }>();
  #bytes = 0;

  get(ferret: string): TimeFold | undefined {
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

  /** Keeps the fold as the newest; false when it alone would not fit (it is then not kept and the next read starts over). */
  set(ferret: string, fold: TimeFold): boolean {
    const bytes = estimatedTimeBytes(fold);
    this.remove(ferret);
    if (bytes > TIME_CACHE_LIMITS.bytes) return false;
    for (const [key] of this.#entries) {
      if (this.#entries.size < TIME_CACHE_LIMITS.ferrets && this.#bytes + bytes <= TIME_CACHE_LIMITS.bytes) break;
      this.remove(key);
    }
    this.#entries.set(ferret, { fold, bytes });
    this.#bytes += bytes;
    return true;
  }

  get size(): number {
    return this.#entries.size;
  }

  get bytes(): number {
    return this.#bytes;
  }
}

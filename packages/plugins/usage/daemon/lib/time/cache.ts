import { runRows } from './calls.ts';
import type { TimeFold } from './fold.ts';

/**
 * The Time fold's OWN cache: at most 64 ferrets and 64 MB, least recently read out first, and a fold nobody asked for in 15
 * minutes is dropped when the next one is stored (so the memory does not stay once a pack is no longer looked at). The ferrets
 * are 64 so that a pack of 40 (Pack's answer) AND a Time page of its own fit together: with fewer, a pack of live ferrets reads
 * every transcript again from byte 0 on each poll. It is not Context's cache (that one is shared with the cost reader and is
 * never to hold spans), and it lives in memory only: a restart reads the files again.
 */
export const TIME_CACHE_LIMITS = { ferrets: 64, bytes: 64 * 1024 * 1024, idleMs: 15 * 60_000 } as const;

/** What one span, background command or open call is held as, in bytes: measured at about half of this for the largest fields. */
const ROW_BYTES = 220;
const BASE_BYTES = 8 * 1024;
/** A cell of the exact sum (breakdown.ts) holds two long names: measured at about 583 bytes on the heap with the longest names (tool 96, target 80 characters), 407 cells at the most. */
const BREAKDOWN_CELL_BYTES = 600;

/**
 * The estimated heap of a fold. Bounded by construction: spans are cut to 6,000 and the other lists have
 * their own caps, so a fold is never more than about 1.6 MB; the cache's own byte limit, not the count, bounds the whole.
 */
export const estimatedTimeBytes = (fold: TimeFold): number =>
  BASE_BYTES +
  BREAKDOWN_CELL_BYTES * fold.breakdown.size +
  ROW_BYTES *
    (fold.spans.length +
      fold.closedBeside.length +
      fold.longest.length +
      fold.calls.length +
      fold.openBeside.size +
      fold.recentCalls.length +
      fold.recentRequests.length +
      runRows(fold.runs));

export class TimeFoldCache {
  readonly #entries = new Map<string, { fold: TimeFold; bytes: number; asked: number }>();
  #bytes = 0;

  constructor(private readonly nowMs: () => number = Date.now) {}

  get(ferret: string): TimeFold | undefined {
    const entry = this.#entries.get(ferret);
    if (entry === undefined) return undefined;
    this.#entries.delete(ferret);
    entry.asked = this.nowMs();
    this.#entries.set(ferret, entry);
    return entry.fold;
  }

  /** The fold held for a ferret, without counting as a read of it. */
  peek(ferret: string): TimeFold | undefined {
    return this.#entries.get(ferret)?.fold;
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
    const now = this.nowMs();
    for (const [key, entry] of this.#entries) if (now - entry.asked > TIME_CACHE_LIMITS.idleMs) this.remove(key);
    for (const [key] of this.#entries) {
      if (this.#entries.size < TIME_CACHE_LIMITS.ferrets && this.#bytes + bytes <= TIME_CACHE_LIMITS.bytes) break;
      this.remove(key);
    }
    this.#entries.set(ferret, { fold, bytes, asked: now });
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

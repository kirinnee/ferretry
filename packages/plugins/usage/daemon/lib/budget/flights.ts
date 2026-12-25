/**
 * The waits of the minute check, one kind each (docs/budgets.md).
 *
 * A READ (the configuration, a list of what runs, a ferret's cells, the told record): a second one beside a dead one does no harm, so a read
 * that has been out for {@link DEAD_AFTER_MS} is let go: its key is free, its late answer is never used, and the read is asked anew. At most
 * {@link MOST_DEAD} dead ones per key; after that one try every {@link RETRY_DEAD_MS}. The count goes back to zero with the first answer.
 * Every hang is said once in the log (which wait, since when) and so is its end, so a check that went blind is not silent.
 *
 * What ACTS (a stop, a raise, a publish, a write of the record) never goes through here: it stays one at a time, because a second stop or
 * raise beside one that still runs would be done twice.
 */

/** What a wait answers when its limit passed. */
export const LATE = Symbol('late');
/** What a wait answers when an earlier one under the same key still runs: no second one is started. */
export const BUSY = Symbol('busy');

/** A read out for this long is dead: it is let go and asked anew. */
export const DEAD_AFTER_MS = 3 * 60_000;
/** At most this many dead reads per key; then one try every {@link RETRY_DEAD_MS}. */
export const MOST_DEAD = 3;
export const RETRY_DEAD_MS = 10 * 60_000;

export interface FlightClock {
  nowMs(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
}

interface Track {
  /** The reads out now, by number: when each began, and whether it was let go (its answer is then dropped). */
  readonly out: Map<number, { readonly since: number; dead: boolean }>;
  /** How many were let go since the key last answered. */
  strikes: number;
  lastStartMs: number;
  next: number;
}

export class ReadFlights {
  readonly #tracks = new Map<string, Track>();

  constructor(
    private readonly clock: FlightClock,
    private readonly log?: (line: string) => void,
  ) {}

  /**
   * One read within `limitMs`: its answer, `LATE` once the limit passed (it goes on and its answer is dropped), or `BUSY` when an earlier one
   * under the key is still out and not yet dead. A rejection throws to the caller.
   */
  async read<T>(key: string, make: () => Promise<T>, limitMs: number): Promise<T | typeof LATE | typeof BUSY> {
    const now = this.clock.nowMs();
    const track = this.#tracks.get(key) ?? { out: new Map(), strikes: 0, lastStartMs: 0, next: 0 };
    this.#tracks.set(key, track);
    for (const entry of track.out.values()) {
      if (entry.dead || now - entry.since < DEAD_AFTER_MS) continue;
      entry.dead = true;
      track.strikes += 1;
      this.log?.(
        `usage budget: the wait "${key}" has had no answer for ${String(Math.round((now - entry.since) / 60_000))} min; it is let go and asked anew`,
      );
    }
    const alive = [...track.out.values()].some(entry => !entry.dead);
    if (alive || (track.strikes >= MOST_DEAD && now - track.lastStartMs < RETRY_DEAD_MS)) return BUSY;
    const id = track.next;
    track.next += 1;
    track.out.set(id, { since: now, dead: false });
    track.lastStartMs = now;
    const work = make();
    work
      .finally(() => {
        track.out.delete(id);
      })
      .catch(() => undefined);
    const cancel = new AbortController();
    try {
      const late = this.clock.sleep(limitMs, cancel.signal).then((): typeof LATE => LATE);
      const answer = await Promise.race([work, late]);
      // An answer inside the limit: the key is whole again, and the end of a hang is said once.
      if (answer !== LATE && track.strikes > 0) {
        this.log?.(`usage budget: the wait "${key}" answers again`);
        track.strikes = 0;
      }
      return answer;
    } finally {
      cancel.abort();
    }
  }
}

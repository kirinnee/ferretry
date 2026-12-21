/**
 * When this daemon FIRST saw an undated public item (`<FY_HOME>/state/registry-first-seen.json`).
 *
 * A marketplace site or a public signed export says nothing a daemon can trust about when an item was published, so
 * the only honest clock is this machine's own: the first time it laid eyes on that exact source, item, version and
 * digest. The three-day wait counts from there, so the same unchanged item previewed again after three days opens
 * normally, while a new version or a different digest is a different key and starts its own wait. The displayed age
 * stays "Age unknown": this is when WE saw it, never when it was published.
 *
 * The file is small and bounded: keys are SHA-256 hex, entries older than {@link FIRST_SEEN_KEEP_MS} are dropped, and
 * past {@link FIRST_SEEN_MOST} entries the oldest go first. Losing an entry only restarts a wait, which is the safe way
 * to be wrong.
 */
import { z } from 'zod';

export const FIRST_SEEN_SCHEMA_VERSION = 1 as const;
/** At most this many observations are kept; the oldest are dropped first. */
export const FIRST_SEEN_MOST = 2_000;
/** An observation older than this is dropped: 90 days is far past the 3-day wait. */
export const FIRST_SEEN_KEEP_MS = 90 * 86_400_000;

export const FirstSeenStateSchema = z.strictObject({
  schemaVersion: z.literal(FIRST_SEEN_SCHEMA_VERSION),
  /** SHA-256 hex of the observation key → the instant (epoch ms) this daemon first saw it. */
  seen: z.record(z.string().regex(/^[0-9a-f]{64}$/u), z.number().int().min(0)),
});
export type FirstSeenState = z.infer<typeof FirstSeenStateSchema>;

export const EMPTY_FIRST_SEEN: FirstSeenState = { schemaVersion: FIRST_SEEN_SCHEMA_VERSION, seen: {} };

export interface FirstSeenStore {
  /** The observations; an empty set when there is no file yet. */
  read(): Promise<FirstSeenState>;
  write(state: FirstSeenState): Promise<void>;
}

/** The state after dropping what is too old and, past the cap, the oldest observations. */
export function pruned(state: FirstSeenState, now: number): FirstSeenState {
  const fresh = Object.entries(state.seen).filter(([, at]) => now - at <= FIRST_SEEN_KEEP_MS);
  const kept =
    fresh.length > FIRST_SEEN_MOST ? fresh.toSorted(([, a], [, b]) => b - a).slice(0, FIRST_SEEN_MOST) : fresh;
  return { schemaVersion: FIRST_SEEN_SCHEMA_VERSION, seen: Object.fromEntries(kept) };
}

export class FirstSeenLedger {
  /** Observations take turns: each reads the file, adds one, and writes it back. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(private readonly store: FirstSeenStore) {}

  /**
   * The instant this key was first seen, recording `now` when it is new. A file that cannot be read or written never
   * blocks a review: the item is then treated as first seen now, so it waits the full time.
   */
  observe(key: string, now: number): Promise<number> {
    const run = this.#turn.then(async () => {
      try {
        const state = await this.store.read();
        const known = state.seen[key];
        if (known !== undefined && known <= now) return known;
        await this.store.write(pruned({ ...state, seen: { ...state.seen, [key]: now } }, now));
        return now;
      } catch {
        return now;
      }
    });
    this.#turn = run.catch(() => undefined);
    return run;
  }
}

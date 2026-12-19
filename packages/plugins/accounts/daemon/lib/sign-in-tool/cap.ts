/**
 * A PER-KEY CALL CAP over a sliding window (W1-13: 10 `sign_in` calls an hour per ferret). Memory only, and bounded: a key
 * holds at most `max` instants, so a restart gives a ferret a fresh hour and no key can grow without end.
 *
 * Every call that is MADE counts, a refused one included: a ferret that is stopped by the cap cannot keep the cap's
 * own answer coming for free.
 */
export class CallCap {
  readonly #calls = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly nowMs: () => number,
  ) {}

  /** Counts a call for `key` and says whether it is within the cap. */
  take(key: string): boolean {
    const now = this.nowMs();
    const recent = (this.#calls.get(key) ?? []).filter(at => now - at < this.windowMs);
    const within = recent.length < this.max;
    this.#calls.set(key, within ? [...recent, now] : recent);
    return within;
  }

  /** Forgets `key` (the ferret ended). */
  drop(key: string): void {
    this.#calls.delete(key);
  }
}

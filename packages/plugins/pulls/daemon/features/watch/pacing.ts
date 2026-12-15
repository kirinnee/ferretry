const HOUR_MS = 3_600_000;
/** What GitHub gives an OAuth user token per hour (the same assumption the rate budget makes). */
const HOURLY_ALLOWANCE = 5_000;
/**
 * The most of an account's hour the BACKGROUND watch may spend before its timer slows down. The rest is kept for what a
 * person is doing (an open PR page, its diff, its checks), which is never paced by this.
 */
const BACKGROUND_TARGET = Math.floor(HOURLY_ALLOWANCE * 0.4);
/** Past this the background stops altogether, pokes included, until the hour has drained below it. */
export const BACKGROUND_CEILING = Math.floor(HOURLY_ALLOWANCE * 0.6);

/**
 * What the background watch has spent per account in the last hour, counting only REAL charged requests (a `304` is free
 * and never counted). It paces; it never refuses a person's read.
 *
 * - Under {@link BACKGROUND_TARGET} the timer runs at its own cadence.
 * - Over it, every interval of that account is stretched by `(spent / target)²`, so the spend settles back at the target
 *   instead of running into the budget's own pause (which would also stop the reads behind an open PR page).
 * - Over {@link BACKGROUND_CEILING} nothing background is asked of that account, a poke included.
 */
export class Pacer {
  readonly #spent = new Map<string, number[]>();

  constructor(private readonly nowMs: () => number) {}

  /** One charged request made for `account`. */
  charge(account: string): void {
    const at = this.nowMs();
    const list = this.#spent.get(account) ?? [];
    list.push(at);
    this.#spent.set(account, list);
  }

  /** Charged requests in the last hour. */
  spent(account: string): number {
    const from = this.nowMs() - HOUR_MS;
    const list = (this.#spent.get(account) ?? []).filter(at => at > from);
    if (list.length === 0) this.#spent.delete(account);
    else this.#spent.set(account, list);
    return list.length;
  }

  /** How many times longer than its cadence an account's timed looks should wait: 1 under the target. */
  stretch(account: string): number {
    return Math.max(1, (this.spent(account) / BACKGROUND_TARGET) ** 2);
  }

  /** Whether an edge (a poke) may still be answered for this account. */
  allowsEdge(account: string): boolean {
    return this.spent(account) < BACKGROUND_CEILING;
  }

  /** An account is gone: what it spent is forgotten. */
  forget(account: string): void {
    this.#spent.delete(account);
  }
}

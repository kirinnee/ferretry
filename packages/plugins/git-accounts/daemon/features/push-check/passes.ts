/**
 * ONE PUSH THE OWNER LET THROUGH (docs/bypass.md). A push runs in the ferret's own folder, so a yes can not send it from here: it leaves a pass
 * for exactly that push, and the ferret runs it again. A pass is for one ferret and one command, goes with its first use, and ends by itself.
 * Only in memory: after a restart nothing is left open.
 */

/** How long a pass waits for the ferret to push again. */
export const PUSH_PASS_MS = 10 * 60_000;
/** Git asks a second time about a ref while the same push is held: that belongs to the pass that was just used. */
const SAME_PUSH_MS = 2 * 60_000;
/** The most that wait at once; the oldest goes first. */
const MOST = 100;

export class PushPasses {
  readonly #passes = new Map<string, { readonly until: number; usedAt?: number }>();

  constructor(private readonly nowMs: () => number) {}

  #key = (ferret: string, argv: readonly string[]): string => JSON.stringify([ferret, argv]);

  give(ferret: string, argv: readonly string[]): void {
    const key = this.#key(ferret, argv);
    this.#passes.delete(key);
    const [oldest] = this.#passes.keys();
    if (this.#passes.size >= MOST && oldest !== undefined) this.#passes.delete(oldest);
    this.#passes.set(key, { until: this.nowMs() + PUSH_PASS_MS });
  }

  /** The push begins: whether a pass let it, which is used up by this. */
  take(ferret: string, argv: readonly string[]): boolean {
    const pass = this.#passes.get(this.#key(ferret, argv));
    if (pass === undefined || pass.usedAt !== undefined || this.nowMs() > pass.until) return false;
    pass.usedAt = this.nowMs();
    return true;
  }

  /** The same push asks about one of its refs. */
  under(ferret: string, argv: readonly string[]): boolean {
    const used = this.#passes.get(this.#key(ferret, argv))?.usedAt;
    return used !== undefined && this.nowMs() - used <= SAME_PUSH_MS;
  }
}

/**
 * ONE PUSH THE OWNER LET THROUGH (docs/bypass.md). A push runs in the ferret's own folder, so a yes can not send it from here: it leaves a pass
 * for exactly that push, and the ferret runs it again. A pass is for one ferret and one command, goes with its first use, and ends by itself.
 * Only in memory: after a restart nothing is left open.
 *
 * The command of a push names the repository alone. So a yes to a change of a protected branch also holds which branch, from which commit to
 * which: another commit, an overwrite or a delete is asked anew.
 */

/** One change of one branch: what a yes to it is held to. */
export interface PushedRef {
  readonly ref: string;
  readonly from: string;
  readonly to: string;
}

/** How long a pass waits for the ferret to push again. */
export const PUSH_PASS_MS = 10 * 60_000;
/** Git asks a second time about a ref while the same push is held: that belongs to the pass that was just used. */
const SAME_PUSH_MS = 2 * 60_000;
/** The most that wait at once; the oldest goes first. */
const MOST = 100;

export class PushPasses {
  readonly #passes = new Map<string, { readonly until: number; readonly change?: PushedRef; usedAt?: number }>();

  constructor(private readonly nowMs: () => number) {}

  #key = (ferret: string, argv: readonly string[]): string => JSON.stringify([ferret, argv]);

  give(ferret: string, argv: readonly string[], change?: PushedRef): void {
    const key = this.#key(ferret, argv);
    this.#passes.delete(key);
    const [oldest] = this.#passes.keys();
    if (this.#passes.size >= MOST && oldest !== undefined) this.#passes.delete(oldest);
    this.#passes.set(key, { until: this.nowMs() + PUSH_PASS_MS, ...(change === undefined ? {} : { change }) });
  }

  /** The push begins: whether a pass let it, which is used up by this. */
  take(ferret: string, argv: readonly string[]): boolean {
    const pass = this.#passes.get(this.#key(ferret, argv));
    if (pass === undefined || pass.usedAt !== undefined || this.nowMs() > pass.until) return false;
    pass.usedAt = this.nowMs();
    return true;
  }

  /**
   * The same push asks about one of its refs. `repository`: the yes was to push there at all. `change`: it was to this very change of this
   * branch.
   */
  under(ferret: string, argv: readonly string[], asked: PushedRef): 'repository' | 'change' | undefined {
    const pass = this.#passes.get(this.#key(ferret, argv));
    if (pass?.usedAt === undefined || this.nowMs() - pass.usedAt > SAME_PUSH_MS) return undefined;
    const { change } = pass;
    return change !== undefined && change.ref === asked.ref && change.from === asked.from && change.to === asked.to
      ? 'change'
      : 'repository';
  }
}

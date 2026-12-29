/**
 * A marked account is looked at again now and then. The mark ("GitHub no longer accepts the sign-in") is wrong when GitHub refused only for a
 * short time, and with no project linked to the account nobody else asks GitHub, so a wrong mark would stay for days (a daemon that
 * runs for days has no start to look at it). While an account stays marked, GitHub is asked once more 1 minute after the mark, then 5 minutes
 * after that look, then 30, then every hour (each wait counts from the look before it). A good answer takes the mark away and ends this (the sign-in notice layer calls `marked(id, false)`).
 */
import type { GitAccountId } from '../../contract/index.ts';

/** Minutes after the mark, in order; the last one repeats while the account stays marked. */
const AFTER_MINUTES: readonly number[] = [1, 5, 30, 60];
const MINUTE_MS = 60_000;

export interface MarkedAgainDeps {
  /** Runs `fn` after `ms`; returns how to cancel (the kernel clock's `after`). */
  readonly after: (ms: number, fn: () => void) => () => void;
  /** Asks GitHub once more about an account that is still marked. */
  readonly look: (id: GitAccountId) => void;
  readonly stillMarked: (id: GitAccountId) => boolean;
}

export class MarkedAgain {
  readonly #cancels = new Map<GitAccountId, () => void>();

  constructor(private readonly deps: MarkedAgainDeps) {}

  /** The account is marked (`true`: the looks begin, once) or accepted again (`false`: they end). */
  marked(id: GitAccountId, marked: boolean): void {
    if (!marked) {
      this.#cancels.get(id)?.();
      this.#cancels.delete(id);
      return;
    }
    if (this.#cancels.has(id)) return;
    this.#schedule(id, 0);
  }

  #schedule(id: GitAccountId, step: number): void {
    const minutes = AFTER_MINUTES[Math.min(step, AFTER_MINUTES.length - 1)] ?? 60;
    this.#cancels.set(
      id,
      this.deps.after(minutes * MINUTE_MS, () => {
        this.#cancels.delete(id);
        if (!this.deps.stillMarked(id)) return;
        this.deps.look(id);
        this.#schedule(id, step + 1);
      }),
    );
  }
}

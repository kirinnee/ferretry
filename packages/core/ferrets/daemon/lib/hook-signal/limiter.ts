/**
 * How often one ferret's harness hooks may report: a fixed window per ferret, so a loop in a hook script (or a ferret
 * that turned its own hook into one) can bring sweeps forward only so often. A real ferret reports a few times a minute
 * at the most (a turn ends, a prompt waits, a compaction starts and ends), far under {@link HOOK_SIGNAL_LIMIT}.
 */
export const HOOK_SIGNAL_LIMIT = { reports: 30, windowMs: 60_000 } as const;

/**
 * How often one ferret's conversation reports may come (Claude's `SessionStart` and `UserPromptSubmit`: one per prompt a
 * person or a ferret sends it). A window of their OWN, so a ferret that is spoken to often can never push a `turn-done` or a
 * permission prompt out of {@link HOOK_SIGNAL_LIMIT}'s: the Warden would then wait for its timer.
 */
export const HOOK_CONVERSATION_LIMIT = { reports: 60, windowMs: 60_000 } as const;

/**
 * How often one ferret's hooks may ASK (one per message that goes in, one per commit, push or pull request). Over it the answer is
 * "nothing to say": a script that commits a hundred times is never stopped by the counting.
 */
export const HOOK_ASK_LIMIT = { reports: 120, windowMs: 60_000 } as const;

/** Past this many ferrets held, a report first drops the windows that have ended (a ferret that stopped leaves one behind). */
const PRUNE_ABOVE = 64;

interface Window {
  readonly startedAtMs: number;
  readonly count: number;
}

export class HookSignalLimiter {
  readonly #windows = new Map<string, Window>();

  constructor(private readonly limit: { readonly reports: number; readonly windowMs: number } = HOOK_SIGNAL_LIMIT) {}

  /** Whether this ferret's report is inside its limit now; counts it when it is, and never counts a refused one. */
  admit(ferret: string, nowMs: number): boolean {
    if (this.#windows.size > PRUNE_ABOVE) this.#prune(nowMs);
    const held = this.#windows.get(ferret);
    const current = held === undefined || nowMs - held.startedAtMs >= this.limit.windowMs ? undefined : held;
    if (current === undefined) {
      this.#windows.set(ferret, { startedAtMs: nowMs, count: 1 });
      return true;
    }
    if (current.count >= this.limit.reports) return false;
    this.#windows.set(ferret, { startedAtMs: current.startedAtMs, count: current.count + 1 });
    return true;
  }

  #prune(nowMs: number): void {
    for (const [ferret, window] of this.#windows)
      if (nowMs - window.startedAtMs >= this.limit.windowMs) this.#windows.delete(ferret);
  }
}

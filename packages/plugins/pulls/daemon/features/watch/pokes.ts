import { MIN_LOOK_GAP_MS, POKE_FOLLOW_UPS_MS } from '../../../contract/index.ts';

/**
 * What the edge has asked for, per repository: the instants a look is wanted. Pure bookkeeping, no clock of its own and no
 * GitHub: the watch asks it "is a look wanted now?" and tells it "a look happened".
 *
 * - A poke wants a look NOW and again after each of {@link POKE_FOLLOW_UPS_MS} (GitHub's answer can lag the action);
 *   a second poke does not stack: it joins the look already waiting and moves the follow-ups to count from itself.
 * - However many looks are wanted, one repository is looked at once per {@link MIN_LOOK_GAP_MS}: a look that is wanted
 *   sooner waits for the gap, it is never dropped.
 * - A look (poked or timed) satisfies every wish up to that instant, so the burst falls back to the cadence by itself.
 */
/** Branches kept per repository for one burst. */
const MAX_BRANCHES = 8;

export class PokeBook {
  readonly #wanted = new Map<string, number[]>();
  /** The branches the pokes named, kept while the burst lasts so every look of it resolves their PRs. */
  readonly #branches = new Map<string, Set<string>>();

  /** Wants a look at `key` now plus the follow-ups. `coalesced` when a look was already wanted and had not happened. */
  poke(key: string, nowMs: number, branch?: string): 'scheduled' | 'coalesced' {
    if (branch !== undefined) {
      const named = this.#branches.get(key) ?? new Set<string>();
      if (named.size < MAX_BRANCHES) named.add(branch);
      this.#branches.set(key, named);
    }
    const kept = (this.#wanted.get(key) ?? []).filter(at => at <= nowMs);
    const coalesced = kept.length > 0;
    this.#wanted.set(key, [nowMs, ...POKE_FOLLOW_UPS_MS.map(delay => nowMs + delay)]);
    return coalesced ? 'coalesced' : 'scheduled';
  }

  /** Whether a poked look at `key` is wanted at `nowMs` and the repository's last look was long enough ago. */
  due(key: string, nowMs: number, lastLookMs: number | undefined): boolean {
    const wanted = this.#wanted.get(key);
    if (wanted === undefined || !wanted.some(at => at <= nowMs)) return false;
    return lastLookMs === undefined || nowMs - lastLookMs >= MIN_LOOK_GAP_MS;
  }

  /** A look at `key` was made at `nowMs`: every wish up to then is met. */
  looked(key: string, nowMs: number): void {
    const rest = (this.#wanted.get(key) ?? []).filter(at => at > nowMs);
    if (rest.length === 0) {
      this.#wanted.delete(key);
      this.#branches.delete(key);
    } else this.#wanted.set(key, rest);
  }

  /** The branches poked for `key` whose burst has not ended. */
  branchesOf(key: string): readonly string[] {
    return [...(this.#branches.get(key) ?? [])];
  }

  /** Whether any look is still wanted for `key`, now or later (the burst has not ended). */
  pending(key: string): boolean {
    return this.#wanted.has(key);
  }

  /** Forgets every wish whose key starts with `prefix` (a project or an account went). */
  forget(prefix: string): void {
    for (const key of [...this.#wanted.keys()])
      if (key.startsWith(prefix)) {
        this.#wanted.delete(key);
        this.#branches.delete(key);
      }
  }
}

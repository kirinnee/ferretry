import type { WorkRuleEvent } from '../hooks/ferret-work-rule.hook.ts';
import type { HandOver } from '../hands-over.ts';
import type { FerretId } from '../ids.ts';

/** The word of whoever keeps a ferret's work, for a harness whose own loop asks it inside the daemon (docs/board.md "Every wish gets its task"). */
export interface WorkRuleApi {
  /** Additive: what is said to this ferret at that moment; `undefined` says nothing. Bounded, and it never throws: no answer stops nothing. */
  workRule?(ferret: FerretId, event: WorkRuleEvent): Promise<string | undefined>;
  /**
   * Additive: why this ferret may not run a command that hands work over ({@link handsOver} read it), or `undefined`. A commit that only
   * goes on with a merge, a rebase, a cherry-pick or a revert is no new work, and neither is one where no repository can be found.
   * Bounded, and it never throws.
   */
  mayHandOver?(ferret: FerretId, acts: readonly HandOver[]): Promise<string | undefined>;
}

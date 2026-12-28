import type { WorkRuleEvent } from '../hooks/ferret-work-rule.hook.ts';
import type { FerretId } from '../ids.ts';

/** The word of whoever keeps a ferret's work, for a harness whose own loop asks it inside the daemon (docs/board.md "Every wish gets its task"). */
export interface WorkRuleApi {
  /** Additive: what is said to this ferret at that moment; `undefined` says nothing. Bounded, and it never throws: no answer stops nothing. */
  workRule?(ferret: FerretId, event: WorkRuleEvent): Promise<string | undefined>;
}

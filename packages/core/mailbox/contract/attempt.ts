import type { Instant } from '@ferretry/std';

/**
 * The attempt ledger's rows (CORE-35). TYPES ONLY here: nothing writes them until that PR lands.
 *
 * A send is attempted through a channel; each attempt is one row that persists `offered` or `claimed`.
 * `claimed` is committed BEFORE the claim grant is answered, so a crash can never lose the fact that a claim was
 * handed out. On restart an `offered` row is re-offered under a new `generation`; a `claimed` row is NEVER re-pushed:
 * it becomes ledger fate `unconfirmed` and is proven or not by the transcript.
 */
export type AttemptState = 'offered' | 'claimed';

export interface Attempt {
  /** The send this attempt belongs to (the id its sender was given). */
  readonly sendId: string;
  /** 1 for the first attempt, then up by one per re-offer. */
  readonly attempt: number;
  /** Bumped on each restart that re-offers; a grant from an older generation is refused. */
  readonly generation: number;
  readonly state: AttemptState;
  readonly at: Instant;
}

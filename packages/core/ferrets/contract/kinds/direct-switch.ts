import type { FerretId } from '@ferretry/kernel/contract';

/**
 * A harness's own part of changing the model and the effort of a RUNNING ferret that is not driven through a pane (an agent on
 * the ACP runner). Additive: `Harness.directSwitch`. A harness that has it is served by Ferrets' one direct control, which owns
 * what is the same for every harness (who may touch whom, the list check against what the ferret's OWN runtime serves, the
 * request ledger, the wait while the ferret is busy, what is recorded so the choice stays); the harness owns only how its agent is
 * told. A harness without it is not asked: the ferret is restarted with the new model, as a move onto its own runtime.
 */

/** What a harness is asked to apply: a model, an effort, or both (never neither). */
export interface DirectSwitchRequest {
  readonly model?: string;
  readonly effort?: string;
}

/** The values the agent ITSELF returned as current after the change; a value it did not report is absent, never filled in. */
export interface DirectSwitchConfirmed {
  readonly model?: string;
  readonly effort?: string;
}

/**
 * `set`: the agent took the change. `restart`: it cannot be done live (the agent refused or does not know the method, or this
 * harness has no name for the option), so Ferretry restarts the ferret on the same conversation. `busy`: a turn is running.
 */
export type DirectSwitchOutcome =
  | { readonly kind: 'set'; readonly confirmed: DirectSwitchConfirmed }
  | { readonly kind: 'restart' }
  | { readonly kind: 'busy' };

export interface HarnessDirectSwitch {
  /**
   * Whether a change would be taken NOW, asked before the request id is spent and sending nothing: `busy` while a turn runs or a
   * message is held (the caller waits and asks again with the same id), `gone` when the agent is not running.
   */
  idle(ferret: FerretId): Promise<'idle' | 'busy' | 'gone'>;
  /**
   * What the agent ITSELF last said it runs (the model, and the effort where it names one), or nothing it has said. The control
   * compares a request with this first, so a change to B and straight back to A is judged against what the agent got, never
   * against a record or an observation that may lag it.
   */
  reported?(ferret: FerretId): DirectSwitchConfirmed | undefined;
  /** Applies the change to the ferret's live agent, between turns, and answers what the agent confirms. Never throws for a refusal. */
  apply(ferret: FerretId, request: DirectSwitchRequest): Promise<DirectSwitchOutcome>;
}

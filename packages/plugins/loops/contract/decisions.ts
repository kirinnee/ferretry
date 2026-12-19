/**
 * STAND-IN for the Warden's decision port, which Loops `uses` and cannot import (a new workspace dependency would change
 * the Bun install inputs and so the pinned Nix `outputHash`; the same reason Warden restates the ports it uses). The kernel
 * matches ports by NAME (`decisions`), so this states only what a watch asks, structurally, and the Warden's own interface is
 * assignable to it. The words of the answer are checked here again at the boundary (`VerdictSchema`), never trusted.
 *
 * `null` is "no answer" (no key, over the hour's allowance, a failed call, a verdict below the Warden's handoff). A watch
 * reads it as doubt, which wakes the lead.
 */
import { definePort } from '@ferretry/kernel/contract';

export interface WatchDecisionRequest {
  readonly case: 'watch';
  /** The reading to judge: untrusted probe text (the Warden masks and bounds it before it leaves the machine). */
  readonly text: string;
  readonly context: {
    readonly question: string;
    readonly facts: Readonly<Record<string, string | number | boolean>>;
  };
}

export interface WatchDecisionApi {
  /** The decision API (the one the Warden configures). */
  decide(request: WatchDecisionRequest): Promise<unknown>;
  /** The cheap model behind the same wire. */
  decideCheap(request: WatchDecisionRequest): Promise<unknown>;
}
export const DecisionPort = definePort<WatchDecisionApi>('decisions');

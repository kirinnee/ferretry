import type { FerretId } from '../../../contract/index.ts';
import type { QueueWaitingFor } from '../../../contract/state/start-queue.state.ts';
import type { LinkedStartAuthority } from './linked-authority.ts';
import type { LoopRunMembership, LoopStartAnswer } from '../../../contract/hooks/loop-start.hook.ts';

/**
 * What the port that admitted a start tells the service about it (internal, not a contract; the route passes none):
 * `notInWardenTree`: outside the Warden's tree, so the spawn stamp can refuse if lineage resolves true after all (the port's
 * parent check and the stamp read it separately). `conversationInPool`: a fork's, already cut into the harness's own history.
 * `ferret`: the id a reservation already minted for this start (`StartGate`); the service uses it instead of minting one.
 */
export interface StartAdmission {
  /** Minted only by the loops consumer's port, or the core fork of a stamped source. */
  readonly loopRun?: LoopRunMembership;
  readonly loopIntent?: string;
  readonly notInWardenTree?: true;
  readonly conversationInPool?: true;
  /** Trusted harness fork output; the public start request has no such field. */
  readonly spendFromOffset?: number;
  readonly ferret?: FerretId;
  /** Set by the service itself, never by a caller: this start waits in the line for the machine (`StartLine`) instead of launching. */
  readonly queue?: QueueWaitingFor;
  /** Set by the service itself: a waiting start whose turn came; only a decision from this process can be reused. */
  readonly released?: { readonly notice?: string; readonly money?: LoopStartAnswer };
  /** The authority to run the ferret on a linked machine, minted from an admitted person's call (`mintLinkedAuthority`); the plugin port never sets it. */
  readonly linked?: LinkedStartAuthority;
}

/**
 * What link-state asks of its neighbours (FT-10). Each is one job, so each neighbour (the attempt ledger, the approvals
 * lane, the Tail mirror) implements only what it owns and a test fakes only that.
 */
import type { DeliverRequest, FerretId, HostReturn, TailHostId } from '../../../contract/index.ts';

/** The attempt ledger's side (FT-13): what a drop and a return do to attempts. */
export interface AttemptSettling {
  /** The link dropped: every attempt open on the host (`handed`, not yet settled) becomes `unknown`. Never a guess about delivery. */
  dropped(host: TailHostId): Promise<void>;
  /** The link returned: open attempts settle by the harness's own evidence (S-6), using what the host says it holds. */
  returned(host: TailHostId, back: HostReturn): Promise<void>;
  /** Whether a held attempt is still to be sent. The settling above may have shown it moot (the earlier try had in fact arrived). */
  wanted(request: DeliverRequest): Promise<boolean>;
  /**
   * A held attempt was taken out to be handed over and the hand-over failed. Bytes may have left, so the ledger settles it
   * `unknown` (never `refused`) and decides by evidence; link-state never puts it back, because that could send it twice.
   */
  failed(request: DeliverRequest, reason: string): Promise<void>;
  /** A held attempt will never be sent (its host was revoked): provably nothing left, so the ledger settles it `refused`. */
  refused(request: DeliverRequest, reason: string): Promise<void>;
}

/** The approvals lane's side: approvals pending in the host's log are asked again once the link returns. */
export interface ApprovalRaising {
  raiseAgain(host: TailHostId): Promise<void>;
}

/** The Tail mirror's side: a return that names a different boot makes every register of the host stale. */
export interface MirrorResuming {
  resume(host: TailHostId, back: HostReturn, bootChanged: boolean): Promise<void>;
}

/** Hands one attempt to a host over its link (the host's `SendPort.deliver`). Rejects when it cannot. */
export type HandToHost = (host: TailHostId, ferretId: FerretId, request: DeliverRequest) => Promise<void>;

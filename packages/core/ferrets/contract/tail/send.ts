import type { Instant } from '@ferretry/std';

/**
 * The Send port (FT-0): how the Mailbox hands one try of one send to a ferret's tail, and how the tail answers. TYPES
 * ONLY here; the attempt ledger (FT-13) and the tail (FT-7a) implement it. The rules (S-1…S-8) are the ledger's.
 */

/**
 * A way to put bytes into a harness (design §5.3). `typed` keys into the pane; the others are the harness's own door.
 * The runtime's `channel` setting (`default | typed | protocol`) only picks which of these are tried, and in what order.
 */
export type ChannelKind = 'typed' | 'mcp-channel' | 'codex-queue' | 'app-server' | 'acp' | 'stream-json';

/** Where an attempt stands. The settled results are `acked`, `refused` and `unknown`; `proven` needs a {@link SendProof}. */
export type AttemptPhase = 'prepared' | 'handed' | 'acked' | 'refused' | 'unknown' | 'proven' | 'unconfirmed';

/**
 * One try of one send on one channel, as the Mailbox writes it. `prepared` is on disk before any byte leaves.
 * `key` is the id the harness carries for us (a Codex client message id, an ACP request id, a Claude user-message uuid).
 * Codex uses the turn id only for the turn's first message without a client id.
 */
export interface AttemptRecord {
  /** The attempt's number inside its send, from 1. */
  readonly n: number;
  readonly channel: ChannelKind;
  readonly key?: string;
  readonly phase: AttemptPhase;
  readonly at: Instant;
}

/**
 * What one channel says about one attempt: exactly one of three (S-3).
 * `refused`: provably nothing left. `acked`: the channel's own acknowledgement. `unknown`: anything else.
 */
export type AttemptResult =
  | { readonly result: 'acked'; readonly key?: string }
  | { readonly result: 'refused'; readonly reason: string }
  | { readonly result: 'unknown'; readonly reason: string; readonly key?: string };

/**
 * A send seen by the harness: the only thing that makes an attempt `proven`. `key` is the id the harness carried
 * (Codex client message id, ACP request id, Claude user-message uuid; a Claude channel send is the wrapper's `send_id`) and
 * `recordId` is the record that shows it.
 * A Codex message without a client id uses the turn id, once per turn. One record gives at most one proof.
 */
export interface SendProof {
  readonly key: string;
  readonly recordId: string;
  readonly via: 'transcript' | 'protocol-echo';
}

/**
 * One attempt handed to a ferret's tail. `sendId` is the logical id the sender chose and crosses a host link unchanged.
 * The forwarder namespaces bus exchange ids, not this payload field. The receiving ledger scopes it to its ferret.
 */
export interface DeliverRequest {
  readonly sendId: string;
  readonly attempt: AttemptRecord;
  /** The words to send. Masking is the translator's job on the way IN to the conversation, never on the way out. */
  readonly text: string;
}

/** What a tail answers once the channel has settled the attempt. */
export interface AttemptSettled {
  readonly sendId: string;
  readonly n: number;
  readonly result: AttemptResult;
}

/** Stops delivering `attempt-settled` and `proof` to a listener. */
export type Unsubscribe = () => void;

export interface SendPort {
  /** Hands the tail one attempt. Resolves when the tail HAS it (durably queued), not when the channel has settled it. */
  deliver(request: DeliverRequest): Promise<void>;
  /** The tail's answer for each delivered attempt, exactly once per attempt. */
  onSettled(listener: (settled: AttemptSettled) => void): Unsubscribe;
  /** A proof the harness's own record gave for a send; the ledger matches its `key` to the attempt that carried it. */
  onProof(listener: (proof: SendProof) => void): Unsubscribe;
}

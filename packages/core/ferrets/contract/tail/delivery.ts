import type { AttemptResult, ChannelKind } from './send.ts';

/**
 * The DAEMON's half of a tail send (FT-A2c): the Tail host announces one attempt (`tails.deliver`, send-wire.ts) and the daemon
 * puts it on the channel it names, because the channel's outbox and the pane are the daemon's. TYPES ONLY here; Ferrets' daemon
 * listens for the announce and calls this port, and the Mailbox (which owns the send path) provides it through
 * `FerretsApi.registerTailDelivery`.
 */

/** One attempt to put on one channel of one ferret. */
export interface TailDeliveryRequest {
  readonly ferretId: string;
  readonly sendId: string;
  /** The attempt's number inside its send, from 1. */
  readonly n: number;
  readonly channel: ChannelKind;
  readonly text: string;
}

/**
 * What the Mailbox gives Ferrets. It answers exactly one of the three results (S-3): `refused` ONLY when it can show nothing
 * left (not connected, withdrawn unclaimed, nothing typed, no such channel); a throw is read as `unknown`, never `refused`.
 */
export interface TailDelivery {
  deliver(request: TailDeliveryRequest): Promise<AttemptResult>;
}

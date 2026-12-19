import type { Instant } from '@ferretry/std';
import type { AttemptResult, ChannelKind, DeliverRequest } from './send.ts';

/**
 * How a ferret is talked to (CORE-0 types; CORE-38/43 build on them). `typed`: words are keyed into the pane as a person
 * would. `protocol`: the harness's own protocol carries them (Codex app-server, ACP agents), and the answer to a send is
 * proven by the protocol.
 */

/**
 * The values of a runtime record's `channel` key, in one place: the runtime schema's enum and the types below are built
 * from it. `default` lets the harness choose (Claude and Kimi are typed; everything else is protocol where one exists).
 */
export const RUNTIME_CHANNELS = ['default', 'typed', 'protocol'] as const;

/** The `channel` key on a runtime record. A runtime never names a channel its harness lacks. */
export type RuntimeChannel = (typeof RUNTIME_CHANNELS)[number];

/** The channel a ferret is actually on: a runtime's choice with `default` resolved away. */
export type Channel = Exclude<RuntimeChannel, 'default'>;

/** What `fy tail status` shows per ferret: the channel in use, and whether it is healthy. */
export interface ChannelStatus {
  readonly channel: Channel;
  readonly health: 'ok' | 'degraded' | 'down';
  /** One sentence when `health` is not `ok`. */
  readonly why?: string;
}

/** A harness channel's health: `up`, `degraded` (falls back where it can), `down`, or `off` (not chosen for this ferret). */
export type ChannelHealthState = 'up' | 'degraded' | 'down' | 'off';

/** What the tail knows about ONE harness channel, kept per channel (a ferret may have two). */
export interface ChannelHealth {
  readonly kind: ChannelKind;
  readonly state: ChannelHealthState;
  readonly since: Instant;
  readonly lastEventAt?: Instant;
  readonly lastProofAt?: Instant;
  /** A short code, never a message with a secret in it. */
  readonly errorCode?: string;
}

/**
 * One way to send into a harness (FT-0; the tail's `send` lane calls it). A plugin supplies the channels its harness
 * has; `typed` is always one of them. It reports what it saw of ONE attempt and never retries by itself: whether and
 * where to try again is the ledger's call (S-4, S-5, S-6). Stop and approval answers are separate lanes and add their
 * own members when FT-7a and FT-16 need them; this interface is the send only.
 */
export interface HarnessChannel {
  readonly kind: ChannelKind;
  health(): ChannelHealth;
  /** Puts one attempt's words on the channel and says what happened: acked, refused, or unknown (S-3). */
  deliver(request: DeliverRequest): Promise<AttemptResult>;
}

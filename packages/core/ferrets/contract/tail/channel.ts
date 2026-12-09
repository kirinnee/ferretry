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

/**
 * How a ferret is talked to (CORE-0 types; CORE-38/43 build on them). `typed`: words are keyed into the pane as a person
 * would. `protocol`: the harness's own protocol carries them (Codex app-server, ACP agents), and the answer to a send is
 * proven by the protocol.
 */
export type Channel = 'typed' | 'protocol';

/**
 * The `channel` key on a runtime record: `default` lets the harness choose (Claude and Kimi are typed; everything else
 * is protocol where one exists). A runtime never names a channel its harness lacks.
 */
export type RuntimeChannel = 'default' | Channel;

/** What `fy tail status` shows per ferret: the channel in use, and whether it is healthy. */
export interface ChannelStatus {
  readonly channel: Channel;
  readonly health: 'ok' | 'degraded' | 'down';
  /** One sentence when `health` is not `ok`. */
  readonly why?: string;
}

import type { ChannelKind } from '@ferretry/core-ferrets/contract';

/**
 * The channels a send to OpenCode can go through, in the order they are tried: the ACP runner's own `session/prompt` for a ferret
 * created on the protocol route, and keys into the pane for the rest. The runtime's channel setting narrows this list before a
 * tail is attached; the host only offers them and never retries a message on its own.
 */
export const opencodeChannels = ['acp', 'typed'] as const satisfies readonly ChannelKind[];

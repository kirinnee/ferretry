import type { ChannelKind } from '@ferretry/core-ferrets/contract';

/**
 * The Tail host announces these channels through its shared delivery bridge. The daemon executes app-server sends
 * through Codex's existing harness route; the host never opens another client or retries a message on its own.
 * The runtime's channel setting narrows this list before a tail is attached.
 */
export const codexChannels = ['app-server', 'typed'] as const satisfies readonly ChannelKind[];

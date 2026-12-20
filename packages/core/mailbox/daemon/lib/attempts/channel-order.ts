import type { ChannelHealthState, ChannelKind, RuntimeChannel } from '@ferretry/core-ferrets/contract';

/** The kinds of harness a send can reach; what decides which doors it has (S-8). */
type HarnessFamily = 'claude' | 'kimi' | 'codex' | 'acp';

export interface OrderInput {
  readonly family: HarnessFamily;
  /** The runtime's `channel` key: `typed` narrows the order, `default` and `protocol` leave it. */
  readonly runtimeChannel: RuntimeChannel;
  /** An ACP agent that has a terminal UI can be typed to; one that has none cannot. */
  readonly hasTui?: boolean;
  /** What the tail knows of each channel. A channel that is `down` or `off` is left out. */
  readonly health?: Partial<Record<ChannelKind, ChannelHealthState>>;
}

/**
 * The channels a send may use, first to last (S-8). Typed is always last where it exists (S-7), and a channel that is
 * down or not chosen is skipped; typed is never skipped, because it keeps every check it has today.
 */
export function channelOrder(input: OrderInput): readonly ChannelKind[] {
  const wanted = base(input);
  return wanted.filter(
    channel => channel === 'typed' || (input.health?.[channel] !== 'down' && input.health?.[channel] !== 'off'),
  );
}

function base({ family, runtimeChannel, hasTui = false }: OrderInput): readonly ChannelKind[] {
  const typedOnly = runtimeChannel === 'typed';
  switch (family) {
    case 'claude':
    case 'kimi':
      return ['mcp-channel', 'typed'];
    case 'codex':
      return typedOnly ? ['typed'] : ['app-server', 'codex-queue', 'typed'];
    case 'acp':
      if (!hasTui) return ['acp'];
      return typedOnly ? ['typed'] : ['acp', 'typed'];
  }
}

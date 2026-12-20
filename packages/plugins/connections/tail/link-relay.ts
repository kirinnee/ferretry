/**
 * Where the hosted relay is, for `fyd tails link` on another machine (docs/relay-protocol.md §18): the daemon's own
 * directory reader, handed to the kernel through the generated hosted registry. Asked fresh at every dial, so a relay its
 * operator moves or switches off is followed; no relay address is compiled in, only the directory's.
 */
import type { LinkRelayDirectoryFactory } from '@ferretry/kernel/contract';
import { HOSTED_RELAY_DIRECTORY_ORIGIN } from '../contract/hosted-directory.ts';
import { HostedRelayDirectory } from '../daemon/adapters/relay/hosted-relay-directory.ts';

export const linkRelayDirectory: LinkRelayDirectoryFactory = fetcher => {
  // Never a redirect: following one would let whoever answers for the directory send this machine to a service on its network.
  const directory = new HostedRelayDirectory(HOSTED_RELAY_DIRECTORY_ORIGIN, {
    fetcher: async (url, init) => await fetcher(url, { ...init, redirect: 'error' }),
  });
  return async signal => {
    const read = await directory.read(signal);
    if (read.kind === 'available') return { kind: 'available', relayUrl: read.relayUrl };
    return {
      kind: 'none',
      sentence:
        read.kind === 'disabled'
          ? 'Ferretry’s relay is switched off right now'
          : `no relay could be discovered: ${read.reason}`,
    };
  };
};

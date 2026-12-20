import type { Redaction } from '../../../contract/bound.ts';
import type { HostLinkAdmitter } from '../../../contract/host-link.ts';
import type { Clock } from '../../../contract/ports/clock.ts';
import type { HostedAdapters } from '../../hosted/lib/mount.ts';
import type { HostedRegistry } from '../../hosted/lib/registry.ts';
import { createHostLinks, type HostLinks } from './link-bus.ts';

/**
 * The boot's host links: what serves a Tail host that reached this daemon over a link. With no hosted adapters (a suite that runs no
 * hosted process, so no build to hold a host to) there is none, and a link is refused like an unknown holder.
 */
export function hostLinksAtBoot(
  adapters: HostedAdapters | undefined,
  registry: HostedRegistry,
  clock: Clock,
  redaction: Pick<Redaction, 'read'>,
  admitter: () => HostLinkAdmitter | undefined,
): HostLinks | undefined {
  return adapters === undefined
    ? undefined
    : createHostLinks({ admitter, build: adapters.build, clock, redaction, registry });
}

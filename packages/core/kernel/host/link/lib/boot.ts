import { HostLinkPort, type Redaction } from '../../../contract/bound.ts';
import type { PortToken } from '../../../contract/define.ts';
import type { Clock } from '../../../contract/ports/clock.ts';
import type { LinkDispatch } from '../../../contract/session.ts';
import type { HostedAdapters } from '../../hosted/lib/mount.ts';
import type { HostedRegistry } from '../../hosted/lib/registry.ts';
import { createHostLinks } from './link-bus.ts';

/**
 * The boot's host links, as the session layer's option: what serves a Tail host that reached this daemon over a link. Gate is
 * read at each link through `bound`, and `own` ends every open bus when the daemon stops. With no hosted adapters (a suite
 * that runs no hosted process, so no build to hold a host to) there is no option, and a link is refused like an unknown holder.
 */
export function hostLinksAtBoot(
  adapters: HostedAdapters | undefined,
  registry: HostedRegistry,
  clock: Clock,
  redaction: Pick<Redaction, 'read'>,
  bound: <T>(token: PortToken<T>) => T | undefined,
  own: (release: () => void) => void,
): { readonly links?: LinkDispatch } {
  if (adapters === undefined) return {};
  const admitter = () => bound(HostLinkPort);
  const links = createHostLinks({ admitter, build: adapters.build, clock, redaction, registry });
  own(() => links.stop());
  return { links: links.dispatch };
}

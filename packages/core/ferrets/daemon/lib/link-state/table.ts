/**
 * THE LINK TABLE (FT-10): which Tail hosts the daemon can reach right now, and since when. One entry per host; a host the
 * daemon has not heard from is `down` since the daemon started, so a ferret on a machine that never linked says
 * "unreachable" instead of looking fine. A change is told once: saying `up` to a host that is already up changes nothing
 * and keeps its `since`, so a repeated signal never moves the instant the owner reads.
 */
import type { Clock, Cancel } from '@ferretry/kernel/contract';
import type { HostLinkState, HostReach, TailHostId } from '../../../contract/index.ts';

export interface LinkTable {
  /** The host's link now. */
  reach(host: TailHostId): HostLinkState;
  /** Sets the link; `true` when it moved (a repeat is not a change). */
  set(host: TailHostId, state: HostLinkState['state']): boolean;
  /** Drops the host: it is as if the daemon never heard of it. Nobody is told (a removed machine is not a link change). */
  forget(host: TailHostId): void;
  /** Hears each move, once. A listener that throws never stops the others. */
  onChange(listener: (reach: HostReach) => void): Cancel;
}

export function createLinkTable(deps: { readonly clock: Pick<Clock, 'now'> }): LinkTable {
  const born = deps.clock.now();
  const links = new Map<TailHostId, HostLinkState>();
  const listeners = new Set<(reach: HostReach) => void>();
  return {
    reach: host => links.get(host) ?? { state: 'down', since: born },
    set: (host, state) => {
      // A host never heard from is down: its first `down` is no change, its first `up` is.
      if ((links.get(host)?.state ?? 'down') === state) return false;
      const link: HostLinkState = { state, since: deps.clock.now() };
      links.set(host, link);
      for (const listener of [...listeners])
        try {
          listener({ host, link });
        } catch {
          // The other listeners still hear it.
        }
      return true;
    },
    forget: host => void links.delete(host),
    onChange: listener => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

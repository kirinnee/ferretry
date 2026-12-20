import { fail } from '../../../bus/index.ts';
import type { BusApi, BusPeer, SendableApi } from '../../../contract/bus/index.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { Cancel } from '../../../contract/ports/clock.ts';
import { ForwardingPeer } from './forwarding-peer.ts';
import type { HostedSupervisor } from './supervisor.ts';

/**
 * A PLUGIN THAT JOINS A HOSTED PROCESS IT DOES NOT OWN (`tail.joins` in its manifest) reaches it through this peer and
 * nothing wider: every call, event and stream topic must start with `<plugin id>.`. Anything else is refused BEFORE it is
 * sent (a call answers `not-granted`, a stream ends the same way) or is never heard (an event). The owner's own methods
 * (`tails.*`) are therefore out of reach, whatever the joining plugin asks for.
 */
export function confinedPeer<Remote extends SendableApi<Remote>>(
  plugin: PluginId,
  inner: BusPeer<Remote>,
): BusPeer<Remote> {
  const prefix = `${plugin}.`;
  const own = (name: string): boolean => name.startsWith(prefix);
  const upstream = inner as unknown as BusPeer<BusApi>;
  const refused = fail('not-granted');
  const peer: BusPeer<BusApi> = {
    call: (id, method, body, ...rest) =>
      own(method) ? upstream.call(id, method, body, ...rest) : Promise.resolve(refused),
    cancel: id => upstream.cancel(id),
    onEvent: (topic, listener): Cancel => (own(topic) ? upstream.onEvent(topic, listener) : () => undefined),
    open: (topic, from, listener): Cancel => {
      if (own(topic)) return upstream.open(topic, from, listener);
      listener({ kind: 'end', error: refused.error });
      return () => undefined;
    },
  };
  return peer as unknown as BusPeer<Remote>;
}

/**
 * The peers of the plugins that join one hosted program. Each plugin keeps ONE for the daemon's life, as stable as the owner's
 * ({@link ForwardingPeer}): closed while the host is down, its event listeners kept over a restart. Calls are made as that
 * plugin (`caller`), so request ids and caps are its own and never the owner's.
 */
export class JoinedPeers {
  private readonly held = new Map<
    PluginId,
    { readonly forwarding: ForwardingPeer<never>; readonly peer: BusPeer<never> }
  >();
  private up: boolean;

  constructor(
    private readonly supervisor: Pick<HostedSupervisor, 'peer'>,
    up: boolean,
  ) {
    this.up = up;
  }

  peerFor(plugin: PluginId): BusPeer<never> {
    let entry = this.held.get(plugin);
    if (entry === undefined) {
      const forwarding = new ForwardingPeer<never>(() =>
        this.supervisor.peer<never>({ caller: plugin, principal: { kind: 'owner' } }),
      );
      if (this.up) forwarding.attach();
      entry = { forwarding, peer: confinedPeer(plugin, forwarding.peer) };
      this.held.set(plugin, entry);
    }
    return entry.peer;
  }

  /** The process is up: every kept listener now hears it. */
  attach(): void {
    this.up = true;
    for (const { forwarding } of this.held.values()) forwarding.attach();
  }

  detach(): void {
    this.up = false;
    for (const { forwarding } of this.held.values()) forwarding.detach();
  }
}

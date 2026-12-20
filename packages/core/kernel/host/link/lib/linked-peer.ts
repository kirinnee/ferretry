import type { BusApi, BusPayload, BusPeer, HostPrincipal, SendableApi } from '../../../contract/bus/index.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { Cancel } from '../../../contract/ports/clock.ts';
import type { BusEngine } from '../../../bus/index.ts';
import { closedPeer } from '../../hosted/lib/closed-peer.ts';

interface Listening {
  readonly caller: PluginId;
  readonly topic: string;
  readonly listener: (body: BusPayload) => void;
  off: Cancel;
}

/**
 * THE PEER A PLUGIN KEEPS FOR A LINKED HOST, one object per caller for the daemon's life. It speaks to whatever link the host
 * has now: with none (or one not yet welcomed) every call is refused `closed` at once, never queued, and a stream opened then
 * ends at once. A link that ends takes its streams with it (the caller opens them again when it hears `up`); event listeners
 * move to the next link by themselves. Whatever principal a caller asks for, a linked host is only ever acted for as itself.
 */
export class LinkedPeer {
  private engine: BusEngine | undefined;
  private readonly kept = new Map<PluginId, BusPeer<BusApi>>();
  private readonly listening = new Set<Listening>();

  constructor(private readonly principal: HostPrincipal) {}

  /** The welcomed link to speak through from now on, or none. */
  attach(engine: BusEngine | undefined): void {
    this.engine = engine;
    for (const held of this.listening) {
      held.off();
      held.off = this.now(held.caller).onEvent(held.topic, held.listener);
    }
  }

  peer<Remote extends SendableApi<Remote>>(caller: PluginId): BusPeer<Remote> {
    const peer = this.kept.get(caller) ?? this.forwarding(caller);
    this.kept.set(caller, peer);
    return peer as unknown as BusPeer<Remote>;
  }

  private now(caller: PluginId): BusPeer<BusApi> {
    return this.engine === undefined
      ? closedPeer<BusApi>()
      : this.engine.peer<BusApi>({ caller, principal: this.principal });
  }

  private forwarding(caller: PluginId): BusPeer<BusApi> {
    return {
      call: (id, method, body, ...rest) => this.now(caller).call(id, method, body, ...rest),
      cancel: id => this.now(caller).cancel(id),
      onEvent: (topic, listener) => {
        const heard = listener as (body: BusPayload) => void;
        const held = { caller, topic, listener: heard, off: this.now(caller).onEvent(topic, heard) };
        this.listening.add(held);
        return () => {
          this.listening.delete(held);
          held.off();
        };
      },
      open: (topic, from, listener) => this.now(caller).open(topic, from, listener),
    };
  }
}

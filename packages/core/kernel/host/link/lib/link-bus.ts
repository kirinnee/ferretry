/**
 * THE DAEMON'S BUS TO A TAIL HOST ON ANOTHER MACHINE (FT-7b part 3, docs/process-bus.md "A host on another machine").
 *
 * ONE host-side {@link BusEngine} PER LINK, built on that link's own transport. The local Tail host has one engine and a
 * supervisor; a linked host has an engine and nothing that starts it: it came by its own key, and a drop is the host's to
 * walk again from, not the daemon's to restart. Why not the shared-outer forwarder (`forward.ts`): one engine for every link
 * would put each host's requests, answers and credit windows in ONE id space and ONE set of caps, held apart only by a name
 * rewrite. Here two hosts share nothing at all, a stalled link overflows only its own bus, and a refused hello closes only
 * its own. The forwarder stays in the library, unused here, until something has to share one bus across links.
 *
 * What a linked host may do is `tails.link` and no more: ask the daemon to mask a text (`redaction.mask`). Its welcome says
 * exactly that, its grants are empty, and the engine answers every other host method `not-granted` with the handler never
 * run (`confineHostMethods`), and any other name `unknown-method`. The principal is `host` with the id the host KEY proved:
 * a hello that names another instance, kind or owner, or a verdict whose principal is anything else, is refused.
 *
 * WHAT A PLUGIN KEEPS is not the engine but one peer per host for the daemon's life ({@link LinkedPeer}); `up` is said only after
 * the welcome went out.
 */
import {
  BUS_LIMITS,
  BUS_PROTOCOL,
  CRASH_BUDGET,
  type BuildHash,
  type HostMethodName,
  type ProcessKind,
  type SendableApi,
  type HostToProcessFrame,
  type WelcomeFrame,
} from '../../../contract/bus/index.ts';
import type { Redaction } from '../../../contract/bound.ts';
import type { HostLinkAdmitter } from '../../../contract/host-link.ts';
import type { Clock } from '../../../contract/ports/clock.ts';
import type { PluginId } from '../../../contract/ids.ts';
import type { LinkDispatch } from '../../../contract/session.ts';
import { BusEngine, type EngineMethod, type RawHandler, type SizedTransport } from '../../../bus/index.ts';
import { confineHostMethods } from '../../hosted/lib/grants.ts';
import { TAILS } from '../../hosted/lib/kinds.ts';
import { maskHandler } from '../../hosted/lib/mask-handler.ts';
import type { HostedRegistry } from '../../hosted/lib/registry.ts';
import { createLinkDispatch } from './daemon-end.ts';
import { LinkedPeer } from './linked-peer.ts';

/** The host methods the grant `tails.link` allows: the daemon masks for a host that must never hold a secret in the clear. */
export const LINK_HOST_METHODS: readonly HostMethodName[] = Object.freeze(['redaction.mask']);

/** The registry name of the process a linked host runs: `tails@<hostId>`. */
export const linkedKind = (hostId: string): ProcessKind => `tails@${hostId}` as ProcessKind;

/** What a linked host is welcomed with: no roots, no masks, no state, and the host methods of its one grant. */
export function linkWelcome(): WelcomeFrame {
  return {
    t: 'welcome',
    protocol: BUS_PROTOCOL,
    grants: { roots: [], masks: false, state: [] },
    hostMethods: LINK_HOST_METHODS,
    limits: { ...BUS_LIMITS, ...TAILS.heartbeat },
    budget: { crashes: 0, of: CRASH_BUDGET.crashes, windowMs: CRASH_BUDGET.windowMs },
  };
}

export interface HostLinksOptions {
  /** Gate's admission, read live: absent (Gate off or failed) refuses every link. */
  readonly admitter: () => HostLinkAdmitter | undefined;
  /** The one build this daemon runs: a host on another is refused. */
  readonly build: BuildHash;
  readonly clock: Clock;
  readonly redaction: Pick<Redaction, 'read'>;
  /** Where each linked host's peer is registered as `tails@<hostId>`, under the owner of the local `tails`. */
  readonly registry: HostedRegistry;
}

export interface HostLinks {
  readonly dispatch: LinkDispatch;
  /** Ends every open link's bus (the daemon is stopping). */
  stop(): void;
}

/** What the daemon keeps of one host for its whole life: its registered peer, and the link it has now. */
interface Linked {
  readonly peer: LinkedPeer;
  /** The admitted link's bus, welcomed or about to be. */
  engine: BusEngine | undefined;
  up: boolean;
}

/** The link's transport, saying when the welcome has been handed to it: only then may anyone be told the host is up. */
function watchingWelcome(
  transport: SizedTransport<HostToProcessFrame>,
  welcomed: () => void,
): SizedTransport<HostToProcessFrame> {
  return {
    send: frame => {
      const sent = transport.send(frame);
      // A turn later: the engine is still finishing the admission, and a listener may call or close at once.
      if (frame.t === 'welcome') queueMicrotask(welcomed);
      return sent;
    },
    measure: frame => transport.measure(frame),
    onFrame: listener => transport.onFrame(listener),
    onDrain: listener => transport.onDrain(listener),
    onClosed: listener => transport.onClosed(listener),
    close: closed => transport.close(closed),
  };
}

export function createHostLinks(options: HostLinksOptions): HostLinks {
  const hosts = new Map<string, Linked>();
  const methods: Record<string, EngineMethod> = { 'redaction.mask': { effect: 'none' } };
  const handlers: Record<string, RawHandler> = { 'redaction.mask': maskHandler(options.redaction) };
  const confined = confineHostMethods({ hostMethods: LINK_HOST_METHODS }, methods, handlers);
  const tails = TAILS.kind;
  const admission = () => options.admitter()?.admission({ build: () => options.build, welcome: linkWelcome });

  /** This host's record, made and registered the first time it is admitted and kept from then on. */
  const linkedHost = (hostId: string, owner: PluginId): Linked => {
    const held = hosts.get(hostId);
    if (held !== undefined) return held;
    const linked: Linked = { peer: new LinkedPeer({ kind: 'host', hostId }), engine: undefined, up: false };
    hosts.set(hostId, linked);
    options.registry.register(linkedKind(hostId), owner, {
      peer: <Remote extends SendableApi<Remote>>(who: Parameters<BusEngine['peer']>[0]) =>
        linked.peer.peer<Remote>(who.caller),
      status: () => ({ state: linked.up ? 'up' : 'stopped' }),
    });
    return linked;
  };

  const down = (hostId: string, linked: Linked): void => {
    if (!linked.up) return;
    linked.up = false;
    linked.peer.attach(undefined);
    options.registry.notify(linkedKind(hostId), 'stopped');
  };

  const dispatch = createLinkDispatch({
    admit: async open => {
      // No plugin owns the Tail host here, so there is no one to hand a host's peer to: the link is refused, not half served.
      if (options.registry.ownerOf(tails) === undefined) return false;
      return (await admission()?.admit(open)) === true;
    },
    attach: ({ open, transport }) => {
      const hostId = open.holder as string;
      let linked: Linked | undefined;
      let ended = false;
      const engine: BusEngine = new BusEngine({
        side: 'host',
        transport: watchingWelcome(transport, () => {
          if (linked === undefined || linked.engine !== engine) return;
          linked.up = true;
          linked.peer.attach(engine);
          options.registry.notify(linkedKind(hostId), 'up');
        }),
        clock: options.clock,
        admit: async hello => {
          const verdict = await admission()?.hello(open, hello);
          if (verdict === undefined) return { ok: false, code: 'unknown-host' };
          if (!verdict.ok) return { ok: false, code: verdict.code };
          const owner = options.registry.ownerOf(tails);
          if (
            // A link that ended while Gate was judging replaces nothing.
            ended ||
            owner === undefined ||
            verdict.principal.kind !== 'host' ||
            verdict.principal.hostId !== hostId ||
            hello.identity.kind !== tails ||
            hello.identity.owner !== owner
          )
            return { ok: false, code: 'unknown-host' };
          linked = linkedHost(hostId, owner);
          // One live link per host: a host that came again replaces the one a drop left behind.
          const before = linked.engine;
          down(hostId, linked);
          linked.engine = engine;
          before?.close('ended');
          return { ok: true, welcome: verdict.welcome };
        },
        ...confined,
        lanes: TAILS.lanes,
      });
      engine.onClosed(() => {
        ended = true;
        if (linked === undefined || linked.engine !== engine) return;
        down(hostId, linked);
        linked.engine = undefined;
      });
      engine.start();
    },
  });
  return {
    dispatch,
    stop: () => {
      for (const { engine } of [...hosts.values()]) engine?.close('ended');
    },
  };
}

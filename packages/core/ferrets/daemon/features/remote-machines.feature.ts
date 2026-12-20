import type { BusApi, BusRequestId } from '@ferretry/kernel/contract/bus';
import { milliseconds } from '@ferretry/std';
import { createLinkState } from '../lib/link-state/index.ts';
import {
  createHostBus,
  createRemoteFerrets,
  kindOfHost,
  linkMark,
  unbuiltNeighbours,
  type HostPeer,
} from '../lib/remote/index.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/** How often a linked host's link is looked at (the kernel drops a link's registry entry, listeners with it, when it ends). */
const REMOTE_LINK_SWEEP_MS = 1_000;

/**
 * FERRETS ON ANOTHER MACHINE (FT-24 part a). A linked Tail host is the bus peer `tails@<hostId>`, which exists only while its
 * link does. link-state holds a send while a host is down and releases it once on return; the neighbours it needs from the
 * attempt ledger, the approvals lane and the mirror are not built, so they say what they could not do instead of doing nothing.
 * The service is told where a remote ferret is stopped and restarted, and the ferret list carries the unreachable chip.
 */
function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, registry, service, log, late } = f;
  const boot = kernel.clock.nowMs();
  let asked = 0;
  const hostBus = createHostBus({
    peerOf: host => {
      const peer = kernel.hosted.peer<BusApi>(kindOfHost(host));
      return peer === undefined
        ? undefined
        : ({
            call: async (id, method, body, options) =>
              await peer.call(id, method as never, body as never, options as never),
          } as HostPeer);
    },
    newId: () => {
      asked += 1;
      return `remote-${boot}-${asked}` as BusRequestId;
    },
  });
  const linkState = createLinkState({
    clock: kernel.clock,
    hand: hostBus.send,
    ...unbuiltNeighbours(line => log.warn(line)),
    say: line => log.warn(line),
  });
  const remote = createRemoteFerrets({
    link: linkState,
    bus: hostBus,
    machineOf: ferret => registry.get(ferret)?.machine,
    machines: () => registry.list().flatMap(ferret => (ferret.machine === undefined ? [] : [ferret.machine])),
    present: host => kernel.hosted.peer<BusApi>(kindOfHost(host)) !== undefined,
    onState: (kind, listener) => kernel.hosted.onState(kind, listener),
    clock: kernel.clock,
    say: line => log.warn(line),
  });
  service.bindRemote(remote);
  late.linkMarks = linkMark({ chip: summary => remote.chip(summary.id) });
  const sweep = kernel.clock.every(milliseconds(REMOTE_LINK_SWEEP_MS), remote.tick);
  kernel.lifecycle.onStop(async () => {
    sweep();
    remote.close();
  });
  return undefined;
}

export default { id: 'remote-machines', register } satisfies FerretsFeature;

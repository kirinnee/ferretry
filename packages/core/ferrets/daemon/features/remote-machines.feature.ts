import { randomUUID } from 'node:crypto';
import type { BusApi, BusRequestId } from '@ferretry/kernel/contract/bus';
import type { TailHostId } from '../../contract/index.ts';
import { createLinkState } from '../lib/link-state/index.ts';
import {
  createHostBus,
  createMachineFerrets,
  createRemoteFerrets,
  kindOfHost,
  linkMark,
  settleUnknownHosts,
  unbuiltNeighbours,
  type HostPeer,
  type MachineFerrets,
} from '../lib/remote/index.ts';
import type { FeatureContribution, FerretsContext, FerretsFeature } from './types.ts';

/**
 * FERRETS ON ANOTHER MACHINE (FT-24 part a). A linked Tail host is the bus peer `tails@<hostId>`, registered by the kernel the first time
 * it links and kept for the daemon's life (a call answers `closed` while it is down). link-state holds a send while a host is down and releases it once on return; the neighbours it needs from the
 * attempt ledger, the approvals lane and the mirror are not built, so they say what they could not do instead of doing nothing.
 * The service is told how a remote ferret is started and stopped (and lends its writers), and the ferret list carries the
 * unreachable chip.
 */
function register(f: FerretsContext): FeatureContribution | undefined {
  const { kernel, registry, service, log, late } = f;
  const boot = kernel.clock.nowMs();
  let asked = 0;
  const machinesNamed = () => registry.list().flatMap(ferret => (ferret.machine === undefined ? [] : [ferret.machine]));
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
    machines: machinesNamed,
    registered: host => kernel.hosted.peer<BusApi>(kindOfHost(host)) !== undefined,
    onState: (kind, listener) => kernel.hosted.onState(kind, listener),
    clock: kernel.clock,
    say: line => log.warn(line),
  });
  let machines: MachineFerrets | undefined;
  service.bindRemote(seat => {
    const made = createMachineFerrets({
      seat,
      bus: hostBus,
      stop: remote.stop,
      ensure: remote.ensure,
      up: host => linkState.reach(host).state === 'up',
      records: {
        get: ferret => registry.get(ferret),
        linked: () =>
          registry.list().flatMap(summary => (summary.machine === undefined ? [] : (registry.get(summary.id) ?? []))),
        detailsOf: ferret => registry.detailsOf(ferret),
      },
      clock: kernel.clock,
      conversationId: () => randomUUID(),
      audit: draft => f.needs.gate.audit(draft),
      say: line => log.warn(line),
    });
    machines = made;
    return { ...remote, start: made.start, end: made.end };
  });
  late.hostRevoked = async host => {
    await remote.revoked(host);
    await machines?.removed(host as TailHostId);
  };
  const linkMarks = linkMark({ chip: summary => remote.chip(summary.id) });
  late.linkMarks = linkMarks;
  late.linkMark = linkMarks.mark;
  // The records name the machines: look once they are loaded. A host is registered by the kernel the first time it links and its
  // peer and listeners then live as long as the daemon, so each is subscribed to once; only a machine that never linked since
  // boot is looked for (every second), and with none left there is no timer. Records that do not load name no machine: that is
  // said, and nobody's rejection is left unhandled (why they did not load is the registry's own line).
  void f.ready().then(
    async () => {
      remote.look();
      machines?.watch();
      await settleUnknownHosts({
        machines: machinesNamed,
        known: () => f.needs.gate.knownHosts?.(),
        revoked: async host => await late.hostRevoked?.(host),
        say: line => log.warn(line),
      });
    },
    () => log.warn('the ferrets on other machines were not looked for: the ferret records did not load'),
  );
  // A link that goes down or comes back changes the chip of every ferret on that machine with no registry change behind it:
  // Device Sync is told for each (one coalesced batch), so a device sees "Unreachable since" appear and go.
  const stopTelling = linkState.onChange(({ host }) => {
    for (const ferret of registry.list()) if (ferret.machine === host) f.linkChanged(ferret.id);
  });
  kernel.lifecycle.onStop(async () => {
    stopTelling();
    machines?.close();
    remote.close();
  });
  return undefined;
}

export default { id: 'remote-machines', register } satisfies FerretsFeature;

import type { BusPeer, BusRequestId } from '@ferretry/kernel/contract/bus';
import type { DaemonContext } from '@ferretry/kernel/manifest';
import type { Cancel } from '@ferretry/kernel/contract';
import { milliseconds } from '@ferretry/std';
import type { FerretId, HarnessKey } from '../../contract/index.ts';
import type { TailApi } from '../../contract/ports/tail.port.ts';
import type manifest from '../../manifest.ts';
import type { TailsApi } from '../../tail/lib/api.ts';
import { createTailDeliveryListener } from '../../tail/lib/delivery.ts';
import { createTailMirror } from '../../tail/lib/mirror.ts';
import { createTailRoster } from '../../tail/lib/roster.ts';
import { createTailSupervisor } from '../../tail/lib/supervisor.ts';
import type { FerretRegistry } from '../lib/registry/registry.ts';

/** How often every live ferret is asked again which transcript file it writes (a harness proves its file a moment after it starts). */
const TAIL_ROSTER_SWEEP_MS = 5_000;

export interface TailsDeps {
  readonly kernel: Pick<DaemonContext<typeof manifest>['kernel'], 'clock' | 'hosted' | 'lifecycle'>;
  readonly registry: Pick<FerretRegistry, 'list' | 'get'>;
  readonly harnessOf: (
    key: HarnessKey,
  ) => { readonly transcriptStamp?: (ferret: FerretId) => Promise<{ readonly file: string } | undefined> } | undefined;
}

export interface Tails {
  /** A ferret started or changed state: ask again which tails there are. */
  refresh(): void;
  /** What the ferrets port publishes of the mirror. */
  readonly port: Required<TailApi>;
}

/**
 * Tails run in the Tail host (FT-7b): the mirror follows every ferret's tail over the kernel's read-only `hosted` port, and
 * the roster says which ferrets have one. Nothing here starts the host; the kernel does, and tells this when it is up.
 */
export function wireTails({ kernel, registry, harnessOf }: TailsDeps): Tails {
  const roster = createTailRoster({
    live: () =>
      registry
        .list()
        .filter(ferret => ferret.state !== 'stopped')
        .map(ferret => ({ ferretId: ferret.id, harness: ferret.harness })),
    transcript: async ferret => {
      const record = registry.get(ferret as FerretId);
      const stamp =
        record === undefined ? undefined : await harnessOf(record.harness)?.transcriptStamp?.(ferret as FerretId);
      return stamp?.file;
    },
  });
  let requests = 0;
  const boot = kernel.clock.nowMs();
  const newId = (): BusRequestId => {
    requests += 1;
    return `tails-${boot}-${requests}` as BusRequestId;
  };
  const mirror = createTailMirror({ newId, clock: kernel.clock });
  // A tail send: the Tail host announces an attempt and this puts it on the channel (the Mailbox registers how).
  const delivery = createTailDeliveryListener({ newId });
  const supervisor = createTailSupervisor({
    mirror,
    roster,
    peer: () => kernel.hosted.peer<TailsApi>('tails') as BusPeer<TailsApi>,
  });
  // The sweep runs only while there is a Tail host to tell: a timer with no host would only cost.
  let stopSweep: Cancel | undefined;
  const sweeping = (up: boolean): void => {
    if (!up) {
      stopSweep?.();
      stopSweep = undefined;
    } else if (stopSweep === undefined) {
      void roster.refresh();
      stopSweep = kernel.clock.every(milliseconds(TAIL_ROSTER_SWEEP_MS), () => void roster.refresh());
    }
  };
  const stopState = kernel.hosted.onState('tails', state => {
    sweeping(state === 'up');
    supervisor.onState(state);
    delivery.onState(state, () => kernel.hosted.peer<TailsApi>('tails') as BusPeer<TailsApi>);
  });
  kernel.lifecycle.onStop(async () => {
    sweeping(false);
    stopState();
    supervisor.stop();
    delivery.stop();
  });
  return {
    refresh: () => void roster.refresh(),
    port: {
      tailFeed: mirror.feed,
      tailView: ferret => mirror.view(ferret),
      registerTailDelivery: handler => delivery.register(handler),
    },
  };
}

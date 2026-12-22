import { milliseconds } from '@ferretry/std';
import { PROVIDER_HOSTS } from '../../contract/outages.ts';
import { ProviderProbe, StateOutageStore } from '../adapters/index.ts';
import { Connectivity, type OutageGate } from '../lib/connectivity.ts';
import { scalars, type WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** While the verdict is in an outage the one connectivity test is run again this often, so the outage can end. */
const OUTAGE_TICK_SECONDS = 30;

function register({ kernel, nowMs }: Pick<WardenContext, 'kernel' | 'nowMs'>) {
  let stopped: () => boolean = () => true;
  const probe = new ProviderProbe(kernel.fetch, kernel.clock);
  const connectivity = new Connectivity({
    probe: async (host, signal) => await probe.reaches(host, signal),
    hosts: PROVIDER_HOSTS,
    nowMs,
    after: (ms, action) => kernel.clock.after(milliseconds(ms), action),
    store: new StateOutageStore(kernel.state),
    journal: (type, data) => kernel.log.info(type, scalars(data)),
    armed: () => !stopped(),
  });
  // THE ONE QUESTION of every act (the ladder, the stop check, the done check, the moves, the revives, the sweep's investigators and
  // remedies, the report-overdue nudge): asked inside the act's own serialized section, right before it acts. The ledger is history.
  const outage: OutageGate = {
    offlineKnown: () => connectivity.offlineKnown(),
    recentCut: () => connectivity.recentCut(),
    offlineNow: async () => await connectivity.offlineNow(),
    offlineFresh: async () => await connectivity.offlineFresh(),
    silenceFloor: async () => await connectivity.silenceFloor(),
  };

  // ONE timer, never overlapping: while the verdict has seen an outage begin and not end, the test again (it is what ends it).
  let ticking = false;
  const tick = async (): Promise<void> => {
    if (ticking || stopped()) return;
    ticking = true;
    try {
      if (connectivity.inOutage()) await connectivity.retest();
    } catch {
      // The next tick tries again; nothing here may take a sweep down.
    } finally {
      ticking = false;
    }
  };

  return {
    bindings: { outage },
    lifecycleOrder: 99,
    arm: (isStopped: () => boolean) => {
      stopped = isStopped;
      const cancel = kernel.clock.every(milliseconds(OUTAGE_TICK_SECONDS * 1000), () => void tick());
      return {
        stopTick: () => {
          cancel();
          connectivity.retire();
        },
      };
    },
  };
}

export default {
  id: 'offline',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;

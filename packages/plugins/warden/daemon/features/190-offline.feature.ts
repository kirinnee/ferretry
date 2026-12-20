import type { FerretId } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import { PROVIDER_HOSTS } from '../../contract/outages.ts';
import { ProviderProbe, StateOutageStore } from '../adapters/index.ts';
import { modelEvidence } from '../fleet.ts';
import { Connectivity, type OutageGate } from '../lib/connectivity.ts';
import { NetworkWitness } from '../lib/outage.ts';
import { OutagePickup, PICKUP_WORD } from '../lib/outage-pickup.ts';
import { instantMs } from '../lib/time.ts';
import { scalars, type WardenContext, type WardenBindings } from './shared.ts';
import type { WardenFeature } from './types.ts';
import type { WardenApi } from '../subsystem-types.ts';

/** How often a pick-up is looked for, or (while offline) the one connectivity test is run again. */
const OUTAGE_TICK_SECONDS = 30;

function register({
  kernel,
  ferrets,
  conversation,
  nowMs,
  remedies,
  ladderHeld,
  currentConfig,
  late,
}: Pick<
  WardenContext,
  'kernel' | 'ferrets' | 'conversation' | 'nowMs' | 'remedies' | 'ladderHeld' | 'currentConfig'
> & { readonly late: Pick<WardenBindings, 'liveness'> }) {
  const journal = (type: string, data: Readonly<Record<string, string | number | boolean>>): void =>
    kernel.log.info(type, scalars(data));
  const probe = new ProviderProbe(kernel.fetch, kernel.clock);
  const connectivity = new Connectivity({
    probe: async host => await probe.reaches(host),
    hosts: PROVIDER_HOSTS,
    nowMs,
    after: (ms, action) => kernel.clock.after(milliseconds(ms), action),
    store: new StateOutageStore(kernel.state),
    journal,
  });
  // THE ONE GATE (read by the passes that could act: the ladder, the stop check, the moves, the revives).
  const outage: OutageGate = {
    offline: async () => await connectivity.isOffline(),
    silenceFloor: async () => await connectivity.silenceFloor(),
  };

  let stopped: () => boolean = () => true;
  const armed = (): boolean => !stopped();

  const pickup = new OutagePickup({
    outages: new StateOutageStore(kernel.state),
    candidates: async began => {
      const live = (await ferrets.list()).filter(
        f => f.mode === 'auto' && f.state !== 'stopped' && f.finishedAt === undefined && !began.pickedUp.includes(f.id),
      );
      return await Promise.all(
        live.map(async f => {
          const evidence = await modelEvidence(conversation, f.id).catch(() => undefined);
          return {
            id: f.id,
            autonomous: true,
            ended: false,
            relaunched: late.liveness.launchedSince(f.id, began.since),
            lastProgressMs: evidence?.at === undefined ? undefined : instantMs(evidence.at),
          };
        }),
      );
    },
    // The ordinary nudge path, judged again right here: the owner's switches, the ferret's life and who holds its screen.
    deliver: async (ferret, sendId, began) => {
      try {
        const config = await currentConfig();
        if (!config.enabled || !config.mayActAlone.nudge) return 'later';
        const now = await ferrets.get(ferret as FerretId);
        if (now === undefined || now.mode !== 'auto' || now.state === 'stopped' || now.finishedAt !== undefined)
          return 'not-owed';
        if (late.liveness.launchedSince(ferret, began.since)) return 'not-owed';
        if ((await ladderHeld(ferret)) !== undefined || !armed() || remedies.nudgeReceipt === undefined) return 'later';
        await remedies.nudgeReceipt(ferret, PICKUP_WORD, sendId);
        return 'sent';
      } catch {
        return 'later';
      }
    },
    armed,
    nowMs,
    journal,
  });

  // Trigger: two ferrets whose turns failed within a minute are ONE test (a failed turn is the structured sign; the test decides).
  const witness = new NetworkWitness();
  const failedTurn = (ferret: string): void => {
    if (!armed() || !witness.see(ferret, nowMs())) return;
    void connectivity
      .isOffline()
      .then(async down => (down || !armed() ? undefined : await connectivity.check()))
      .catch(() => undefined);
  };

  // ONE timer, never overlapping. Offline: the same test again. Online: the pick-up, a batch at a time.
  let ticking = false;
  const tick = async (): Promise<void> => {
    if (ticking || !armed()) return;
    ticking = true;
    try {
      if (await connectivity.isOffline()) {
        if (armed()) await connectivity.retest();
        return;
      }
      await pickup.batch();
    } catch {
      // The next tick tries again; nothing here may take a sweep down.
    } finally {
      ticking = false;
    }
  };

  const port: Partial<WardenApi> = { failedTurn };
  return {
    bindings: { outage },
    port,
    lifecycleOrder: 99,
    arm: (isStopped: () => boolean) => {
      stopped = isStopped;
      const stopTick = kernel.clock.every(milliseconds(OUTAGE_TICK_SECONDS * 1000), () => void tick());
      return { stopTick };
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

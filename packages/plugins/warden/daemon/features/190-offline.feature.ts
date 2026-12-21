import { milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { PROVIDER_HOSTS } from '../../contract/outages.ts';
import { ProviderProbe, StateOutageStore } from '../adapters/index.ts';
import { Connectivity, type OutageGate } from '../lib/connectivity.ts';
import { hasOpenQuestion } from '../fleet.ts';
import { OutagePickup, pickupOwnsTurn, type PickupGate, type PickupReading } from '../lib/outage-pickup.ts';
import { instantMs } from '../lib/time.ts';
import { scalars, type WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** Re-test an open outage and release at most one pick-up wave each tick. */
const OUTAGE_TICK_SECONDS = 30;

function register({
  kernel,
  nowMs,
  ferrets,
  conversation,
  asks,
  ladderHeld,
  boundedHold,
  currentConfig,
  remedies,
  late,
}: Pick<
  WardenContext,
  | 'kernel'
  | 'nowMs'
  | 'ferrets'
  | 'conversation'
  | 'asks'
  | 'ladderHeld'
  | 'boundedHold'
  | 'currentConfig'
  | 'remedies'
  | 'late'
>) {
  let stopped: () => boolean = () => true;
  const store = new StateOutageStore(kernel.state);
  const probe = new ProviderProbe(kernel.fetch, kernel.clock);
  const connectivity = new Connectivity({
    probe: async (host, signal) => await probe.reaches(host, signal),
    hosts: PROVIDER_HOSTS,
    nowMs,
    after: (ms, action) => kernel.clock.after(milliseconds(ms), action),
    store,
    journal: (type, data) => kernel.log.info(type, scalars(data)),
    armed: () => !stopped(),
  });
  // THE ONE QUESTION of every act (the ladder, the stop check, the done check, the moves, the revives, the sweep's investigators and
  // remedies, the report-overdue nudge): asked inside the act's own serialized section, right before it acts. The ledger is history.
  const outage: OutageGate & PickupGate = {
    offlineNow: async () => await connectivity.offlineNow(),
    silenceFloor: async () => await connectivity.silenceFloor(),
    pickupOwns: async ferret => {
      try {
        const prompt = await ferrets.prompt?.(ferret as FerretId);
        const endedAt = prompt?.turnState === 'your-turn' ? instantMs(prompt.turnStateAt) : undefined;
        return pickupOwnsTurn(await store.read(), ferret, endedAt, nowMs());
      } catch {
        // Unknown is never permission for a second word.
        return true;
      }
    },
  };

  const read = async (id: string): Promise<PickupReading | undefined> => {
    const ferret = id as FerretId;
    // Slow surface reads come first; lifecycle, prompt and live harness are read again afterwards.
    const held = await boundedHold(ladderHeld(id));
    const question = (await hasOpenQuestion(asks, ferret)) || (await conversation.question(ferret)) !== undefined;
    const harness = await ferrets.harness?.(ferret);
    const seen = await harness?.observe?.();
    const lastHold = await boundedHold(ladderHeld(id));
    const found = await ferrets.get(ferret);
    if (found === undefined) return undefined;
    const prompt = await ferrets.prompt?.(ferret);
    return {
      id,
      ...(found.parent === undefined ? {} : { parent: found.parent }),
      mode: found.mode,
      state: found.state,
      endedAt: prompt?.turnState === 'your-turn' ? instantMs(prompt.turnStateAt) : undefined,
      held: held !== undefined || lastHold !== undefined,
      question,
      waiting: found.waiting !== undefined || prompt?.permissionRequest !== undefined || prompt?.dialog !== undefined,
      working: found.working !== undefined && (instantMs(found.working.until) ?? Infinity) > nowMs(),
      finished: found.finishedAt !== undefined,
      idle:
        seen?.ok === true &&
        seen.value.alive &&
        !seen.value.dead &&
        seen.value.activeWork === false &&
        seen.value.promptReady === true &&
        seen.value.blockingPrompt === undefined &&
        seen.value.startupParked !== true &&
        seen.value.compacting !== true &&
        seen.value.typing !== true &&
        seen.value.draft === undefined,
    };
  };
  const pickup = new OutagePickup({
    outages: store,
    fleet: async () =>
      (await ferrets.list())
        .filter(f => f.mode === 'auto' && f.state === 'idle' && f.finishedAt === undefined)
        .map(f => f.id),
    read: async id => {
      let reading: PickupReading | undefined;
      const late = await boundedHold(
        (async () => {
          reading = await read(id);
          return undefined;
        })(),
      );
      return late === undefined ? reading : undefined;
    },
    settings: async () => {
      const config = await currentConfig();
      return {
        enabled: config.enabled && config.mayActAlone.nudge,
        waveSize: config.revive.waveSize,
        waveGapMs: config.revive.waveGapSeconds * 1000,
      };
    },
    deliver: async (id, sendId) => {
      if (remedies.nudgeReceipt === undefined) throw new Error('the ordinary Warden send path is unavailable');
      await remedies.nudgeReceipt(id, 'continue', sendId);
    },
    offlineNow: async () => await connectivity.offlineNow(),
    armed: () => !stopped(),
    nowMs,
  });

  // ONE timer, never overlapping: while the ledger holds an open outage, the test again (it is what ends the outage).
  let ticking = false;
  const tick = async (): Promise<void> => {
    if (ticking || stopped()) return;
    ticking = true;
    try {
      if (await connectivity.hasOpenOutage()) await connectivity.retest();
      // The same exclusive chain as the ladder: a pending event cannot race a pick-up and type a second nudge.
      await late.loop.exclusive(async () => await pickup.batch());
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

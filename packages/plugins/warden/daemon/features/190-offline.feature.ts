import { milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { PROVIDER_HOSTS, WARDEN_PICKUPS } from '../../contract/outages.ts';
import { ProviderProbe, StateOutageStore } from '../adapters/index.ts';
import { Connectivity, type OutageGate, type OutageStore } from '../lib/connectivity.ts';
import { hasOpenQuestion } from '../fleet.ts';
import { OutagePickup, pickupOwnsTurn, type PickupGate, type PickupReading } from '../lib/outage-pickup.ts';
import { instantMs } from '../lib/time.ts';
import { parseWardenRuntimeState } from '../lib/state.ts';
import { scalars, type WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

const OUTAGE_TICK_SECONDS = 30;
const READ_BOUND_MS = 5_000;

function register({
  kernel,
  nowMs,
  ferrets,
  conversation,
  asks,
  ladderHeld,
  currentConfig,
  launchKey,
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
  | 'currentConfig'
  | 'launchKey'
  | 'remedies'
  | 'late'
>) {
  let stopped: () => boolean = () => true;
  /** Every external pick-up read is bounded; a late answer grants no authority to act. */
  const bounded = async <T>(work: () => Promise<T>, ms = READ_BOUND_MS): Promise<T> => {
    let cancel = (): void => {};
    const timeout = new Promise<never>((_resolve, reject) => {
      cancel = kernel.clock.after(milliseconds(ms), () => reject(new Error('pick-up read timed out')));
    });
    try {
      return await Promise.race([work(), timeout]);
    } finally {
      cancel();
    }
  };
  const rawStore = new StateOutageStore(kernel.state, WARDEN_PICKUPS);
  const store: OutageStore = {
    read: async () => await bounded(() => rawStore.read()),
    update: async change => {
      const expiresAt = nowMs() + READ_BOUND_MS;
      return await bounded(() => rawStore.update(rows => (stopped() || nowMs() >= expiresAt ? rows : change(rows))));
    },
  };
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
  // Every outward act reads this shared verdict; its network ledger is history only.
  const outage: OutageGate & PickupGate = {
    offlineKnown: () => connectivity.offlineKnown(),
    recentCut: () => connectivity.recentCut(),
    offlineNow: async () => await connectivity.offlineNow(),
    silenceFloor: async () => await connectivity.silenceFloor(),
    pickupOwns: async ferret => {
      try {
        return await bounded(async () => {
          const id = ferret as FerretId;
          const prompt = await ferrets.prompt?.(id);
          const launch = await ferrets.handle(id);
          const endedAt = prompt?.turnState === 'your-turn' ? instantMs(prompt.turnStateAt) : undefined;
          const rows = await store.read();
          if (pickupOwnsTurn(rows, ferret, endedAt, nowMs(), launch)) return true;
          // Past the pickup window, reconcile an unmarked receipt BEFORE allowing the ordinary ladder.
          for (const pending of rows.flatMap(row => row.pickups ?? [])) {
            if (pending.ferret !== ferret || pending.launch !== launch || pending.endedAt !== endedAt) continue;
            const receipt = await conversation.sendRecord(id, pending.sendId);
            if (receipt !== undefined && receipt.withdrawn !== true) return true;
          }
          return false;
        });
      } catch {
        return true;
      }
    },
  };

  const read = async (id: string): Promise<PickupReading | undefined> =>
    await bounded(async () => {
      const ferret = id as FerretId;
      const held = await ladderHeld(id);
      const question = (await hasOpenQuestion(asks, ferret)) || (await conversation.question(ferret)) !== undefined;
      const harness = await ferrets.harness?.(ferret);
      const seen = await harness?.observe?.();
      const found = await ferrets.get(ferret);
      if (found === undefined) return undefined;
      const prompt = await ferrets.prompt?.(ferret);
      const launch = await ferrets.handle(ferret);
      // Surface ownership is read after the prompt, immediately before ladder admission.
      const lastHold = await ladderHeld(id);
      return {
        id,
        launch,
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
    });
  const pickup = new OutagePickup({
    recentCut: () => late.outage.recentCut(),
    outages: store,
    fleet: async () =>
      await bounded(async () =>
        (await ferrets.list())
          .filter(f => f.mode === 'auto' && f.state === 'idle' && f.finishedAt === undefined)
          .map(f => f.id),
      ),
    read,
    settings: async () =>
      await bounded(async () => {
        const config = await currentConfig();
        return {
          enabled: config.enabled && config.mayActAlone.nudge,
          waveSize: config.revive.waveSize,
          waveGapMs: config.revive.waveGapSeconds * 1000,
        };
      }),
    sendId: () => `outage-${crypto.randomUUID()}`,
    accepted: async (id, sendId) =>
      await bounded(async () => {
        const record = await conversation.sendRecord(id as FerretId, sendId);
        return record !== undefined && record.withdrawn !== true;
      }),
    deliver: async (reading, sendId, confirm) => {
      const state = parseWardenRuntimeState(await bounded(() => late.stuckPorts.state.read()));
      const launch = await bounded(() => launchKey(reading.id));
      if (launch === undefined || !(await confirm())) throw new Error('pick-up admission refused');
      // Exactly the ordinary reflex nudge path: its gates, bookkeeping, remedy and Mailbox delivery semantics.
      if (late.stuckLadder !== undefined) {
        const pass = await late.stuckLadder.nudge(
          reading.id,
          state,
          async next => await late.stuckPorts.state.write(next),
          'continue',
          undefined,
          launch,
          { sendId, endedAt: reading.endedAt! },
        );
        if (pass.receipt === undefined || pass.act?.outcome === 'failed') throw new Error('ladder refused pick-up');
      } else {
        const receipt = await remedies.nudgeReceipt?.(reading.id, 'continue', sendId);
        if (receipt === undefined) throw new Error('nudge receipt unavailable');
      }
    },
    // A closed memory cut proves a host answered. Admissions read the ordinary gate; unknown remains fail-open.
    onlineNow: async () => !(await late.outage.offlineNow()),
    exclusive: async work => await late.loop.exclusive(async () => await work(() => !stopped())),
    armed: () => !stopped(),
    nowMs,
  });

  let ticking = false;
  const tick = async (): Promise<void> => {
    if (ticking || stopped()) return;
    ticking = true;
    try {
      if (connectivity.inOutage()) await connectivity.retest();
      // Bulk fleet/surface reads and probes never hold the sweep lane. Each individual delivery takes it briefly.
      await pickup.batch();
    } catch {
      /* Nothing here may take a sweep down. The next tick tries again. */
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
          pickup.retire();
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

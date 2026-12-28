import { milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { PROVIDER_HOSTS } from '../../contract/outages.ts';
import { ProviderProbe, StateOutageStore } from '../adapters/index.ts';
import { Connectivity, type OutageGate } from '../lib/connectivity.ts';
import { hasOpenQuestion } from '../fleet.ts';
import { OutageNotice } from '../lib/outage-notice.ts';
import { isTerminalStatus } from '../lib/types.ts';
import { OutagePickup, type PickupReading } from '../lib/outage-pickup.ts';
import { instantMs } from '../lib/time.ts';
import { parseWardenRuntimeState } from '../lib/state.ts';
import { scalars, type WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** While the verdict is in an outage the one connectivity test is run again this often, so the outage can end. */
const OUTAGE_TICK_SECONDS = 30;
/** Every pick-up read is bounded; a late answer grants no authority to act. */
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
  machineNotices,
  fleetNow,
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
  | 'machineNotices'
  | 'fleetNow'
>) {
  let stopped: () => boolean = () => true;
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
  const probe = new ProviderProbe(kernel.fetch, kernel.clock);
  const store = new StateOutageStore(kernel.state);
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
  const outage: OutageGate = {
    offlineKnown: () => connectivity.offlineKnown(),
    recentCut: () => connectivity.recentCut(),
    offlineNow: async () => await connectivity.offlineNow(),
    offlineFresh: async () => await connectivity.offlineFresh(),
    silenceFloor: async () => await connectivity.silenceFloor(),
  };

  // ONE quiet item for the whole computer when an outage lasts 30 minutes (`lib/outage-notice.ts`); no lead is told.
  const outageNotice = new OutageNotice({
    notices: machineNotices,
    outages: async () => await store.read(),
    seenDown: () => connectivity.inOutage(),
    test: async () => {
      await connectivity.check();
    },
    waiting: async () => (await fleetNow()).filter(session => !isTerminalStatus(session.state.status)).length,
    armed: async () => !stopped() && (await currentConfig()).enabled,
    nowMs,
  });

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
    deliver: async (reading, sendId, authority) => {
      const state = parseWardenRuntimeState(await bounded(() => late.stuckPorts.state.read()));
      const launch = await bounded(() => launchKey(reading.id));
      if (launch === undefined) throw new Error('pick-up admission refused');
      // A fenced attempt (past its deadline) can no longer write: it would overwrite what the sweep wrote since.
      const write = async (next: typeof state): Promise<void> => {
        if (authority.open()) await late.stuckPorts.state.write(next);
      };
      // Exactly the ordinary reflex nudge path (its gates, bookkeeping, remedy and Mailbox delivery semantics); the
      // pick-up's confirmation is carried into it and runs last, right before the Mailbox submit.
      if (late.stuckLadder !== undefined) {
        const pass = await late.stuckLadder.nudge(reading.id, state, write, 'continue', undefined, launch, {
          sendId,
          endedAt: reading.endedAt!,
          confirm: authority.confirm,
        });
        if (pass.receipt === undefined || pass.act?.outcome === 'failed') throw new Error('ladder refused pick-up');
      } else {
        if (!(await authority.confirm())) throw new Error('pick-up admission refused');
        const receipt = await remedies.nudgeReceipt?.(reading.id, 'continue', sendId);
        if (receipt === undefined) throw new Error('nudge receipt unavailable');
      }
    },
    // A closed memory cut proves a host answered. Admissions read the ordinary gate; unknown remains fail-open.
    onlineNow: async () => !(await late.outage.offlineNow()),
    exclusive: async work => await late.loop.exclusive(async () => await work(() => !stopped())),
    after: (ms, action) => kernel.clock.after(milliseconds(ms), action),
    armed: () => !stopped(),
    nowMs,
  });

  // ONE timer, never overlapping: while the verdict has seen an outage begin and not end, the test again (it is what ends it).
  let ticking = false;
  const tick = async (): Promise<void> => {
    if (ticking || stopped()) return;
    ticking = true;
    try {
      if (connectivity.inOutage()) await connectivity.retest();
      // Bulk fleet/surface reads and probes never hold the sweep lane. Each admission takes it briefly, under a deadline.
      await pickup.batch();
      // One quiet item once an outage has lasted 30 minutes (`lib/outage-notice.ts`); a refusal is tried again at the next tick.
      await outageNotice.look();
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

import type { FerretId } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import { StateMachineMembers } from '../adapters/index.ts';
import { type DoneFactsDeps, doneFacts, doneFresh, doneLast } from '../done-check.ts';
import { DONE_CHECK_REF } from '../lib/done-check.ts';
import { askUnlessClaimed } from '../lib/over-guard.ts';
import { WardenDoneCheck } from '../lib/done-check-service.ts';
import { type WardenContext, type WardenBindings, WARDEN_DONE_TICK_SECONDS } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  kernel,
  ferrets,
  conversation,
  nowMs,
  remedies,
  stopIf,
  fleetNow,
  ladderHeld,
  boundedHold,
  currentConfig,
  host,
  late,
}: Pick<
  WardenContext,
  | 'kernel'
  | 'ferrets'
  | 'conversation'
  | 'nowMs'
  | 'remedies'
  | 'stopIf'
  | 'fleetNow'
  | 'ladderHeld'
  | 'boundedHold'
  | 'currentConfig'
  | 'host'
> & {
  readonly late: Pick<WardenBindings, 'wardenBoard' | 'service' | 'leadTeller' | 'loop' | 'outage' | 'stopLadder'>;
}) {
  // ── the done check: a ferret that finished and idles is asked once, then stopped by Ferrets' CONDITIONAL stop ──
  // Not a sweep step (`done-check.ts`): a rule over the task, the idle prompt and the owner's holds, with its own durable episodes.
  const doneReads: DoneFactsDeps = {
    ferrets, // its runner handle, independent of the sweep's queued launch counter
    conversation,
    focusTask: async ferret => await late.wardenBoard()?.focusCard(ferret),
    pulls: () => host.pulls?.(),
    // Asked again inside Ferrets' queue for the ferret, so it is bounded: an unreadable surface or a slow one is held.
    held: async ferret => await boundedHold(ladderHeld(ferret)),
  };
  const doneCheck = new WardenDoneCheck({
    config: async () => {
      const config = await currentConfig();
      return { enabled: config.enabled, mayNudge: config.mayActAlone.nudge, mayKill: config.mayActAlone.kill };
    },
    fresh: doneFresh({ rosterComplete: async () => (await ferrets.rosterComplete?.()) === true, fleet: fleetNow }),
    facts: doneFacts(doneReads),
    ...doneLast(doneReads),
    ask: async (ferret, message) => {
      // Only a question Mailbox says was DELIVERED starts the ten minutes: without a receipt nothing is typed.
      if (remedies.nudgeReceipt === undefined) throw new Error('delivery of the question cannot be confirmed');
      const claim = ferrets.claimTurnQuestion;
      // Never both with the over-without-done judge for the same idle: whoever claimed first asks, the other stays quiet.
      return await askUnlessClaimed(
        claim === undefined ? undefined : async () => await claim.call(ferrets, ferret as FerretId, 'warden'),
        async () => {
          const receipt = await remedies.nudgeReceipt?.(ferret, message);
          if (receipt === undefined) throw new Error('delivery of the question cannot be confirmed');
          return receipt;
        },
      );
    },
    stopIf: async (ferret, handle, reason, confirm) => await stopIf(ferret, handle, reason, confirm, 'finished'),
    offlineNow: async () => await late.outage.offlineNow(),
    lead: async request => {
      // Where the stop of this finished ferret has its open point, only the ladder speaks (its question says no answer is needed).
      if (
        request.cause.kind === 'finished' &&
        (await late.stopLadder?.hasLivePoint(`warden:finished:${request.sessionId}:`).catch(() => false)) === true
      )
        return 'already';
      return await late.leadTeller.tell(request);
    },
    memory: new StateMachineMembers(kernel.state, DONE_CHECK_REF),
    // The audit line is a read-modify-write of the sweep's own state file: it runs in the sweep's chain, never beside it.
    record: async action => await late.loop.exclusive(async () => await late.service.noteAct(action)),
    journal: { record: (type, data) => kernel.log.info(type, data) },
    nowMs,
  });

  return {
    bindings: {},
    lifecycleOrder: 4,
    arm: (stopped: () => boolean) => {
      // The done check: its own tick, one at a time, off with the Warden.
      let doneLooking = false;
      const lookForDone = async (): Promise<void> => {
        if (doneLooking || stopped()) return;
        doneLooking = true;
        try {
          await doneCheck.look();
        } finally {
          doneLooking = false;
        }
      };
      const stopDone = kernel.clock.every(milliseconds(WARDEN_DONE_TICK_SECONDS * 1000), () => void lookForDone());

      return { stopTick: stopDone };
    },
  };
}

export default {
  id: 'done-check',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;

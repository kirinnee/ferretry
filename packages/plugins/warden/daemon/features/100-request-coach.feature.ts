import { milliseconds } from '@ferretry/std';
import { StateMachineMembers } from '../adapters/index.ts';
import { ferretRequestCoachPorts, sayNowOrTakeBack } from '../request-coach.ts';
import { REQUEST_COACH_REF } from '../lib/request-coaching.ts';
import { WardenRequestCoach } from '../lib/request-coach.ts';
import { type WardenContext, type WardenBindings, scalars, WARDEN_COACH_TICK_SECONDS } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  kernel,
  conversation,
  asks,
  nowMs,
  remedies,
  fleetNow,
  ladderHeld,
  currentConfig,
  late,
}: Pick<
  WardenContext,
  'kernel' | 'conversation' | 'asks' | 'nowMs' | 'remedies' | 'fleetNow' | 'ladderHeld' | 'currentConfig'
> & { readonly late: Pick<WardenBindings, 'investigationsHeld' | 'service' | 'outage'> }) {
  // ── request coaching: a ferret that ended its turn on a question to the owner, with no Request open, is told once to raise one ──
  // Not a flag and not a sweep step: its own look on its own tick (`lib/request-coach.ts`). It types nothing at a ferret someone holds.
  const requestCoach = new WardenRequestCoach(
    ferretRequestCoachPorts(
      {
        offlineNow: async () => (await late.outage?.offlineNow()) ?? false,
        agendaOn: () => kernel.plugins.inventory().some(plugin => plugin.id === 'agenda' && plugin.on),
        asks,
        conversation,
        fleet: fleetNow,
        allowed: async () => {
          // Optional work: it waits while the machine is overloaded, and the ferret is looked at again when that is over.
          if (late.investigationsHeld()) return false;
          const current = await currentConfig();
          return current.enabled && current.mayActAlone.nudge;
        },
        ownerHold: ladderHeld,
        nudge: async (sessionId, message) => {
          if ((await late.outage?.offlineNow().catch(() => false)) === true) return 'offline';
          return await sayNowOrTakeBack(remedies.nudgeReceipt, conversation, sessionId, message);
        },
      },
      {
        memory: new StateMachineMembers(kernel.state, REQUEST_COACH_REF),
        record: (type, data) => kernel.log.info(type, scalars(data)),
        nowMs,
      },
    ),
  );

  return {
    bindings: {},
    lifecycleOrder: 5,
    arm: (stopped: () => boolean) => {
      // The coach look: its own tick, one at a time, off with the Warden.
      let coaching = false;
      const lookToCoach = async (): Promise<void> => {
        if (coaching || stopped()) return;
        coaching = true;
        try {
          await requestCoach.look();
        } catch (error) {
          kernel.log.warn('warden: a request coach look failed', { error: String(error) });
        } finally {
          coaching = false;
        }
      };
      const stopCoach = kernel.clock.every(milliseconds(WARDEN_COACH_TICK_SECONDS * 1000), () => void lookToCoach());

      return { stopTick: stopCoach };
    },
  };
}

export default {
  id: 'request-coach',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;

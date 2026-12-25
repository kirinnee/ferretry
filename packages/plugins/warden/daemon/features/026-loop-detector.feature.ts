import type { FerretId } from '@ferretry/core-ferrets/contract';
import { milliseconds } from '@ferretry/std';
import { livenessTargets } from '../fleet.ts';
import { LoopReadGuard } from '../adapters/loop-read-guard.ts';
import { WardenLoopDetector } from '../lib/loop-detector-service.ts';
import type { WardenFeature } from './types.ts';

/** This detector looks every 30 s, whatever other watchers do: a read is 200 events per Claude ferret, taken under the Warden's shared lock. */
const LOOP_LOOK_SECONDS = 30;

export default {
  id: 'loop-detector',
  register: ({
    kernel,
    conversation,
    fleetNow,
    ladderHeld,
    boundedHold,
    late,
    nowMs,
    ferrets,
    launchKey,
    launches,
  }) => ({
    lifecycleOrder: 1,
    arm: stopped => {
      let judgmentLaunches = 0;
      // One read per ferret, and only while its conversation moved (`adapters/loop-read-guard.ts`).
      const guard = new LoopReadGuard({ conversation, liveness: late.liveness, nowMs });
      // Construct after the shared state and durable lead outbox are registered.
      const detector = new WardenLoopDetector({
        state: late.stuckPorts.state,
        lead: request => late.leadTeller.tell(request),
        config: () => late.stuckPorts.config.read(),
        targets: async () => {
          const fleet = await fleetNow();
          return await Promise.all(
            livenessTargets(fleet).map(async target => ({
              ...target,
              launch: await launchKey(target.id),
              harness: (await ferrets.get(target.id as FerretId))?.harness,
              turnId: await conversation.currentTurn(target.id as FerretId),
              turnStartedAt: fleet.find(session => session.config.id === target.id)?.state.turnStateAt,
            })),
          );
        },
        protected: async id =>
          !late.monitorOn() ||
          kernel.loop?.machineHold?.().shedOptional === true ||
          late.liveness.inGrace(id) ||
          (await boundedHold(ladderHeld(id))) !== undefined,
        same: async target =>
          (await launchKey(target.id)) === target.launch &&
          (await conversation.currentTurn(target.id as FerretId)) === target.turnId &&
          judgmentLaunches === launches.announcements,
        read: guard.read,
        nowMs,
      });
      let looking = false;
      const check = async () => {
        if (looking || stopped()) return;
        looking = true;
        try {
          await late.loop.exclusive(async () => {
            judgmentLaunches = launches.announcements;
            await detector.tick();
          });
        } catch (error) {
          kernel.log.warn('warden: a loop check could not be completed', { error: String(error) });
        } finally {
          looking = false;
        }
      };
      const stopTick = kernel.clock.every(milliseconds(LOOP_LOOK_SECONDS * 1000), () => void check());
      return { stopTick };
    },
  }),
} satisfies WardenFeature;

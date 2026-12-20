import { milliseconds } from '@ferretry/std';
import { livenessTargets } from '../fleet.ts';
import { readToolLoop } from '../adapters/loop-transcript.ts';
import { WardenLoopDetector } from '../lib/loop-detector-service.ts';
import { stopwatch, WARDEN_LIVENESS_TICK_SECONDS } from './shared.ts';
import type { WardenFeature } from './types.ts';

export default {
  id: 'loop-detector',
  register: ({ kernel, conversation, fleetNow, ladderHeld, boundedHold, late, nowMs, host, launchKey }) => ({
    lifecycleOrder: 1,
    arm: stopped => {
      // Construct after all features registered, so the existing ladder and sweep chain are present.
      const detector = new WardenLoopDetector({
        state: late.stuckPorts.state,
        ladder: late.stuckLadder,
        config: () => late.stuckPorts.config.read(),
        targets: async () => {
          const fleet = await fleetNow();
          return await Promise.all(
            livenessTargets(fleet).map(async target => ({
              ...target,
              launch: await launchKey(target.id),
              turnStartedAt: fleet.find(session => session.config.id === target.id)?.state.turnStateAt,
            })),
          );
        },
        protected: async id =>
          !late.monitorOn() ||
          kernel.loop?.machineHold?.().shedOptional === true ||
          late.liveness.inGrace(id) ||
          (await boundedHold(ladderHeld(id))) !== undefined,
        read: async (target, after, expected) =>
          await readToolLoop(conversation, target.id, Date.parse(target.turnStartedAt ?? ''), nowMs(), after, expected),
        mask: async text => await late.stuckPorts.redactor.batch(async scope => await scope.text(text)),
        nowMs,
        monotonicMs: () => (host.monotonicMs ?? stopwatch.monotonicMs)(),
      });
      let looking = false;
      const check = async () => {
        if (looking || stopped()) return;
        looking = true;
        try {
          await late.loop.exclusive(async () => await detector.tick());
        } catch (error) {
          kernel.log.warn('warden: a loop check could not be completed', { error: String(error) });
        } finally {
          looking = false;
        }
      };
      const stopTick = kernel.clock.every(milliseconds(WARDEN_LIVENESS_TICK_SECONDS * 1000), () => void check());
      return { stopTick };
    },
  }),
} satisfies WardenFeature;

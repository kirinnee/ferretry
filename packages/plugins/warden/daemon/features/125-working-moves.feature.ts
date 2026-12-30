import { milliseconds } from '@ferretry/std';
import { ferretAtBreak } from '../step-break.ts';
import { anyLoginUsed, WORKING_ROUND_EVERY_MS, WorkingMoves } from '../lib/auto-move-working.ts';
import { scalars, type WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** A working ferret leaves its login before the limit, at a break between two steps (`auto-move-working.ts`). */
export default {
  id: 'working-moves',
  register: ({ host, kernel, conversation, fleetNow, currentConfig, nowMs, late }: WardenContext) => {
    const moves = new WorkingMoves({
      config: currentConfig,
      fleet: fleetNow,
      anyLoginAt: async percent => anyLoginUsed((await host.logins?.()?.list())?.logins ?? [], percent, nowMs()),
      facts: async () => await late.facts.facts(),
      atBreak: async sessionId => await ferretAtBreak(conversation, sessionId),
      begin: async () => await late.service.beginWorkingRound(),
      tryMove: async (subject, config) => await late.service.moveWorking(subject, config),
      nowMs,
      sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
      record: (type, data) => kernel.log.info(type, scalars(data)),
    });
    return {
      lifecycleOrder: 6,
      arm: (stopped: () => boolean) => ({
        stopTick: kernel.clock.every(milliseconds(WORKING_ROUND_EVERY_MS), () => {
          if (!stopped()) void moves.round();
        }),
      }),
    };
  },
} satisfies WardenFeature;

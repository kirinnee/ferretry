import { hours } from '@ferretry/std';
import { WardenDiskGuard } from '../lib/disk-guard.ts';
import type { WardenFeature } from './types.ts';

export default {
  id: 'disk-guard',
  register: ({ kernel, ferrets, host, currentConfig, late, ladderHeld, boundedHold, nowMs }) => {
    const guard = new WardenDiskGuard({
      ferrets,
      tidy: () => host.tidy?.(),
      nowMs,
      enabled: async () => {
        const config = await currentConfig();
        return config.enabled && config.mayActAlone.closeLeftovers;
      },
      kept: async () => new Set((await late.service.status()).blessings.map(blessing => blessing.sessionId)),
      held: async id => (await boundedHold(ladderHeld(id))) !== undefined,
      record: (folder, result) => kernel.log.info('warden.work_folder', { folder, ...result }),
    });
    return {
      lifecycleOrder: 8,
      arm: stopped => ({
        stopTick: kernel.clock.every(hours(1), () => {
          void guard.look(stopped).catch(() => kernel.log.warn('warden.disk_guard_unreadable', {}));
        }),
      }),
    };
  },
} satisfies WardenFeature;

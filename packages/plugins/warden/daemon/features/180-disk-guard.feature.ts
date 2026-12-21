import { hours } from '@ferretry/std';
import { WardenDiskGuard } from '../lib/disk-guard.ts';
import type { WardenFeature } from './types.ts';

export default {
  id: 'disk-guard',
  register: ({ kernel, ferrets, host, currentConfig, late }) => {
    const guard = new WardenDiskGuard({
      ferrets,
      tidy: () => host.tidy?.(),
      enabled: async () => {
        const config = await currentConfig();
        return config.enabled && config.mayActAlone.cleanUpWorktrees;
      },
      kept: async () => await late.service.blessedOwners(),
      record: (folder, result) => kernel.log.info('warden.work_folder', { folder, ...result }),
    });
    return {
      lifecycleOrder: 8,
      arm: stopped => ({
        stopTick: kernel.clock.every(hours(1), () => {
          void guard.look(stopped).catch(() => kernel.log.warn('warden.disk_guard_unreadable', {}));
        }),
        drain: async () => await guard.drain(),
      }),
    };
  },
} satisfies WardenFeature;

import { hours } from '@ferretry/std';
import { effectiveWardenConfig, WARDEN_CONFIG, type WardenFile } from '../../contract/index.ts';
import { parseStoredWardenConfig } from '../lib/config.ts';
import type { WardenConfig } from '../lib/index.ts';
import { WardenDiskGuard } from '../lib/disk-guard.ts';
import type { WardenFeature } from './types.ts';

export default {
  id: 'disk-guard',
  register: ({ kernel, ferrets, host, currentConfig, late }) => {
    const cleans = (config: WardenConfig) => config.enabled && config.mayActAlone.cleanUpWorktrees;
    // Read before every delete, so the version in effect is parsed once and not per file.
    let held: { readonly file: WardenFile; readonly cleans: boolean } | undefined;
    const enabledNow = () => {
      const file = (kernel.config.file(WARDEN_CONFIG) ?? {}) as WardenFile;
      if (held?.file !== file)
        held = { file, cleans: cleans(parseStoredWardenConfig(effectiveWardenConfig(file)).config) };
      return held.cleans;
    };
    const guard = new WardenDiskGuard({
      ferrets,
      tidy: () => host.tidy?.(),
      enabled: async () => cleans(await currentConfig()),
      enabledNow,
      blessingRevision: () => late.service.blessingRevision(),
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

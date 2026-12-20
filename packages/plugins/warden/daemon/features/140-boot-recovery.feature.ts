import { parseStoredWardenConfig } from '../lib/config.ts';
import type { WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';
import type { WardenApi } from '../subsystem-types.ts';

function register({
  nowIso,
  configStore,
  bootRecovery,
  bootId,
}: Pick<WardenContext, 'nowIso' | 'configStore' | 'bootRecovery' | 'bootId'>) {
  const port: Partial<WardenApi> = {
    takeBootRecovery: async input => {
      const allowed = configStore.read().then(stored => {
        const { config } = parseStoredWardenConfig(stored);
        return config.enabled && config.revive.enabled && config.mayActAlone.resume;
      });
      return await bootRecovery.take(input, allowed, nowIso(), bootId());
    },
  };
  return { bindings: {}, port };
}

export default {
  id: 'boot-recovery',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;

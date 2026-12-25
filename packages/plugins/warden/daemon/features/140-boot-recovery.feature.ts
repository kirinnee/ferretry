import { parseStoredWardenConfig } from '../lib/config.ts';
import type { WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';
import type { WardenApi } from '../subsystem-types.ts';

function register({
  nowIso,
  configStore,
  bootRecovery,
  bootId,
  late,
}: Pick<WardenContext, 'nowIso' | 'configStore' | 'bootRecovery' | 'bootId' | 'late'>) {
  const port: Partial<WardenApi> = {
    takeBootRecovery: async input => {
      const allowed = configStore.read().then(stored => {
        const { config } = parseStoredWardenConfig(stored);
        return config.enabled && config.revive.enabled && config.mayActAlone.resume;
      });
      const decision = await bootRecovery.take(input, allowed, nowIso(), bootId());
      // Core hands a ferret the restart ended over AFTER the loop's arming sweep has looked, so without a nudge it waits a whole
      // interval. The loop's own trigger is coalesced and serial, ignored before the loop is armed (arming sweeps at once), and a
      // take the Warden declined (`allow: true`) asks for nothing.
      if (!decision.allow) (late as Partial<typeof late>).loop?.trigger();
      return decision;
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

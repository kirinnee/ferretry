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
      // interval, and it hands them over ONE BY ONE: the loop's boot door looks 3 s after the LAST of them (at most 15 s after the
      // first) and does not use the 60 s gap between event sweeps. It is ignored before the loop is armed (arming sweeps at once),
      // and a take the Warden declined (`allow: true`) asks for nothing.
      if (!decision.allow) (late as Partial<typeof late>).loop?.triggerAfterBoot();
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

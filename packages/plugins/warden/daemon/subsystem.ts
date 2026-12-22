import { composeFeatures } from '@ferretry/kernel/manifest';
import features from './generated/features.ts';
import { createWardenShared } from './features/shared.ts';
import type { WardenArmed, WardenContribution } from './features/types.ts';
import type { WardenApi, WardenHost } from './subsystem-types.ts';
export type { WardenHost, WardenSubsystem, WardenDialogs } from './subsystem-types.ts';
export { stopwatch, WARDEN_LIVENESS_TICK_SECONDS } from './features/shared.ts';

/** Build shared guards once, then register feature wiring in its original construction order. */
export function createWardenSubsystem(host: WardenHost): WardenApi {
  const context = createWardenShared(host);
  const registered: (WardenContribution & { readonly id: string })[] = features.map(feature => ({
    id: feature.id,
    ...feature.register(context),
  }));
  const { port } = composeFeatures<typeof context, WardenApi>(
    'warden',
    registered.map(feature => ({ id: feature.id, register: () => feature })),
    context,
  );
  return {
    ...port,
    arm: () => {
      let stopped = false;
      const armed: WardenArmed[] = registered
        .slice()
        .sort((a, b) => (a.lifecycleOrder ?? 0) - (b.lifecycleOrder ?? 0))
        .map(feature => feature.arm?.(() => stopped) ?? { stop: feature.stop });
      return async () => {
        stopped = true;
        for (const { stopTick } of armed) stopTick?.();
        for (const { stop } of armed) stop?.();
        // Nothing new starts now; an act already handed to another plugin is allowed to finish before teardown goes on.
        await Promise.all(armed.map(({ drain }) => drain?.()));
      };
    },
  } as WardenApi;
}

import { milliseconds } from '@ferretry/std';
import { SweepWatch } from '../lib/sweep-watch.ts';
import { scalars, stopwatch, type WardenBindings, type WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** How often the watch looks: well inside the two minutes it waits. */
const SWEEP_WATCH_SECONDS = 15;

function register({
  host,
  kernel,
  fence,
  machineNotices,
  late,
}: Pick<WardenContext, 'host' | 'kernel' | 'fence' | 'machineNotices'> & {
  readonly late: Pick<WardenBindings, 'loop'>;
}) {
  const monotonicMs = host.monotonicMs ?? stopwatch.monotonicMs;
  const watch = new SweepWatch({
    stuck: quietMs => fence.stuck(quietMs),
    revoke: runs => fence.revoke(runs),
    waiting: () => fence.waiting(),
    finished: () => fence.finished(),
    restart: () => late.loop.restart(),
    notices: machineNotices,
    monotonicMs,
    journal: (type, data) => kernel.log.warn(type, scalars(data)),
  });

  return {
    bindings: {},
    lifecycleOrder: 96,
    arm: (stopped: () => boolean) => ({
      stopTick: kernel.clock.every(milliseconds(SWEEP_WATCH_SECONDS * 1000), () => {
        if (!stopped()) void watch.look().catch(() => undefined);
      }),
    }),
  };
}

export default {
  id: 'sweep-watch',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;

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
  let isStopped: () => boolean = () => true;
  const watch = new SweepWatch({
    stuck: quietMs => fence.stuck(quietMs),
    revoke: runs => fence.revoke(runs),
    waiting: () => fence.waiting(),
    finished: () => fence.finished(),
    restart: () => late.loop.restart(),
    notices: machineNotices,
    armed: () => !isStopped(),
    monotonicMs,
    journal: (type, data) => kernel.log.warn(type, scalars(data)),
  });

  return {
    bindings: {},
    lifecycleOrder: 96,
    arm: (stopped: () => boolean) => {
      isStopped = stopped;
      // One look at a time: a tick that finds the last one still running is skipped. A look under way when the feature is
      // disarmed finishes by itself and acts and writes nothing new (the watch asks `armed` before each act).
      let looking = false;
      return {
        stopTick: kernel.clock.every(milliseconds(SWEEP_WATCH_SECONDS * 1000), () => {
          if (stopped() || looking) return;
          looking = true;
          void watch
            .look()
            .catch(() => undefined)
            .finally(() => {
              looking = false;
            });
        }),
      };
    },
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

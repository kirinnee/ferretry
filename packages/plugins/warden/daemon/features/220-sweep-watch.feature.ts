import { milliseconds } from '@ferretry/std';
import { SweepWatch } from '../lib/sweep-watch.ts';
import { scalars, type WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** How often the watch looks: well inside the five quiet minutes it waits. */
const SWEEP_WATCH_SECONDS = 15;

function register({ kernel, pulse, machineNotices }: Pick<WardenContext, 'kernel' | 'pulse' | 'machineNotices'>) {
  let isStopped: () => boolean = () => true;
  const watch = new SweepWatch({
    pulse,
    notices: machineNotices,
    armed: () => !isStopped(),
    nowMs: () => kernel.clock.nowMs(),
    after: (ms, action) => kernel.clock.after(milliseconds(ms), action),
    journal: (type, data) => kernel.log.warn(type, scalars(data)),
  });

  return {
    bindings: {},
    lifecycleOrder: 96,
    arm: (stopped: () => boolean) => {
      isStopped = stopped;
      // One look at a time: a tick that finds the last one still running is skipped. The look only reads and, at most, writes the
      // one notice (bounded by its own short timeout), so it can never hold a tick for long.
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

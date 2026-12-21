import { milliseconds } from '@ferretry/std';
import { MemoryBackedListedNotices, StateListedNotices } from '../adapters/index.ts';
import { SweepSilence, type SelfWatchRead } from '../lib/sweep-silence.ts';
import { scalars, type WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** How often the silence watch looks: the same pace as the stuck-sweep watch, well inside the two minutes it adds to a cadence. */
const SWEEP_SILENCE_SECONDS = 15;

function register({ kernel, pulse, agenda, late }: Pick<WardenContext, 'kernel' | 'pulse' | 'agenda' | 'late'>) {
  let isStopped: () => boolean = () => true;
  const watch = new SweepSilence({
    pulse,
    // Its own notices (not the shared ones): they must reach Asks even when the Warden state file is damaged, which is why sweeps fail.
    notices: agenda.machineNotices(new MemoryBackedListedNotices(new StateListedNotices(kernel.state))),
    configuredCadenceMs: async () => await late.service.intervalMs(),
    blockedMs: () => kernel.loop?.blockedMs?.() ?? 0,
    holdIsDelay: () => kernel.loop?.machineHold?.().reason === 'delay',
    armed: () => !isStopped(),
    nowMs: () => kernel.clock.nowMs(),
    after: (ms, action) => kernel.clock.after(milliseconds(ms), action),
    journal: (type, data) => kernel.log.warn(type, scalars(data)),
  });

  return {
    bindings: { selfWatch: watch },
    lifecycleOrder: 97,
    port: { selfWatch: async (): Promise<SelfWatchRead> => await watch.read() },
    arm: (stopped: () => boolean) => {
      isStopped = stopped;
      // One look at a time, like the stuck-sweep watch: a tick that finds the last one still running is skipped.
      let looking = false;
      return {
        stopTick: kernel.clock.every(milliseconds(SWEEP_SILENCE_SECONDS * 1000), () => {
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
  id: 'sweep-silence',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;

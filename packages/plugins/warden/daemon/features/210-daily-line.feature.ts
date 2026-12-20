import { milliseconds } from '@ferretry/std';
import { StateListedNotices, StateOutageStore, StateWardenStateStore } from '../adapters/index.ts';
import { DailyLineService } from '../lib/daily-line-service.ts';
import { parseWardenRuntimeState } from '../lib/state.ts';
import type { WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** How often the day is checked: the line is said by the first check after the local day rolled over. */
const DAILY_LINE_CHECK_MINUTES = 10;

function register({ kernel, nowMs, machineNotices }: Pick<WardenContext, 'kernel' | 'nowMs' | 'machineNotices'>) {
  const state = new StateWardenStateStore(kernel.state);
  const outages = new StateOutageStore(kernel.state);
  const listed = new StateListedNotices(kernel.state);

  const service = new DailyLineService({
    nowMs,
    actions: async () => parseWardenRuntimeState(await state.read()).actions ?? [],
    outages: async () => await outages.read(),
    listed,
    notices: machineNotices,
  });

  return {
    bindings: {},
    lifecycleOrder: 97,
    arm: (stopped: () => boolean) => ({
      stopTick: kernel.clock.every(milliseconds(DAILY_LINE_CHECK_MINUTES * 60_000), () => {
        if (!stopped()) void service.say().catch(() => undefined);
      }),
    }),
  };
}

export default {
  id: 'daily-line',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;

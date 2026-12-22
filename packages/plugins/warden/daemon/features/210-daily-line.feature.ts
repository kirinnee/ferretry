import { milliseconds } from '@ferretry/std';
import { StateOutageStore, StateWardenStateStore } from '../adapters/index.ts';
import { weeklyReadings } from '../lib/daily-line.ts';
import type { FleetCredentialView } from '../lib/foreign-pack.ts';
import { DailyLineService } from '../lib/daily-line-service.ts';
import { parseWardenRuntimeState } from '../lib/state.ts';
import type { WardenContext } from './shared.ts';
import type { WardenFeature } from './types.ts';

/** How often the day is checked: the line is said by the first check after the local day rolled over. */
const DAILY_LINE_CHECK_MINUTES = 10;

function register({ kernel, nowMs, agenda, host }: Pick<WardenContext, 'kernel' | 'nowMs' | 'agenda' | 'host'>) {
  const state = new StateWardenStateStore(kernel.state);
  const outages = new StateOutageStore(kernel.state);
  let isStopped: () => boolean = () => true;

  const service = new DailyLineService({
    nowMs,
    actions: async () => parseWardenRuntimeState(await state.read()).actions ?? [],
    outages: async () => await outages.read(),
    // A Logins that is off or cannot answer names no login (the service treats a failed read as none).
    weekly: async () =>
      weeklyReadings(((await host.logins?.()?.list())?.logins ?? []) as readonly FleetCredentialView[]),
    notices: agenda,
    armed: () => !isStopped(),
  });

  return {
    bindings: {},
    lifecycleOrder: 97,
    arm: (stopped: () => boolean) => {
      isStopped = stopped;
      // One poll at a time: a tick that finds the last one still running is skipped. A poll under way when the feature is
      // disarmed finishes by itself and writes nothing new (the service asks `armed` right before its one write).
      let polling = false;
      return {
        stopTick: kernel.clock.every(milliseconds(DAILY_LINE_CHECK_MINUTES * 60_000), () => {
          if (stopped() || polling) return;
          polling = true;
          void service
            .say()
            .catch(() => undefined)
            .finally(() => {
              polling = false;
            });
        }),
      };
    },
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

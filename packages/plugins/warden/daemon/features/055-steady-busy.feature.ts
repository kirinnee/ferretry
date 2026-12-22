import { milliseconds } from '@ferretry/std';
import { WardenSteadyBusy } from '../lib/steady-busy.ts';
import { type WardenContext, scalars, STEADY_BUSY_TICK_SECONDS } from './shared.ts';
import type { WardenFeature } from './types.ts';
import type { WardenApi } from '../subsystem-types.ts';

function register({ host, kernel, ferrets }: Pick<WardenContext, 'host' | 'kernel' | 'ferrets'>) {
  // ── the busy set (piece 13, Steady reads): which logins a working ferret signs in with, told to Usage on a tick ────
  // Usage's steady-read job reads a busy login every 15 s and an idle one hourly. Warden only says which are busy, and
  // says it on its own tick (and once at startup), not when a move happens to read the facts: a login that starts working
  // must not wait for the next move to leave the hourly cadence.
  const busy = (stopped: () => boolean) =>
    new WardenSteadyBusy({
      catalog: async () => await host.runtimes?.()?.catalog(),
      logins: async () =>
        (await host.logins?.()?.list())?.logins
          .map(login => (login as { readonly id?: unknown }).id)
          .filter((id): id is string => typeof id === 'string'),
      working: async () =>
        (await ferrets.list({ live: true }))
          .filter(ferret => ferret.state === 'working')
          .map(ferret => ferret.runtime ?? ferret.harness),
      send: async request => {
        const usage = host.usage();
        if (usage?.readings === undefined) return false;
        await usage.readings(request);
        return true;
      },
      stopped,
      journal: (type, data) => kernel.log.warn(type, scalars(data)),
    });
  const port: Partial<WardenApi> = {};
  return {
    port,
    lifecycleOrder: 2,
    arm: (stopped: () => boolean) => {
      const publisher = busy(stopped);
      void publisher.tick();
      return {
        stopTick: kernel.clock.every(milliseconds(STEADY_BUSY_TICK_SECONDS * 1000), () => void publisher.tick()),
      };
    },
  };
}

export default {
  id: 'steady-busy',
  register,
} satisfies WardenFeature;

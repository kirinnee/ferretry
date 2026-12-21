import { milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { WardenStopCheck } from '../lib/stop-check.ts';
import { type WardenContext, type WardenBindings, scalars, STOP_CHECK_TICK_SECONDS } from './shared.ts';
import type { WardenFeature } from './types.ts';
import type { WardenApi } from '../subsystem-types.ts';

function register({
  kernel,
  ferrets,
  nowMs,
  stopIf,
  endSurvivor,
  ladderHeld,
  paneHeld,
  boundedHold,
  currentConfig,
  late,
}: Pick<
  WardenContext,
  | 'kernel'
  | 'ferrets'
  | 'nowMs'
  | 'stopIf'
  | 'endSurvivor'
  | 'ladderHeld'
  | 'paneHeld'
  | 'boundedHold'
  | 'currentConfig'
> & {
  readonly late: Pick<WardenBindings, 'service' | 'liveness' | 'leadTeller' | 'loop'>;
}) {
  const stopCheck = new WardenStopCheck({
    allowed: async () => {
      const config = await currentConfig();
      return config.enabled && config.mayActAlone.kill;
    },
    look: async ferret => {
      const found = await ferrets.get(ferret as FerretId).catch(() => 'unreadable' as const);
      if (found === 'unreadable') return 'unknown';
      return found === undefined || found.state === 'stopped' ? 'ended' : 'live';
    },
    launchedSince: (ferret, ms) => late.liveness.launchedSince(ferret, ms),
    // Asked again inside Ferrets' queue for the ferret, so it is bounded: an unreadable surface or a slow one is held.
    // Every surface but the ferret's own pane; that one is the check's LAST read (`paneHeld`).
    held: async (ferret, stopped, launch) => await boundedHold(ladderHeld(ferret, stopped, launch, false)),
    paneHeld: async (ferret, stopped, launch) => await boundedHold(paneHeld(ferret, stopped, launch)),
    // Read-only: Ferrets proves the pane alive for THIS ferret and asks the confirm below, which always says no, so nothing is
    // ever stopped. A confirm that was asked is the proof of life; `gone` is the runner's PROOF of absence; anything else
    // (the ferret is live again, the read was unreadable) proves nothing, and a runner that cannot answer rejects.
    paneAlive: async (ferret, launch) => {
      let proved = false;
      const outcome = await endSurvivor(ferret, launch, 'read-only look: nothing is stopped', async () => {
        proved = true;
        return false;
      });
      if (proved) return true;
      return outcome === 'gone' ? false : undefined;
    },
    endSurvivor: async (ferret, launch, reason, confirm, beforeKill) =>
      await endSurvivor(ferret, launch, reason, confirm, beforeKill),
    stopIf: async (ferret, launch, reason, confirm) => await stopIf(ferret, launch, reason, confirm),
    lead: async request => await late.leadTeller.tell(request),
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs,
  });
  const port: Partial<WardenApi> = {
    stopping: (ferret, intent, launch) => stopCheck.stopping(ferret, intent, launch),
  };
  return {
    bindings: { stopCheck },
    port,
    lifecycleOrder: 2,
    arm: (stopped: () => boolean) => {
      // The stop check's own tick: one at a time, inside the sweep chain so it never runs beside another Warden act.
      let checkingStops = false;
      const checkStops = async (): Promise<void> => {
        if (checkingStops || stopped() || stopCheck.watching === 0) return;
        checkingStops = true;
        try {
          await late.loop.exclusive(async () => await stopCheck.check());
        } catch (error) {
          kernel.log.warn('warden: a stop check failed', { error: String(error) });
        } finally {
          checkingStops = false;
        }
      };
      const stopChecking = kernel.clock.every(milliseconds(STOP_CHECK_TICK_SECONDS * 1000), () => void checkStops());

      return { stopTick: stopChecking };
    },
  };
}

export default {
  id: 'stop-check',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;

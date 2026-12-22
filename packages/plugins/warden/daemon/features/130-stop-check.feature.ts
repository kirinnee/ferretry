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
  terminals,
  ladderHeld,
  boundedHold,
  currentConfig,
  late,
}: Pick<
  WardenContext,
  'kernel' | 'ferrets' | 'nowMs' | 'stopIf' | 'terminals' | 'ladderHeld' | 'boundedHold' | 'currentConfig'
> & {
  readonly late: Pick<WardenBindings, 'service' | 'liveness' | 'leadTeller' | 'loop' | 'outage'>;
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
    // Terminals' read-only look at the pane the attach proof names: a readable screen, or a tool command under it.
    // Nothing proved (no Terminals, a pane that could not be read) is nothing: it never reads as a survivor.
    survivor: async ferret => {
      const sample = await terminals()
        ?.liveness(ferret as FerretId)
        .catch(() => undefined);
      if (sample?.subprocessAlive === true) return 'a command is still running under its pane';
      return sample?.paneHash !== undefined || sample?.pane !== undefined ? 'its pane is still open' : undefined;
    },
    launchedSince: (ferret, ms) => late.liveness.launchedSince(ferret, ms),
    // Asked again inside Ferrets' queue for the ferret, so it is bounded: an unreadable surface or a slow one is held.
    held: async ferret => await boundedHold(ladderHeld(ferret)),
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
          // Asked INSIDE the serialized section, right before the follow-up: while the internet is down it is neither looked at nor spent.
          await late.loop.exclusive(async () => {
            if (stopped() || (await late.outage.offlineNow())) return;
            await stopCheck.check();
          });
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

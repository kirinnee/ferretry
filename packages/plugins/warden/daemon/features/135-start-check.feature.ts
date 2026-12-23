import { milliseconds } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { START_TICK_MS, startsOnItsOwn, WardenStartCheck } from '../lib/start-check.ts';
import { type WardenContext, type WardenBindings, scalars } from './shared.ts';
import type { WardenFeature } from './types.ts';

function register({
  kernel,
  ferrets,
  nowMs,
  currentConfig,
  late,
}: Pick<WardenContext, 'kernel' | 'ferrets' | 'nowMs' | 'currentConfig'> & {
  readonly late: Pick<WardenBindings, 'leadTeller'>;
}) {
  // ── the started check (piece 24): a ferret still `starting` after a normal start is told to its lead, once ────────
  const startCheck = new WardenStartCheck({
    enabled: async () => (await currentConfig()).enabled,
    starting: async () => {
      try {
        return (await ferrets.list({ live: true }))
          .filter(startsOnItsOwn)
          .map(ferret => ({ id: ferret.id, name: ferret.name, stateAt: ferret.stateAt }));
      } catch {
        return undefined;
      }
    },
    stillStarting: async (id, stateAt) => {
      const found = await ferrets.get(id as FerretId).catch(() => undefined);
      return found !== undefined && startsOnItsOwn(found) && found.stateAt === stateAt;
    },
    lead: async request => await late.leadTeller.tell(request),
    journal: { record: (type, data) => kernel.log.info(type, scalars(data)) },
    nowMs,
  });
  return {
    lifecycleOrder: 4,
    arm: (stopped: () => boolean) => {
      // Its own tick, one look at a time, off with the Warden. It acts on nothing: it only tells a lead.
      let looking = false;
      const look = async (): Promise<void> => {
        if (looking || stopped()) return;
        looking = true;
        try {
          await startCheck.look();
        } catch (error) {
          kernel.log.warn('warden: a start check failed', { error: String(error) });
        } finally {
          looking = false;
        }
      };
      return { stopTick: kernel.clock.every(milliseconds(START_TICK_MS), () => void look()) };
    },
  };
}

export default {
  id: 'start-check',
  register,
} satisfies WardenFeature;

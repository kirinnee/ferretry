import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { AnalyticsPricingRate } from '../../../contract/index.ts';
import { commandCostOf } from '../context/command-cost.ts';
import type { FoldReads } from '../context/fold-reads.ts';
import { SPEND_LIMITS } from '../context/session-spend.ts';
import type { CommandCostRead, CommandCostSource } from './command-costs.ts';
import { analyticsPricingCatalogFingerprint } from './store.ts';

/**
 * The reader of one session for the filler: the SAME {@link FoldReads} the Context page uses, with its cache and the bite the
 * background reader of session spend takes ({@link SPEND_LIMITS}), so a transcript is never read a second time for this. The
 * figures and Context's own sentences for a floor stay inside `commandCostOf`; here a read is only classified: whole, cut by a
 * limit and to be continued, unable to go on, or unreadable.
 */
export function foldCommandSource(
  reads: Pick<FoldReads, 'read' | 'forget'>,
  rates: () => Promise<readonly AnalyticsPricingRate[]>,
  nowMs: () => number,
): CommandCostSource {
  let held: readonly AnalyticsPricingRate[] | undefined;
  return {
    prepare: async () => {
      try {
        held = await rates();
        return { pricing: analyticsPricingCatalogFingerprint(held) };
      } catch {
        return undefined;
      }
    },
    read: async (session): Promise<CommandCostRead> => {
      const catalog = held ?? (await rates());
      const budget = { bytes: SPEND_LIMITS.passBytes, deadline: nowMs() + SPEND_LIMITS.passMs };
      const read = await reads.read(session as FerretId, catalog, false, budget);
      if (read.status === 'unreadable') return { kind: 'unreadable' };
      // A LIMIT is never an answer, stalled or not: the time may have run out before the first page (a busy machine, a laptop that
      // slept). The reader then holds a 60 s pause that would turn the next bite into a hard stop, so it is cleared.
      if (read.limited) {
        if (read.stalled === true) reads.forget(session);
        return { kind: 'cut', stalled: read.stalled === true, cost: commandCostOf(read.fold) };
      }
      const cost = commandCostOf(read.fold);
      // Finished with: its fold is dropped, so the few the filler keeps are the ones still being read.
      reads.forget(session);
      return read.stalled === true ? { kind: 'stuck', cost } : { kind: 'whole', cost };
    },
  };
}

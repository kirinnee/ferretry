import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { AnalyticsPricingRate } from '../../../contract/index.ts';
import { commandCostOf } from '../context/command-cost.ts';
import type { FoldReads } from '../context/fold-reads.ts';
import { SPEND_LIMITS } from '../context/session-spend.ts';
import type { CommandCostRead, CommandCostSource } from './command-costs.ts';

/**
 * The reader of one session for the filler: the SAME {@link FoldReads} the Context page uses, with its cache and the bite the
 * background reader of session spend takes ({@link SPEND_LIMITS}), so a transcript is never read a second time for this. The
 * figures and Context's own sentences for a floor stay inside `commandCostOf`; here a read is only classified: whole, cut by a
 * limit and to be continued, unable to go on, or unreadable.
 */
export function foldCommandSource(
  reads: Pick<FoldReads, 'read'>,
  rates: () => Promise<readonly AnalyticsPricingRate[]>,
  nowMs: () => number,
): CommandCostSource {
  return {
    read: async (session): Promise<CommandCostRead> => {
      const catalog = await rates();
      const budget = { bytes: SPEND_LIMITS.passBytes, deadline: nowMs() + SPEND_LIMITS.passMs };
      const read = await reads.read(session as FerretId, catalog, false, budget);
      if (read.status === 'unreadable') return { kind: 'unreadable' };
      if (read.stalled === true) return { kind: 'stuck', cost: commandCostOf(read.fold) };
      if (read.limited) return { kind: 'cut' };
      return { kind: 'whole', cost: commandCostOf(read.fold) };
    },
  };
}

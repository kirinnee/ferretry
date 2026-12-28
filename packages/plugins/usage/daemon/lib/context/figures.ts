import type { ContextCost } from '../../../contract/index.ts';
import { mostMendableWhy } from './call-cost.ts';
import type { FerretFold } from './fold-state.ts';

/**
 * THE COST OF FOLDS: the one place that adds what ferrets spent, so the Context view (a pack, or one ferret) and the session
 * spend a list reads (one ferret at a time) are the same arithmetic over the same fold and can never disagree. A call with no
 * price is counted in `unpricedCalls` with the first reason; it is never a free call.
 */
export function costOfFolds(folds: readonly Pick<FerretFold, 'totals'>[]): ContextCost {
  let usdMicros = 0;
  let unpricedCalls = 0;
  const reasons: (string | undefined)[] = [];
  for (const { totals } of folds) {
    usdMicros += totals.costMicros;
    unpricedCalls += totals.unpricedCalls;
    reasons.push(totals.costWhy);
  }
  const why = mostMendableWhy(reasons);
  return { usdMicros, unpricedCalls, ...(why === undefined ? {} : { why }) };
}

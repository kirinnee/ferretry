import type { CommandCost } from '../../../contract/index.ts';
import type { FerretFold } from './fold-state.ts';

/**
 * What each kind of command's output cost one ferret, read from its fold. THE INPUT DOLLARS are what Context already shows
 * (cached + rebuilt + fresh of the fold's totals), so a share is always of the number on the page.
 */
export function commandCostOf(fold: Pick<FerretFold, 'totals'>): CommandCost {
  const { parts } = fold.totals;
  const inputUsdMicros = parts.cached + parts.rebuilt + parts.fresh;
  return { rows: [], inputUsdMicros, otherInputUsdMicros: inputUsdMicros, partial: null };
}

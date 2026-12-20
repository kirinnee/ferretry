import { CONTEXT_FOLD_MAX_BYTES, CONTEXT_FOLD_VERSION } from '../../../contract/index.ts';
import type { FerretFold } from './fold-state.ts';

/** Cuts the oldest turn rows until the document fits what the state file may hold; totals are untouched. */
export function fittedFold(fold: FerretFold): FerretFold {
  let kept = fold;
  while (
    JSON.stringify({ v: CONTEXT_FOLD_VERSION, fold: kept }).length > CONTEXT_FOLD_MAX_BYTES * 0.9 &&
    kept.turns.length > 8
  )
    kept = { ...kept, turns: kept.turns.slice(Math.ceil(kept.turns.length / 2)) };
  return kept;
}

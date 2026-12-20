import type { StatePort } from '@ferretry/kernel/contract';
import { CONTEXT_FOLD_MAX_BYTES, CONTEXT_FOLD_STATE, CONTEXT_FOLD_VERSION } from '../../../contract/index.ts';
import type { FerretFold } from '../../lib/context/fold-state.ts';
import type { FoldStore } from '../../lib/context/analyzer.ts';

const isFold = (value: unknown): value is FerretFold => {
  if (typeof value !== 'object' || value === null) return false;
  const fold = value as Record<string, unknown>;
  return (
    typeof fold.offset === 'number' &&
    typeof fold.file === 'string' &&
    typeof fold.size === 'number' &&
    Array.isArray(fold.turns) &&
    Array.isArray(fold.growth) &&
    typeof fold.totals === 'object'
  );
};

/** Cuts the oldest turn rows until the document fits what the state file may hold; totals are untouched. */
function fitted(fold: FerretFold): FerretFold {
  let kept = fold;
  while (
    JSON.stringify({ v: CONTEXT_FOLD_VERSION, fold: kept }).length > CONTEXT_FOLD_MAX_BYTES * 0.9 &&
    kept.turns.length > 8
  )
    kept = { ...kept, turns: kept.turns.slice(Math.ceil(kept.turns.length / 2)) };
  return kept;
}

/**
 * One ferret's fold, in Usage's state folder. A file that is absent, damaged or of another shape is NO fold: the cost is
 * reading the transcript again, never a wrong answer. A write the kernel refuses (a damaged file it will not write over) is
 * dropped for the same reason.
 */
export class StateFoldStore implements FoldStore {
  constructor(private readonly state: StatePort) {}

  async read(ferret: string): Promise<FerretFold | undefined> {
    const read = await this.state.read(CONTEXT_FOLD_STATE, ferret).catch(() => undefined);
    const fold = read?.ok === true ? read.value?.fold : undefined;
    return isFold(fold) ? fold : undefined;
  }

  async write(ferret: string, fold: FerretFold): Promise<void> {
    await this.state
      .write(
        CONTEXT_FOLD_STATE,
        { v: CONTEXT_FOLD_VERSION, fold: fitted(fold) as unknown as Record<string, unknown> },
        ferret,
      )
      .catch(() => undefined);
  }
}

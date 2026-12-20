import type { StatePort } from '@ferretry/kernel/contract';
import { CONTEXT_FOLD_STATE, CONTEXT_FOLD_VERSION } from '../../../contract/index.ts';
import { fittedFold } from '../../lib/context/fit-fold.ts';
import type { FerretFold } from '../../lib/context/fold-state.ts';
import type { FoldStore } from '../../lib/context/fold-reads.ts';

const isFold = (value: unknown): value is FerretFold => {
  if (typeof value !== 'object' || value === null) return false;
  const fold = value as Record<string, unknown>;
  return (
    typeof fold.offset === 'number' &&
    fold.accountingOverflow !== true &&
    fold.accountingDoubt === undefined &&
    (fold.offset === 0 || typeof fold.checkpoint === 'string') &&
    typeof fold.file === 'string' &&
    typeof fold.size === 'number' &&
    Array.isArray(fold.turns) &&
    Array.isArray(fold.growth) &&
    typeof fold.totals === 'object'
  );
};

/**
 * One ferret's fold, in Usage's state folder. A file that is absent, damaged or of another shape is NO fold: the cost is
 * reading the transcript again, never a wrong answer. A write the kernel refuses (a damaged file it will not write over) is
 * dropped for the same reason.
 */
export class StateFoldStore implements FoldStore {
  constructor(
    private readonly state: StatePort,
    private readonly afterWrite: (ferret: string) => Promise<void> = async () => undefined,
  ) {}

  async read(ferret: string): Promise<FerretFold | undefined> {
    const read = await this.state.read(CONTEXT_FOLD_STATE, ferret).catch(() => undefined);
    const fold = read?.ok === true ? read.value?.fold : undefined;
    if (isFold(fold)) return fold;
    // A disposable cache from an earlier fold version must not remain a damaged file that refuses every new write.
    if (read !== undefined && (!read.ok || read.value !== undefined))
      await this.state.remove?.(CONTEXT_FOLD_STATE, ferret).catch(() => undefined);
    return undefined;
  }

  async write(ferret: string, fold: FerretFold): Promise<void> {
    await this.state
      .write(
        CONTEXT_FOLD_STATE,
        { v: CONTEXT_FOLD_VERSION, fold: fittedFold(fold) as unknown as Record<string, unknown> },
        ferret,
      )
      .catch(() => undefined);
    await this.afterWrite(ferret);
  }
}

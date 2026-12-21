import type { ContextSubFerret } from '../../../contract/index.ts';
import type { Folded } from './assemble.ts';
import { estimatedTokens } from './tool-kind.ts';

/** The helpers one answer lists (the newest first, as the pack lists them); the total counts them all. */
export const SUB_FERRETS_SHOWN = 60;

/**
 * WHAT A PACK HANDED DOWN AND GOT BACK, per helper: the brief (the first message its parent wrote it, counted from bytes) and
 * the result (what its `signal done` wrote, counted from bytes), both estimated; its turns, cost and peak context as measured.
 * How much of a result the parent then USED is not stated: a transcript read carries sizes, never text, and a guess from
 * wording is not something this view will print.
 */
export function subFerretsOf(
  folded: readonly Folded[],
  resultBytes: ReadonlyMap<string, number>,
): { readonly rows: readonly ContextSubFerret[]; readonly total: number } {
  const helpers = folded.filter(entry => entry.member.parent !== undefined);
  const rows = helpers.slice(0, SUB_FERRETS_SHOWN).map(({ member, fold }): ContextSubFerret => {
    const result = resultBytes.get(member.id);
    return {
      ferret: member.id,
      name: member.name,
      parent: member.parent as NonNullable<typeof member.parent>,
      brief: fold.firstUserBytes === null ? null : { tokens: estimatedTokens(fold.firstUserBytes), estimated: true },
      result: result === undefined ? null : { tokens: estimatedTokens(result), estimated: true },
      turns: fold.totals.turns,
      costUsdMicros: fold.totals.calls > 0 && fold.totals.unpricedCalls === 0 ? fold.totals.costMicros : null,
      peak: fold.peak?.tokens ?? null,
    };
  });
  return { rows, total: helpers.length };
}

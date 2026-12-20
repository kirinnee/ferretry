import type { FerretId } from '@ferretry/core-ferrets/contract';
import type { ContextCost } from '../../../contract/index.ts';
import type { ContextAnalyzer } from './analyzer.ts';

/**
 * What a ferret that may still be running has cost so far, for a reader that is not the Context view (Packs' figures). It is
 * the SAME number the view shows for that ferret: one analysis (`scope: self`), the cost the view's strip prints, read
 * through the same bounded, cached analyzer. So it never blocks on a long transcript (a cut read is a partial figure and says
 * so in `why`) and a busy daemon, an unknown ferret or a transcript with no request in it is `undefined`, never a zero.
 */
export async function liveCostOf(
  analyzer: Pick<ContextAnalyzer, 'analyze'>,
  session: string,
): Promise<ContextCost | undefined> {
  const analysis = await analyzer
    .analyze(session as FerretId, 'self', { fresh: false, mayRead: () => true })
    .catch(() => undefined);
  if (analysis === undefined || analysis.kpis.calls === 0) return undefined;
  const { cost } = analysis.kpis;
  if (analysis.partial === null) return cost;
  const cut = `Only part of the transcript is read so far: ${analysis.partial.why}`;
  return { ...cost, why: cost.why === undefined ? cut : `${cost.why} ${cut}` };
}

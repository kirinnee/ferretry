import type { FerretSummary } from '@ferretry/core-ferrets/contract';
import type { AnalyticsPricingRate } from '../../contract/index.ts';
import type { AnalyticsIngestCandidate } from '../lib/analytics/ingestion.ts';
import type { LiveFerret } from '../lib/analytics/running.ts';
import type { WholeSpend } from '../lib/analytics/spend-fold.ts';
import type { InsightsLive } from './insights.ts';

/** What the running ferrets of an Insights answer are read from: all of it memory or a cheap list, never a transcript. */
export interface InsightsLiveSource {
  /** The registry's list. */
  readonly ferrets: () => Promise<readonly FerretSummary[]>;
  /** Each ferret's figures as LAST read, with what a read to its end also states (`SessionSpendReader.peekWhole`): this asks for nothing to be read. */
  readonly peek: (ferrets: readonly string[]) => Promise<ReadonlyMap<string, WholeSpend>>;
  /** The price list; one that cannot be read leaves rows with no model alias, never a failed answer. */
  readonly catalog: () => Promise<readonly AnalyticsPricingRate[]>;
  /** The same candidate the ingestion pass makes of a ferret, so a row means the same whether the index or the cache made it. */
  readonly candidateFrom: (ferret: FerretSummary) => AnalyticsIngestCandidate;
}

/**
 * The running ferrets for one answer, narrowed to what the caller may read: a ferret outside `mayRead` is in no row and in no
 * count, so what a caller is told says nothing of a ferret it cannot touch. The cache is asked about the running ferrets only.
 */
export async function insightsLive(
  source: InsightsLiveSource,
  mayRead: (ferret: string) => boolean,
): Promise<InsightsLive> {
  const reachable = (await source.ferrets()).filter(ferret => mayRead(ferret.id));
  const ferrets: LiveFerret[] = reachable.map(ferret => ({
    candidate: source.candidateFrom(ferret),
    running: ferret.state !== 'stopped',
  }));
  const running = ferrets.filter(entry => entry.running).map(entry => entry.candidate.id);
  const [spend, catalog] = await Promise.all([
    running.length === 0 ? new Map<string, WholeSpend>() : source.peek(running),
    source.catalog().catch(() => []),
  ]);
  return { ferrets, spend, catalog };
}

import type { AnalyticsRawSession, AnalyticsRunning } from '../../../contract/index.ts';
import { costGapOf, currentRateCost } from './cost-evidence.ts';
import { gateAnalyticsIngest } from './ingest.ts';
import type { AnalyticsIngestCandidate } from './ingestion.ts';
import { type AnalyticsPricingRate, analyticsCatalogAliasGroups } from './pricing.ts';
import { deriveAnalyticsSessionRecord } from './session-record.ts';
import { foldFromSpend, type WholeSpend } from './spend-fold.ts';

/**
 * RUNNING FERRETS IN AN INSIGHTS ANSWER.
 *
 * The index holds ENDED sessions only: a ferret still going is in no stored row, and its totals are never frozen as final.
 * When a question asks for them (`running=true`) the answer is the index's rows PLUS one row per running ferret, made now from
 * the figures Context already keeps in memory (`SessionSpendReader.peek`). Nothing here is stored, cached or read from a
 * transcript.
 *
 * A FERRET IS RUNNING OR ENDED IN ONE ANSWER, NEVER BOTH, AND NEVER NEITHER. The registry's own state decides, per ferret:
 *
 *   - running, and the index holds a row for it (a revive the next pass has not dropped yet): the index row is DROPPED and the
 *     running row stands for it;
 *   - running, no row: the running row;
 *   - ended, in the index: the index row, whatever the cache holds;
 *   - ended, not in the index (it follows an end by about 30 s): ONE row, state `ended`, its figures UNKNOWN, since what the
 *     cache read while it ran can lack the end of its transcript and must not stand as the final total;
 *   - not in the registry's list (archived, purged): the index row, as ever.
 *
 * A running ferret whose transcript is not read yet (or cannot be) has NO row, because a row of unknown figures would turn
 * every total in its group unknown; it is counted in `notCounted` instead, so the answer says "N running ferrets not counted
 * yet" and never states a spend that leaves them out as if it did not. A read that stopped short, and a read to its end that
 * states nothing (no usage record, an ambiguous count) have a row with their figures unknown, counted in `partlyRead`.
 *
 * ONE RULE FOR A RUNNING ROW AND AN ENDED ONE: the row is made from what the fold says (`foldFromSpend`, the very function the
 * index uses for a finished ferret) and derived the same way. So a request without a price, or a second conversation, keeps the known
 * dollars and says "at least" while the ferret runs, exactly as it does once it has ended; no usage record is unknown, never 0; a
 * tool's report states no turn count. Once the index has an ended ferret (about 30 seconds or more after its end; until then its row has NO figures and the page says
 * "just ended") its row shows the same figures as it did while it ran. A tool's report states no turn count while it runs: the index
 * takes it from the ferret's own documents, which a poll does not read.
 */

/** One ferret of the registry's list, as this join needs it. `candidate.status` is `running` while it runs. */
export interface LiveFerret {
  readonly candidate: AnalyticsIngestCandidate;
  /** True while the ferret is not stopped. */
  readonly running: boolean;
}

export interface JoinRunningInput {
  /** The index's rows, already narrowed to what the caller may read. */
  readonly rows: readonly AnalyticsRawSession[];
  /** The registry's ferrets the caller may read. A ferret outside the caller's reach is not here, so it is in no count. */
  readonly ferrets: readonly LiveFerret[];
  /** What each ferret has spent as last read (`SessionSpendReader.peekWhole`); a ferret absent from it is read as not read yet. */
  readonly spend: ReadonlyMap<string, WholeSpend>;
  /** The instant the answer is made at: a running ferret's wall time so far ends here. */
  readonly now: string;
  /** The price list, for the model a row names (alias groups); empty when it could not be read. */
  readonly catalog: readonly AnalyticsPricingRate[];
}

export interface JoinedRunning {
  readonly rows: readonly AnalyticsRawSession[];
  readonly running: AnalyticsRunning;
}

/** The figures of a row whose spend is not known: every token and cost column null, never a zero. */
const UNKNOWN_FIGURES = {
  tokens: null,
  inputTokens: null,
  outputTokens: null,
  cachedInputTokens: null,
  cacheWriteInputTokens: null,
  cacheWrite5mInputTokens: null,
  cacheWrite1hInputTokens: null,
  reasoningTokens: null,
  equivalentApiCostUsdMicros: null,
  equivalentApiCostCurrentUsdMicros: null,
  turns: null,
} as const satisfies Partial<AnalyticsRawSession>;

/** Why a row has no cost, in the index's own vocabulary (see `costGapOf`). */
const GAP_NOT_READ = 'transcript_incomplete';

/**
 * The row of a running ferret: the SAME derivation as an ended session's (the fold's usage and activity, `deriveAnalyticsSessionRecord`),
 * then what a read of an ended row adds (why there is no cost, what the tokens would cost today, "at least" for a floor).
 */
function runningRowOf(
  entry: LiveFerret,
  at: { readonly createdAt: string; readonly finishedAt: string },
  whole: WholeSpend,
  catalog: readonly AnalyticsPricingRate[],
): AnalyticsRawSession {
  const { candidate } = entry;
  const { usage, activity } = foldFromSpend(whole, analyticsCatalogAliasGroups(catalog));
  const derived = deriveAnalyticsSessionRecord(
    {
      ...candidate,
      createdAt: at.createdAt,
      finishedAt: at.finishedAt,
      status: 'running',
      stalled: false,
      failed: false,
      completed: false,
      usage: usage.kind === 'usage' ? usage.usage : null,
      activity,
    },
    catalog,
  );
  // A read that stopped short says so, not "no usage record": the old word stays for it.
  const stoppedShort = whole.spend.status === 'partial' && whole.toEnd !== true;
  const gap = costGapOf({
    raw: derived.raw,
    finishedAt: at.finishedAt,
    usageRefusal: usage.kind === 'refused' ? usage.reason : null,
    pricing: derived.pricing,
    signature: '',
    ingestedAt: at.finishedAt,
  });
  return {
    ...derived.raw,
    costGap: stoppedShort ? GAP_NOT_READ : gap,
    ...(usage.kind === 'usage' && usage.floor === true ? { atLeast: true } : {}),
    equivalentApiCostCurrentUsdMicros: currentRateCost(derived.raw, catalog, at.finishedAt),
    state: 'running',
  };
}

/** The row of a ferret that has just ended and is not in the index yet: the SAME derivation an ended session gets, its figures UNKNOWN. */
function endingRowOf(
  entry: LiveFerret,
  at: { readonly createdAt: string; readonly finishedAt: string; readonly status: string },
  catalog: readonly AnalyticsPricingRate[],
): AnalyticsRawSession {
  const { candidate } = entry;
  const derived = deriveAnalyticsSessionRecord(
    {
      ...candidate,
      createdAt: at.createdAt,
      finishedAt: at.finishedAt,
      status: at.status,
      stalled: at.status === 'stalled',
      failed: at.status === 'failed',
      completed: at.status === 'completed',
      usage: null,
      activity: null,
    },
    catalog,
  );
  return { ...derived.raw, ...UNKNOWN_FIGURES, costGap: GAP_NOT_READ, state: 'ended' };
}

/** The rows of the answer and what the running ferrets added to them. Pure. */
export function joinRunning(input: JoinRunningInput): JoinedRunning {
  const listed = new Map(input.ferrets.map(entry => [entry.candidate.id, entry]));
  const indexed = new Set(input.rows.map(row => row.id));
  const rows: AnalyticsRawSession[] = [];
  const counts = { running: 0, counted: 0, partlyRead: 0, notCounted: 0, ending: 0 };

  // The index's rows: all of them, except a ferret that is running now (its row is the running one, or none).
  for (const row of input.rows) if (listed.get(row.id)?.running !== true) rows.push({ ...row, state: 'ended' });

  for (const entry of input.ferrets) {
    const { id } = entry.candidate;
    if (entry.running) {
      counts.running += 1;
      const createdAt = entry.candidate.createdAt;
      const spend = input.spend.get(id);
      const gate = gateAnalyticsIngest({
        createdAt,
        finishedAt: input.now,
        status: 'completed',
      });
      const status = spend?.spend.status;
      if (gate.kind === 'refused' || spend === undefined || (status !== 'read' && status !== 'partial')) {
        counts.notCounted += 1;
        continue;
      }
      const at = { createdAt: gate.createdAt, finishedAt: input.now };
      const row = runningRowOf(entry, at, spend, input.catalog);
      // A row whose figures are not known (a read that stopped short, no usage record, an ambiguous count) is not "counted".
      if (row.tokens === null) counts.partlyRead += 1;
      else counts.counted += 1;
      rows.push(row);
      continue;
    }
    if (indexed.has(id)) continue;
    // Ended and not in the index yet: the gate decides whether the index will ever take it, as it does for a pass.
    const gate = gateAnalyticsIngest(entry.candidate);
    if (gate.kind === 'refused') continue;
    counts.ending += 1;
    rows.push(
      endingRowOf(
        entry,
        { createdAt: gate.createdAt, finishedAt: gate.finishedAt, status: gate.status },
        input.catalog,
      ),
    );
  }
  return { rows, running: counts };
}

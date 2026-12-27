import type { AnalyticsRawSession, AnalyticsRunning, SessionSpend } from '../../../contract/index.ts';
import { callGapCode } from '../context/call-cost.ts';
import { gateAnalyticsIngest } from './ingest.ts';
import type { AnalyticsIngestCandidate } from './ingestion.ts';
import type { AnalyticsPricingRate } from './pricing.ts';
import { deriveAnalyticsSessionRecord } from './session-record.ts';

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
 * yet" and never states a spend that leaves them out as if it did not. One read only partly has a row with its figures
 * unknown (a floor is not a total), counted in `partlyRead`.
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
  /** What each ferret has spent as last read (`SessionSpendReader.peek`); a ferret absent from it is read as not read yet. */
  readonly spend: ReadonlyMap<string, SessionSpend>;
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

type Read = Extract<SessionSpend, { status: 'read' | 'partial' }>;

/** The figures a whole read states, as the columns of an index row. A split the fold cannot make is null, not a guess. */
function figuresOf(read: Read): Partial<AnalyticsRawSession> {
  const write = read.cacheWriteInputTokens;
  const priced = read.cost.unpricedCalls === 0;
  return {
    // `inputTokens` here is the gross billed input (cache reads and writes included), one figure per REQUEST. The index counts a
    // finished Claude session once per usage LINE, so until the index is corrected (P6) the same session's total changes when it ends.
    tokens: read.inputTokens + read.outputTokens,
    inputTokens: write === undefined ? null : read.inputTokens - read.cachedInputTokens - write,
    outputTokens: read.outputTokens,
    cachedInputTokens: read.cachedInputTokens,
    cacheWriteInputTokens: write ?? null,
    cacheWrite5mInputTokens: null,
    cacheWrite1hInputTokens: null,
    reasoningTokens: null,
    // The fold priced each call at the list price in force at that call's time, so the cost and "the same tokens at today's rates"
    // differ only if a price changed during the run; this row states them as one number.
    equivalentApiCostUsdMicros: priced ? read.cost.usdMicros : null,
    equivalentApiCostCurrentUsdMicros: priced ? read.cost.usdMicros : null,
    ...(priced ? { costGap: null } : { costGap: callGapCode(read.cost.why) }),
    turns: read.turns,
  };
}

/** The row one ferret stands for: the SAME derivation an ended session gets, then the figures the cache can state. */
function rowOf(
  entry: LiveFerret,
  at: { readonly createdAt: string; readonly finishedAt: string; readonly status: string },
  figures: Partial<AnalyticsRawSession>,
  state: 'running' | 'ended',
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
  return { ...derived.raw, ...UNKNOWN_FIGURES, costGap: GAP_NOT_READ, ...figures, state };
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
      const stated = spend !== undefined && (spend.status === 'read' || spend.status === 'partial') ? spend : undefined;
      if (gate.kind === 'refused' || stated === undefined) {
        counts.notCounted += 1;
        continue;
      }
      const at = { createdAt: gate.createdAt, finishedAt: input.now, status: 'running' };
      if (stated.status === 'partial') {
        counts.partlyRead += 1;
        rows.push(rowOf(entry, at, {}, 'running', input.catalog));
        continue;
      }
      counts.counted += 1;
      rows.push(rowOf(entry, at, figuresOf(stated), 'running', input.catalog));
      continue;
    }
    if (indexed.has(id)) continue;
    // Ended and not in the index yet: the gate decides whether the index will ever take it, as it does for a pass.
    const gate = gateAnalyticsIngest(entry.candidate);
    if (gate.kind === 'refused') continue;
    counts.ending += 1;
    rows.push(
      rowOf(
        entry,
        { createdAt: gate.createdAt, finishedAt: gate.finishedAt, status: gate.status },
        {},
        'ended',
        input.catalog,
      ),
    );
  }
  return { rows, running: counts };
}

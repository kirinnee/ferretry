/** One answer from several machines' answers to the same query: the fleet view. */
import {
  type AnalyticsAggregateResult,
  AnalyticsAggregateResultSchema,
  type AnalyticsAggregation,
  type AnalyticsIndexStatus,
  type AnalyticsLabel,
  type AnalyticsMeasure,
  type AnalyticsMeasureKey,
  type AnalyticsMetric,
  type AnalyticsRawSession,
  type AnalyticsResponse,
  analyticsRawMetricValue,
  normalizeAnalyticsResponse,
} from './analytics.ts';

/** Two answers that are not answers to the same question, so no merge of them means anything. */
export class AnalyticsMergeError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'AnalyticsMergeError';
  }
}

type Aggregate = Extract<AnalyticsResponse, { kind: 'aggregate' }>;

// Derived from the schema, so a measure the protocol grows is merged the day it lands instead of silently dropped.
const NOT_MEASURES = new Set(['labels', 'sessions', 'rates', 'costGaps']);
const MEASURE_KEYS = Object.keys(AnalyticsAggregateResultSchema.shape).filter(
  key => !NOT_MEASURES.has(key),
) as AnalyticsMeasureKey[];

/** What a part of a sum stated: its whole value when complete, else its lower bound. */
const statedSum = (part: AnalyticsMeasure): number | undefined => part.value ?? part.knownSum;

const PICK = { sum: (a: number, b: number) => a + b, min: Math.min, max: Math.max } as const;

/** A value is stated only when every session behind it stated one, so a null part makes the merge null while `known`/`total` still add; `avg` weighs by `known`. */
function mergeMeasure(
  left: AnalyticsMeasure,
  right: AnalyticsMeasure,
  aggregation: AnalyticsAggregation,
): AnalyticsMeasure {
  if (right.total === 0) return left;
  if (left.total === 0) return right;
  const known = left.known + right.known;
  const total = left.total + right.total;
  if (aggregation === 'count') return { value: null, known, total };
  if (left.value === null || right.value === null) {
    const [a, b] = [statedSum(left), statedSum(right)];
    // A sum keeps its lower bound across the merge: what each part stated, added.
    if (aggregation !== 'sum' || (a === undefined && b === undefined)) return { value: null, known, total };
    return { value: null, known, total, knownSum: (a ?? 0) + (b ?? 0) };
  }
  const [a, b] = [left.value, right.value];
  if (aggregation === 'avg') return { value: (a * left.known + b * right.known) / known, known, total };
  return { value: PICK[aggregation](a, b), known, total };
}

/** `total: 0` on a row that HAS sessions is an older daemon that never sent the measure: those sessions merge as unknown, not as absent. */
function partOf(
  row: AnalyticsAggregateResult,
  key: AnalyticsMeasureKey,
  aggregation: AnalyticsAggregation,
): AnalyticsMeasure {
  const measure = row[key];
  return aggregation !== 'count' && measure.total === 0 && row.sessions > 0
    ? { value: null, known: 0, total: row.sessions }
    : measure;
}

function mergeRow(
  left: AnalyticsAggregateResult,
  right: AnalyticsAggregateResult,
  aggregation: AnalyticsAggregation,
): AnalyticsAggregateResult {
  const sessions = left.sessions + right.sessions;
  // Rates are percentages OF SESSIONS, so they weigh by sessions.
  const rate = (key: keyof AnalyticsAggregateResult['rates']) =>
    (left.rates[key] * left.sessions + right.rates[key] * right.sessions) / sessions;
  const measures = Object.fromEntries(
    MEASURE_KEYS.map(key => [
      key,
      mergeMeasure(partOf(left, key, aggregation), partOf(right, key, aggregation), aggregation),
    ]),
  ) as { [K in AnalyticsMeasureKey]: AnalyticsMeasure };
  let costGaps: Record<string, number> | undefined;
  if (left.costGaps !== undefined || right.costGaps !== undefined) {
    costGaps = { ...left.costGaps };
    for (const [reason, count] of Object.entries(right.costGaps ?? {}))
      costGaps[reason] = (costGaps[reason] ?? 0) + count;
  }
  return {
    labels: left.labels,
    sessions,
    rates: { stall: rate('stall'), failure: rate('failure'), completion: rate('completion') },
    ...measures,
    ...(costGaps === undefined ? {} : { costGaps }),
  };
}

/** The order a daemon returns groups in: label by label, a null label after every named one. */
export function analyticsGroupSortKey(
  labels: Readonly<Record<string, string | null>>,
  groupBy: readonly AnalyticsLabel[],
): string {
  return groupBy.map(label => `${labels[label] === null ? '1' : '0'}${labels[label] ?? ''}`).join('\u0000');
}

/** ONE order for a daemon and a fleet merge: newest first, a bare metric highest first with unknown last; ties end on session id then machine (two machines may hold one id). */
export function compareAnalyticsRawSessions(
  metric: AnalyticsMetric | undefined,
): (left: AnalyticsRawSession, right: AnalyticsRawSession) => number {
  return (left, right) => {
    if (metric !== undefined) {
      const a = analyticsRawMetricValue(left, metric);
      const b = analyticsRawMetricValue(right, metric);
      if (a !== b) {
        if (a === null) return 1;
        if (b === null) return -1;
        return b - a;
      }
    }
    const recency = (Date.parse(right.createdAt ?? '') || 0) - (Date.parse(left.createdAt ?? '') || 0);
    if (recency !== 0) return recency;
    if (left.id !== right.id) return left.id < right.id ? -1 : 1;
    const [a, b] = [left.machine ?? '', right.machine ?? ''];
    if (a === b) return 0;
    return a < b ? -1 : 1;
  };
}

function later(left: string | undefined, right: string | undefined): string | undefined {
  if (left === undefined || right === undefined) return left ?? right;
  return Date.parse(right) > Date.parse(left) ? right : left;
}

/** A side that does not report a count (a lineage-narrowed answer) leaves the sum unknown, so it is absent, never low. */
const sumIfBoth = (left: number | undefined, right: number | undefined): number | undefined =>
  left === undefined || right === undefined ? undefined : left + right;

function mergeIndex(left: AnalyticsIndexStatus, right: AnalyticsIndexStatus): AnalyticsIndexStatus {
  const pending = sumIfBoth(left.pendingTranscriptSources, right.pendingTranscriptSources);
  const errors = sumIfBoth(left.sourceErrors, right.sourceErrors);
  const lastTokenRefreshAt = later(left.lastTokenRefreshAt, right.lastTokenRefreshAt);
  return {
    // The OLDEST derivation in the fleet, so a mixed fleet is never mistaken for an upgraded one.
    schemaVersion: Math.min(left.schemaVersion, right.schemaVersion),
    sessions: left.sessions + right.sessions,
    tokenSessions: left.tokenSessions + right.tokenSessions,
    transcriptSources: left.transcriptSources + right.transcriptSources,
    indexedTranscriptSources: left.indexedTranscriptSources + right.indexedTranscriptSources,
    ...(pending === undefined ? {} : { pendingTranscriptSources: pending }),
    ...(errors === undefined ? {} : { sourceErrors: errors }),
    ...(left.refreshing === undefined || right.refreshing === undefined
      ? {}
      : { refreshing: left.refreshing || right.refreshing }),
    ...(lastTokenRefreshAt === undefined ? {} : { lastTokenRefreshAt }),
  };
}

function mergeScope(left: AnalyticsResponse['scope'], right: AnalyticsResponse['scope']): AnalyticsResponse['scope'] {
  const [a, b] = [left.window, right.window];
  const window =
    a === undefined || b === undefined
      ? (a ?? b)
      : {
          from: Date.parse(b.from) < Date.parse(a.from) ? b.from : a.from,
          to: later(a.to, b.to) ?? a.to,
        };
  return {
    allSessions: true,
    indexed: left.indexed + right.indexed,
    matched: left.matched + right.matched,
    ...(window === undefined ? {} : { window }),
  };
}

function assertSameQuestion(left: AnalyticsResponse, right: AnalyticsResponse): void {
  if (left.kind !== right.kind)
    throw new AnalyticsMergeError(`cannot merge a ${left.kind} answer with a ${right.kind} one`);
  if (left.parsed.aggregation !== right.parsed.aggregation)
    throw new AnalyticsMergeError('cannot merge answers aggregated differently');
  if (left.parsed.metric !== right.parsed.metric)
    throw new AnalyticsMergeError('cannot merge answers about different metrics');
  if (left.parsed.groupBy.join('\u0000') !== right.parsed.groupBy.join('\u0000'))
    throw new AnalyticsMergeError('cannot merge answers grouped differently');
}

function mergePair(left: AnalyticsResponse, right: AnalyticsResponse): AnalyticsResponse {
  assertSameQuestion(left, right);
  const base = {
    ...(left.tokenSchemaVersion === undefined && right.tokenSchemaVersion === undefined
      ? {}
      : { tokenSchemaVersion: 5 }),
    query: left.query,
    parsed: left.parsed,
    scope: mergeScope(left.scope, right.scope),
    index: mergeIndex(left.index, right.index),
  };
  if (left.kind === 'raw' && right.kind === 'raw') {
    const limit = Math.max(left.limit, right.limit);
    const rows = [...left.results, ...right.results].sort(compareAnalyticsRawSessions(left.parsed.metric));
    return {
      ...base,
      kind: 'raw',
      limit,
      truncated: left.truncated || right.truncated || rows.length > limit,
      results: rows.slice(0, limit),
    };
  }
  // assertSameQuestion proved both kinds equal, so both are aggregate here.
  const [first, second] = [left as Aggregate, right as Aggregate];
  const { groupBy } = first.parsed;
  const key = (row: AnalyticsAggregateResult) => JSON.stringify(groupBy.map(label => row.labels[label] ?? null));
  const rows = new Map<string, AnalyticsAggregateResult>();
  for (const row of [...first.results, ...second.results]) {
    const existing = rows.get(key(row));
    rows.set(key(row), existing === undefined ? row : mergeRow(existing, row, first.aggregation));
  }
  const results = [...rows.values()].sort((a, b) =>
    analyticsGroupSortKey(a.labels, groupBy).localeCompare(analyticsGroupSortKey(b.labels, groupBy)),
  );
  return { ...base, kind: 'aggregate', aggregation: first.aggregation, results };
}

/** EXACT for sum, count, min, max (avg up to rounding): parts merge from what they carry, rates weigh by sessions, a ratio metric is read AFTER the merge. Refuses an empty list and mismatched questions. */
export function mergeAnalyticsResponses(responses: readonly AnalyticsResponse[]): AnalyticsResponse {
  const [first, ...rest] = responses.map(response => normalizeAnalyticsResponse(response));
  if (first === undefined) throw new AnalyticsMergeError('there is no answer to merge');
  return rest.reduce(mergePair, first);
}

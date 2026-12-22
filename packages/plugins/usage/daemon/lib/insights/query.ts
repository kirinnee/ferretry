import { ApiError } from '@ferretry/kernel/contract';
import {
  ANALYTICS_TOO_MANY_GROUPS_CODE,
  type AnalyticsAggregateResult,
  AnalyticsGroupLimitError,
  type AnalyticsIndexStatus,
  type AnalyticsLabel,
  type AnalyticsMeasure,
  type AnalyticsMeasureKey,
  AnalyticsQueryError,
  type AnalyticsRawSession,
  type AnalyticsResponse,
  analyticsGroupSortKey,
  compareAnalyticsRawSessions,
  type ParsedAnalyticsQuery,
  parseAnalyticsQuery,
  SPENT_TODAY_MAX_FOLDERS,
  type SpentToday,
  type SpentTodayRequest,
  scopeAnalyticsQuery,
} from '../../../contract/index.ts';
import { isInsightsZone, zonedDay, zonedMidnight, zonedWeek } from './zone.ts';

/** The index at one instant. */
export interface IndexRead {
  readonly rows: readonly AnalyticsRawSession[];
  readonly status: AnalyticsIndexStatus;
  readonly now: string;
}

export interface InsightsQuestion {
  readonly query?: string | undefined;
  readonly session?: string | undefined;
  readonly timeZone?: string | undefined;
}

const ANSWER_LIMIT = 100;

const MEASURES = [
  'tokens',
  'inputTokens',
  'outputTokens',
  'cachedInputTokens',
  'cacheWriteInputTokens',
  'cacheWrite5mInputTokens',
  'cacheWrite1hInputTokens',
  'reasoningTokens',
  'equivalentApiCostUsdMicros',
  'equivalentApiCostCurrentUsdMicros',
  'turns',
  'durationMs',
  'activeDurationMs',
  'timeToFirstOutputMs',
  'contextEndPercent',
] as const satisfies readonly AnalyticsMeasureKey[];

const labelsOf = (row: AnalyticsRawSession): Record<AnalyticsLabel, string | null> => ({
  id: row.id,
  session: row.id,
  agent: row.agent,
  runtime: row.agent,
  model: row.model,
  pricing_model: row.pricingModel,
  context_window: row.contextWindow === null ? null : String(row.contextWindow),
  harness: row.harness,
  mode: row.mode,
  status: row.status,
  label: row.label,
  cwd: row.cwd,
  repo: row.cwd,
  project: row.cwd,
  parent: row.parent,
  tree: row.tree ?? null,
  purpose: row.purpose ?? null,
  day: row.day,
  week: row.week,
  token_data: row.tokens === null ? 'unknown' : 'known',
  machine: row.machine,
});

function matches(value: string | null, matcher: ParsedAnalyticsQuery['matchers'][number]): boolean {
  if (value === null) return false;
  if (!matcher.wildcard) return value === matcher.value;
  const pattern = matcher.value
    .replaceAll(/[\\^$+.|()[\]{}]/gu, '\\$&')
    .replaceAll('*', '.*')
    .replaceAll('?', '.');
  return new RegExp(`^${pattern}$`, 'u').test(value);
}

/** One unknown value makes a sum unknown: it is answered as a floor (`knownSum`), never as the total. */
function measure(
  values: readonly (number | null)[],
  aggregation: NonNullable<ParsedAnalyticsQuery['aggregation']>,
): AnalyticsMeasure {
  if (aggregation === 'count') return { value: null, known: 0, total: 0 };
  const known = values.filter(value => value !== null);
  const counts = { known: known.length, total: values.length };
  if (known.length === 0) return { value: null, ...counts };
  const sum = known.reduce((total, value) => total + value, 0);
  if (known.length < values.length)
    return { value: null, ...counts, ...(aggregation === 'sum' ? { knownSum: sum } : {}) };
  const answers = {
    sum: () => sum,
    avg: () => sum / known.length,
    min: () => known.reduce((least, value) => Math.min(least, value)),
    max: () => known.reduce((most, value) => Math.max(most, value)),
  };
  return { value: answers[aggregation](), ...counts };
}

function groupResult(
  labels: AnalyticsAggregateResult['labels'],
  rows: readonly AnalyticsRawSession[],
  aggregation: NonNullable<ParsedAnalyticsQuery['aggregation']>,
): AnalyticsAggregateResult {
  const share = (wanted: (row: AnalyticsRawSession) => boolean): number =>
    (100 * rows.filter(wanted).length) / rows.length;
  const costGaps: Record<string, number> = {};
  for (const row of rows)
    if (row.equivalentApiCostUsdMicros === null)
      costGaps[row.costGap ?? 'unknown'] = (costGaps[row.costGap ?? 'unknown'] ?? 0) + 1;
  const measures = Object.fromEntries(
    MEASURES.map(key => [
      key,
      measure(
        rows.map(row => row[key] ?? null),
        aggregation,
      ),
    ]),
  ) as Record<(typeof MEASURES)[number], AnalyticsMeasure>;
  return {
    labels,
    sessions: rows.length,
    rates: {
      stall: share(row => row.stalled),
      failure: share(row => row.failed),
      completion: share(row => row.status === 'completed'),
    },
    ...measures,
    ...(Object.keys(costGaps).length === 0 ? {} : { costGaps }),
  };
}

function groups(
  rows: readonly AnalyticsRawSession[],
  { groupBy, aggregation = 'count' }: ParsedAnalyticsQuery,
): AnalyticsAggregateResult[] {
  const found = new Map<string, { labels: Record<string, string | null>; rows: AnalyticsRawSession[] }>();
  for (const row of rows) {
    const all = labelsOf(row);
    const labels = Object.fromEntries(groupBy.map(label => [label, all[label]]));
    const key = JSON.stringify(Object.values(labels));
    const group = found.get(key) ?? { labels, rows: [] };
    group.rows.push(row);
    found.set(key, group);
  }
  if (found.size > ANSWER_LIMIT) throw new AnalyticsGroupLimitError(ANSWER_LIMIT);
  return [...found.values()]
    .map(group => ({ ...group, order: analyticsGroupSortKey(group.labels, groupBy) }))
    .sort((left, right) => left.order.localeCompare(right.order))
    .map(group => groupResult(group.labels, group.rows, aggregation));
}

/** A range written as dates means those days on the reader's clock; an instant means itself. */
function windowOf(
  { range }: ParsedAnalyticsQuery,
  now: string,
  zone: string | undefined,
): { readonly from: number; readonly to: number } | undefined {
  if (range === undefined) return undefined;
  if (range.kind === 'relative') return { from: Date.parse(now) - range.seconds * 1_000, to: Date.parse(now) };
  const edge = (instant: string, isDate: boolean | undefined): number =>
    zone !== undefined && isDate === true ? zonedMidnight(Date.parse(instant), zone) : Date.parse(instant);
  const window = { from: edge(range.from, range.dates?.from), to: edge(range.to, range.dates?.to) };
  if (window.from > window.to) throw new AnalyticsQueryError('a range must end after it starts');
  return window;
}

function answer(read: IndexRead, source: string | undefined, zone: string | undefined, machine: string | null) {
  const parsed = parseAnalyticsQuery(source);
  const { aggregation, metric, groupBy, matchers, range } = parsed;
  const window = windowOf(parsed, read.now, zone);
  const matched = read.rows
    .filter(({ createdAt }) => {
      if (window === undefined) return true;
      const at = Date.parse(createdAt ?? '');
      return at >= window.from && at < window.to;
    })
    .map(row => ({
      ...row,
      machine,
      ...(zone === undefined || row.createdAt === null
        ? {}
        : { day: zonedDay(row.createdAt, zone), week: zonedWeek(row.createdAt, zone) }),
    }))
    .filter(row => {
      const labels = labelsOf(row);
      return matchers.every(matcher => matches(labels[matcher.label], matcher));
    });
  const base = {
    query: parsed.canonical,
    parsed: {
      aggregation,
      groupBy,
      matchers,
      ...(metric === undefined ? {} : { metric }),
      ...(range === undefined ? {} : { range }),
    },
    scope: {
      allSessions: true as const,
      indexed: read.status.sessions,
      matched: matched.length,
      ...(window === undefined
        ? {}
        : { window: { from: new Date(window.from).toISOString(), to: new Date(window.to).toISOString() } }),
    },
    index: read.status,
  };
  if (aggregation !== undefined)
    return { ...base, kind: 'aggregate' as const, aggregation, results: groups(matched, parsed) };
  return {
    ...base,
    kind: 'raw' as const,
    limit: ANSWER_LIMIT,
    truncated: matched.length > ANSWER_LIMIT,
    results: matched.sort(compareAnalyticsRawSessions(metric)).slice(0, ANSWER_LIMIT),
  };
}

/** What a ferret may see: its own lineage's rows, and nothing about how the rest of the index is doing. */
function narrowed(read: IndexRead, mayRead: (ferret: string) => boolean): IndexRead {
  const rows = read.rows.filter(row => mayRead(row.id));
  const priced = rows.filter(row => row.inputTokens !== null).length;
  return {
    now: read.now,
    rows,
    status: {
      schemaVersion: read.status.schemaVersion,
      sessions: rows.length,
      tokenSessions: priced,
      transcriptSources: rows.length,
      indexedTranscriptSources: priced,
    },
  };
}

/** `mayRead` is given when a ferret asks; a query it writes can only ever match rows it may read. */
export function askInsights(
  read: () => IndexRead,
  { query, session, timeZone }: InsightsQuestion,
  machine: string | null,
  mayRead?: (ferret: string) => boolean,
): AnalyticsResponse {
  if (session?.trim() === '') throw new ApiError(400, 'insights session must name one ferret', 'invalid_query');
  const source = session === undefined ? query : scopeAnalyticsQuery(query, session);
  if (session !== undefined && mayRead?.(session) === false)
    throw new ApiError(403, 'a ferret reads the usage of itself and its own helpers only', 'forbidden');
  try {
    // Parsed before the index is read: a query nobody can answer costs no table scan.
    parseAnalyticsQuery(source);
    return answer(mayRead === undefined ? read() : narrowed(read(), mayRead), source, timeZone, machine);
  } catch (error) {
    if (!(error instanceof AnalyticsQueryError)) throw error;
    const code = error instanceof AnalyticsGroupLimitError ? ANALYTICS_TOO_MANY_GROUPS_CODE : 'invalid_query';
    throw new ApiError(400, error.message, code);
  }
}

const foldersOf = (path: string): readonly string[] | undefined =>
  path.startsWith('/') ? path.split('/').filter(part => part !== '') : undefined;

/** What the sessions begun today cost, everywhere or under some folders. `unknown` says why there is no answer. */
export function spentToday(
  { rows, now }: Pick<IndexRead, 'rows' | 'now'>,
  { folders, tz }: SpentTodayRequest,
): SpentToday {
  if (!isInsightsZone(tz)) return { unknown: `${JSON.stringify(tz)} is not an IANA time zone` };
  if (folders?.length === 0) return { unknown: 'no folder was named' };
  if ((folders?.length ?? 0) > SPENT_TODAY_MAX_FOLDERS)
    return { unknown: `more than ${String(SPENT_TODAY_MAX_FOLDERS)} folders were named` };
  const relative = folders?.find(folder => foldersOf(folder) === undefined);
  if (relative !== undefined) return { unknown: `${JSON.stringify(relative)} is not an absolute folder` };

  const roots = folders?.map(folder => foldersOf(folder) ?? []);
  const today = zonedDay(now, tz);
  const counted = rows.filter(row => {
    if ((row.createdAt === null ? row.day : zonedDay(row.createdAt, tz)) !== today) return false;
    const path = foldersOf(row.cwd ?? '');
    // Whole folder names, so `/work/app` does not take in `/work/app-two`.
    return (
      roots === undefined || (path !== undefined && roots.some(root => root.every((part, at) => path[at] === part)))
    );
  });
  return {
    micros: counted.reduce((sum, row) => sum + Math.round(row.equivalentApiCostUsdMicros ?? 0), 0),
    unpriced: counted.filter(row => row.equivalentApiCostUsdMicros === null).length,
  };
}

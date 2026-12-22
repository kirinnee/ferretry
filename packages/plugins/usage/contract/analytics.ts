/** Insights: the query's parsed form, the index's answer, how a metric reads off it, and the schema-4 token convention. */
import { z } from 'zod';
import { InstantSchema, NonNegativeFiniteSchema, NonNegativeIntegerSchema, PositiveIntegerSchema } from './common.ts';

export const AnalyticsAggregationSchema = z.enum(['sum', 'avg', 'min', 'max', 'count']);
export type AnalyticsAggregation = z.infer<typeof AnalyticsAggregationSchema>;

/** `pricing_model` is what a transcript was PRICED against (grouping cost by `model` would mis-attribute it); `purpose` is NULL when none was given, never guessed; `runtime`/`project`/`session` rename `agent`/`repo`/`id`; `machine` is stamped at query time. */
export const AnalyticsLabelSchema = z.enum([
  'id',
  'agent',
  'model',
  'pricing_model',
  'context_window',
  'harness',
  'mode',
  'status',
  'label',
  'cwd',
  'repo',
  'parent',
  'tree',
  'day',
  'week',
  'token_data',
  'purpose',
  'runtime',
  'project',
  'session',
  'machine',
]);
export type AnalyticsLabel = z.infer<typeof AnalyticsLabelSchema>;

/** The unit is the metric's own (USD, seconds, a count), never the measure's storage unit; definitions: docs/insights-query.md. */
export const AnalyticsMetricSchema = z.enum([
  'tokens',
  'tokens_input',
  'tokens_output',
  'tokens_cache_read',
  'tokens_cache_write',
  'tokens_reasoning',
  'cost_usd',
  // The same tokens at the catalog's CURRENT rates; `cost_usd` is what the rate in force when each session ran made them cost.
  'cost_now_usd',
  'turns',
  'sessions',
  'duration_active_seconds',
  'duration_wall_seconds',
  // A RATIO OF SUMS (Σ active time ÷ Σ turns), never an average of per-session ratios, which weighs a one-turn session like a hundred-turn one.
  'duration_active_seconds_per_turn',
]);
export type AnalyticsMetric = z.infer<typeof AnalyticsMetricSchema>;

/** Only `sum` and `avg` answer a ratio metric, and give the same number. */
export const ANALYTICS_RATIO_METRICS: ReadonlySet<AnalyticsMetric> = new Set<AnalyticsMetric>([
  'duration_active_seconds_per_turn',
]);

/** RELATIVE is a rolling window ending when the daemon answers; ABSOLUTE is half-open (`[2026-10-01..2026-10-20]` includes the whole last day); `dates` marks bounds WRITTEN as dates, which a reader's zone moves. */
export const AnalyticsRangeSchema = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('relative'), seconds: PositiveIntegerSchema }),
    z.object({
      kind: z.literal('absolute'),
      from: InstantSchema,
      to: InstantSchema,
      dates: z.object({ from: z.boolean(), to: z.boolean() }).optional(),
    }),
  ])
  .superRefine((value, context) => {
    if (value.kind !== 'absolute') return;
    // One date bound and one instant bound are ordered on the READER'S clock, which the daemon applies; only the rest is checked here.
    const mixed = value.dates !== undefined && value.dates.from !== value.dates.to;
    if (!mixed && !(Date.parse(value.from) < Date.parse(value.to)))
      context.addIssue({ code: 'custom', message: 'range must end after it starts', path: ['to'] });
    if (value.dates === undefined) return;
    for (const end of ['from', 'to'] as const)
      if (value.dates[end] && Date.parse(value[end]) % 86_400_000 !== 0)
        context.addIssue({ code: 'custom', message: 'a date bound must be a UTC midnight', path: ['dates', end] });
  });
export type AnalyticsRange = z.infer<typeof AnalyticsRangeSchema>;

export const AnalyticsMatcherSchema = z.object({
  label: AnalyticsLabelSchema,
  op: z.enum(['=', '=~']),
  value: z.string(),
  wildcard: z.boolean(),
});
export type AnalyticsMatcher = z.infer<typeof AnalyticsMatcherSchema>;

const queryShape = {
  aggregation: AnalyticsAggregationSchema.optional(),
  metric: AnalyticsMetricSchema.optional(),
  groupBy: z.array(AnalyticsLabelSchema),
  matchers: z.array(AnalyticsMatcherSchema),
  range: AnalyticsRangeSchema.optional(),
};
export const ParsedAnalyticsQuerySchema = z.object({ source: z.string(), canonical: z.string(), ...queryShape });
export type ParsedAnalyticsQuery = z.infer<typeof ParsedAnalyticsQuerySchema>;

/** `known` of `total` sessions stated a figure; `knownSum` is a sum's lower bound ("at least"), present only when `value` is null. */
export const AnalyticsMeasureSchema = z
  .object({
    value: z.number().finite().nullable(),
    known: NonNegativeIntegerSchema,
    total: NonNegativeIntegerSchema,
    knownSum: z.number().finite().nonnegative().optional(),
  })
  .superRefine((value, context) => {
    if (value.known > value.total)
      context.addIssue({ code: 'custom', message: 'known may not exceed total', path: ['known'] });
  });
export type AnalyticsMeasure = z.infer<typeof AnalyticsMeasureSchema>;

export const AnalyticsRatesSchema = z.object({
  stall: NonNegativeFiniteSchema.max(100),
  failure: NonNegativeFiniteSchema.max(100),
  completion: NonNegativeFiniteSchema.max(100),
});
export type AnalyticsRates = z.infer<typeof AnalyticsRatesSchema>;

const Unknown = { value: null, known: 0, total: 0 };

/** `activeDurationMs` and the current-cost measure DEFAULT on read to an unknown measure: an older daemon's silence is no evidence, never a zero. */
export const AnalyticsAggregateResultSchema = z.object({
  labels: z.record(z.string(), z.string().nullable()),
  sessions: NonNegativeIntegerSchema,
  rates: AnalyticsRatesSchema,
  tokens: AnalyticsMeasureSchema,
  inputTokens: AnalyticsMeasureSchema,
  outputTokens: AnalyticsMeasureSchema,
  cachedInputTokens: AnalyticsMeasureSchema,
  cacheWriteInputTokens: AnalyticsMeasureSchema,
  cacheWrite5mInputTokens: AnalyticsMeasureSchema,
  cacheWrite1hInputTokens: AnalyticsMeasureSchema,
  reasoningTokens: AnalyticsMeasureSchema,
  equivalentApiCostUsdMicros: AnalyticsMeasureSchema,
  equivalentApiCostCurrentUsdMicros: AnalyticsMeasureSchema.default(Unknown),
  turns: AnalyticsMeasureSchema,
  /** Session finish − start, ms. */
  durationMs: AnalyticsMeasureSchema,
  /** Σ over the turns of (last record − prompt), ms, from the transcript's own timestamps. */
  activeDurationMs: AnalyticsMeasureSchema.default(Unknown),
  timeToFirstOutputMs: AnalyticsMeasureSchema,
  contextEndPercent: AnalyticsMeasureSchema,
  /** A count per reason the sessions without a cost have none; sums to the cost measure's `total - known`. */
  costGaps: z.record(z.string(), PositiveIntegerSchema).optional(),
});
export type AnalyticsAggregateResult = z.infer<typeof AnalyticsAggregateResultSchema>;

const Figure = z.number().finite().nonnegative().nullable();

export const AnalyticsRawSessionSchema = z.object({
  id: z.string().min(1),
  agent: z.string().nullable(),
  model: z.string().nullable(),
  contextWindow: NonNegativeIntegerSchema.nullable(),
  harness: z.string().nullable(),
  mode: z.string().nullable(),
  status: z.string().nullable(),
  label: z.string().nullable(),
  cwd: z.string().nullable(),
  parent: z.string().nullable(),
  tree: z.string().nullable().optional(),
  purpose: z.string().nullable().optional(),
  day: z.string().nullable(),
  week: z.string().nullable(),
  createdAt: InstantSchema.nullable(),
  pricingModel: z.string().nullable(),
  equivalentApiCostUsdMicros: Figure,
  /** Priced at the catalog's current rates, stamped when the query ran and never stored. */
  equivalentApiCostCurrentUsdMicros: Figure.optional(),
  tokens: Figure,
  inputTokens: Figure,
  outputTokens: Figure,
  cachedInputTokens: Figure,
  cacheWriteInputTokens: Figure,
  cacheWrite5mInputTokens: Figure,
  cacheWrite1hInputTokens: Figure,
  /** A SUBSET of `outputTokens` (already in it and in `tokens`); the cache counts are separate from `inputTokens`. Null is not zero. */
  reasoningTokens: Figure,
  /** Why this session has no cost; absent from a daemon that predates it, which reads as "no reason given", never "priced". */
  costGap: z.string().nullable().optional(),
  turns: Figure,
  durationMs: Figure,
  activeDurationMs: Figure.default(null),
  /** The daemon that answered for this row, stamped when the query ran. */
  machine: z.string().nullable().default(null),
  timeToFirstOutputMs: Figure,
  contextEndPercent: z.number().finite().min(0).max(100).nullable(),
  stalled: z.boolean(),
  failed: z.boolean(),
  completed: z.boolean(),
});
export type AnalyticsRawSession = z.infer<typeof AnalyticsRawSessionSchema>;

export const AnalyticsIndexStatusSchema = z.object({
  schemaVersion: z.number().int().positive(),
  sessions: NonNegativeIntegerSchema,
  tokenSessions: NonNegativeIntegerSchema,
  transcriptSources: NonNegativeIntegerSchema,
  indexedTranscriptSources: NonNegativeIntegerSchema,
  // The next three describe the daemon's refresh work across EVERY ferret, so a lineage-narrowed answer omits them.
  pendingTranscriptSources: NonNegativeIntegerSchema.optional(),
  sourceErrors: NonNegativeIntegerSchema.optional(),
  refreshing: z.boolean().optional(),
  lastTokenRefreshAt: InstantSchema.optional(),
});
export type AnalyticsIndexStatus = z.infer<typeof AnalyticsIndexStatusSchema>;

const responseShape = {
  /** Token convention after client normalization; the index still reports the oldest daemon schema. */
  tokenSchemaVersion: PositiveIntegerSchema.optional(),
  query: z.string(),
  parsed: z.object(queryShape),
  scope: z.object({
    allSessions: z.literal(true),
    indexed: NonNegativeIntegerSchema,
    matched: NonNegativeIntegerSchema,
    /** What a range resolved to when the daemon answered, half-open; present exactly when the query carried a range. */
    window: z.object({ from: InstantSchema, to: InstantSchema }).optional(),
  }),
  index: AnalyticsIndexStatusSchema,
};

export const AnalyticsResponseSchema = z
  .discriminatedUnion('kind', [
    z.object({
      ...responseShape,
      kind: z.literal('aggregate'),
      aggregation: AnalyticsAggregationSchema,
      results: z.array(AnalyticsAggregateResultSchema),
    }),
    z.object({
      ...responseShape,
      kind: z.literal('raw'),
      limit: PositiveIntegerSchema,
      truncated: z.boolean(),
      results: z.array(AnalyticsRawSessionSchema),
    }),
  ])
  .superRefine((value, context) => {
    if (value.scope.matched > value.scope.indexed)
      context.addIssue({ code: 'custom', message: 'matched may not exceed indexed', path: ['scope', 'matched'] });
    if (value.kind === 'aggregate' && value.parsed.aggregation !== value.aggregation)
      context.addIssue({ code: 'custom', message: 'parsed aggregation must match aggregation', path: ['parsed'] });
    if (value.kind === 'raw' && value.parsed.aggregation !== undefined)
      context.addIssue({ code: 'custom', message: 'raw responses may not carry an aggregation', path: ['parsed'] });
  });
export type AnalyticsResponse = z.infer<typeof AnalyticsResponseSchema>;

/** Every aggregate measure field, derived from the schema so a new measure cannot be missed. */
export type AnalyticsMeasureKey = {
  [K in keyof AnalyticsAggregateResult]-?: NonNullable<AnalyticsAggregateResult[K]> extends AnalyticsMeasure
    ? K
    : never;
}[keyof AnalyticsAggregateResult];

/** Which result field answers each metric and the factor to the metric's unit (a ratio names its denominator in `per`); a metric without an answer is a compile error. */
export const ANALYTICS_METRIC_MEASURES: {
  readonly [M in AnalyticsMetric]: {
    readonly measure: AnalyticsMeasureKey | 'sessions';
    readonly per?: AnalyticsMeasureKey;
    readonly scale: number;
  };
} = {
  tokens: { measure: 'tokens', scale: 1 },
  tokens_input: { measure: 'inputTokens', scale: 1 },
  tokens_output: { measure: 'outputTokens', scale: 1 },
  tokens_cache_read: { measure: 'cachedInputTokens', scale: 1 },
  tokens_cache_write: { measure: 'cacheWriteInputTokens', scale: 1 },
  tokens_reasoning: { measure: 'reasoningTokens', scale: 1 },
  cost_usd: { measure: 'equivalentApiCostUsdMicros', scale: 1e-6 },
  cost_now_usd: { measure: 'equivalentApiCostCurrentUsdMicros', scale: 1e-6 },
  turns: { measure: 'turns', scale: 1 },
  sessions: { measure: 'sessions', scale: 1 },
  duration_active_seconds: { measure: 'activeDurationMs', scale: 1e-3 },
  duration_wall_seconds: { measure: 'durationMs', scale: 1e-3 },
  duration_active_seconds_per_turn: { measure: 'activeDurationMs', per: 'turns', scale: 1e-3 },
};

const ratio = (numerator: number | null, denominator: number | null, scale: number): number | null =>
  numerator === null || denominator === null || denominator === 0 ? null : (numerator / denominator) * scale;

/** One aggregate row's value for a metric, in the metric's unit, or `null` when not known. */
export function analyticsMetricValue(result: AnalyticsAggregateResult, metric: AnalyticsMetric): number | null {
  const { measure, per, scale } = ANALYTICS_METRIC_MEASURES[metric];
  if (measure === 'sessions') return result.sessions;
  if (per !== undefined) {
    // A numerator covering fewer sessions than its denominator (an older machine with no active time) would divide part by whole.
    if (result[measure].total !== result[per].total) return null;
    return ratio(result[measure].value, result[per].value, scale);
  }
  // A measure a machine did not send is unknown, never zero.
  const value = (result[measure] as AnalyticsMeasure | undefined)?.value ?? null;
  return value === null ? null : value * scale;
}

/** One session row's value for a metric, in the metric's unit, or `null` when not known. */
export function analyticsRawMetricValue(row: AnalyticsRawSession, metric: AnalyticsMetric): number | null {
  const { measure, scale } = ANALYTICS_METRIC_MEASURES[metric];
  if (measure === 'sessions') return 1;
  const value = row[measure] ?? null;
  if (ANALYTICS_RATIO_METRICS.has(metric)) return ratio(value, row.turns, scale);
  return value === null ? null : value * scale;
}

// ── Schema-4 token convention ────────────────────────────────────────────────────────────────────

type TokenFields = Pick<
  AnalyticsRawSession,
  'harness' | 'tokens' | 'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'cacheWriteInputTokens'
>;

/** Immutable schema-4 evidence, not the harnesses the running daemon supports. */
const SCHEMA_4_INPUT_CONVENTIONS = new Map<string, 'gross' | 'uncached'>([
  ['codex', 'gross'],
  ['copilot', 'gross'],
  ['claude-code', 'uncached'],
  ['opencode', 'uncached'],
]);

export const ANALYTICS_INCOMPLETE_RANKING =
  'Ranking incomplete: older daemons used different token counts. Update those daemons before comparing the leading sessions.';

/** Converting returned values cannot recover candidates an older daemon sorted or discarded under its old convention. */
export function analyticsRankingIncomplete(response: AnalyticsResponse): boolean {
  if (response.kind !== 'raw' || response.index.schemaVersion >= 5) return false;
  const metric = response.parsed.metric;
  return metric === 'tokens' || metric === 'tokens_input' || metric === 'cost_now_usd';
}

/** Schema 4 stored vendor input unchanged: Codex/Copilot gross (cache included), Claude/OpenCode uncached. */
export function normalizeAnalyticsTokens(
  row: TokenFields,
  schemaVersion: number,
): Pick<TokenFields, 'inputTokens' | 'tokens'> {
  const { inputTokens, tokens, outputTokens, cachedInputTokens, cacheWriteInputTokens } = row;
  if (schemaVersion >= 5 || (cachedInputTokens ?? 0) + (cacheWriteInputTokens ?? 0) === 0)
    return { inputTokens, tokens };
  const unknown = { inputTokens: null, tokens: null };
  const convention = schemaVersion === 4 ? SCHEMA_4_INPUT_CONVENTIONS.get(row.harness ?? '') : undefined;
  if (convention === undefined) return unknown;
  const cache =
    cachedInputTokens === null || cacheWriteInputTokens === null ? null : cachedInputTokens + cacheWriteInputTokens;
  if (convention === 'gross') {
    return {
      inputTokens: inputTokens === null || cache === null ? null : Math.max(0, inputTokens - cache),
      // A gross total already includes the cache, even when a separate count is missing.
      tokens: tokens ?? (inputTokens === null || outputTokens === null ? null : inputTokens + outputTokens),
    };
  }
  if (cache === null) return { inputTokens, tokens: null };
  if (tokens !== null) return { inputTokens, tokens: tokens + cache };
  return {
    inputTokens,
    tokens: inputTokens === null || outputTokens === null ? null : inputTokens + cache + outputTokens,
  };
}

/** Normalize BEFORE an envelope loses its daemon version or joins another answer: legacy aggregates cannot convert input and total, so those become unknown; the version marker keeps repeated fleet merges idempotent. */
export function normalizeAnalyticsResponse<Response extends AnalyticsResponse>(response: Response): Response {
  const version = response.tokenSchemaVersion ?? response.index.schemaVersion;
  if (version >= 5) return response;
  const results =
    response.kind === 'raw'
      ? response.results.map(row => ({
          ...row,
          ...normalizeAnalyticsTokens(row, version),
          equivalentApiCostCurrentUsdMicros: null,
        }))
      : response.results.map(row => {
          if (response.aggregation === 'count') return row;
          const unknown = { value: null, known: 0, total: row.sessions };
          return { ...row, inputTokens: unknown, tokens: unknown, equivalentApiCostCurrentUsdMicros: unknown };
        });
  return { ...response, tokenSchemaVersion: 5, results } as Response;
}

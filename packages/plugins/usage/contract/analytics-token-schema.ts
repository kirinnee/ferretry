import type { AnalyticsRawSession, AnalyticsResponse } from './analytics.ts';

type TokenFields = Pick<
  AnalyticsRawSession,
  'harness' | 'tokens' | 'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'cacheWriteInputTokens'
>;

/** Immutable schema-4 evidence, not the set of harnesses supported by the running daemon. */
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

/** Schema 4 stored vendor input unchanged: Codex/Copilot gross, Claude/OpenCode uncached. */
export function normalizeAnalyticsTokens(
  row: TokenFields,
  schemaVersion: number,
): Pick<TokenFields, 'inputTokens' | 'tokens'> {
  const { inputTokens, tokens, outputTokens, cachedInputTokens, cacheWriteInputTokens } = row;
  if (schemaVersion >= 5 || (cachedInputTokens ?? 0) + (cacheWriteInputTokens ?? 0) === 0)
    return { inputTokens, tokens };
  if (schemaVersion !== 4) return { inputTokens: null, tokens: null };
  const convention = SCHEMA_4_INPUT_CONVENTIONS.get(row.harness ?? '');
  if (convention === undefined) return { inputTokens: null, tokens: null };
  const gross = convention === 'gross';
  const cache =
    cachedInputTokens === null || cacheWriteInputTokens === null ? null : cachedInputTokens + cacheWriteInputTokens;
  const input = gross
    ? inputTokens === null || cache === null
      ? null
      : Math.max(0, inputTokens - cache)
    : inputTokens;
  return {
    inputTokens: input,
    // Gross totals already include the cache, even when a separate count is missing.
    tokens: gross
      ? (tokens ?? (inputTokens === null || outputTokens === null ? null : inputTokens + outputTokens))
      : cache === null
        ? null
        : tokens !== null
          ? tokens + cache
          : input === null || outputTokens === null
            ? null
            : input + cache + outputTokens,
  };
}

/**
 * Normalize BEFORE an envelope loses its daemon version, or joins another daemon's answer.
 * Historical prices and independently named cache/output counts survive. Legacy aggregates lack the
 * per-session harness evidence to convert input/total (min/max cannot subtract separate extrema either),
 * so those measures and current repricing become unknown. A marker makes repeated fleet merges idempotent.
 */
export function normalizeAnalyticsResponse<Response extends AnalyticsResponse>(response: Response): Response {
  const version = response.tokenSchemaVersion ?? response.index.schemaVersion;
  if (version >= 5) return response;
  const results =
    response.kind === 'raw'
      ? response.results.map(row => ({
          ...row,
          ...normalizeAnalyticsTokens(row, version),
          // A legacy daemon repriced under its own convention; only its historical price is evidence.
          equivalentApiCostCurrentUsdMicros: null,
        }))
      : response.results.map(row => {
          if (response.aggregation === 'count') return row;
          const unknown = { value: null, known: 0, total: row.sessions };
          return { ...row, inputTokens: unknown, tokens: unknown, equivalentApiCostCurrentUsdMicros: unknown };
        });
  return { ...response, tokenSchemaVersion: 5, results } as Response;
}

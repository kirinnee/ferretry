/**
 * The single response renderer shared by the analytics destinations.
 *
 * It deliberately derives every displayed value from the response supplied by
 * the daemon that the host selected at runtime. In particular, unknown pricing
 * stays unknown instead of being silently represented as a zero-cost result.
 */
import {
  ANALYTICS_TOO_MANY_GROUPS_CODE,
  type AnalyticsMetric,
  type AnalyticsRawSession,
  type AnalyticsResponse,
  analyticsRawMetricValue,
  costFloorReason,
  notCountedAgainLine,
  oldCountsOf,
} from '../../../contract/index.ts';
import { useOptionalRouter } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';

import { DaemonCallError } from '../../shell.ts';
import { ANALYTICS_INCOMPLETE_RANKING, analyticsRankingIncomplete } from '../../../contract/analytics-token-schema.ts';
import { AnalyticsQueryChart } from './analytics-query-chart.tsx';
import {
  ANALYTICS_METRIC_LABELS,
  AnalyticsResultTable,
  formatMetricMeasure,
  formatUsdMicros,
} from './analytics-result-table.tsx';

/**
 * What one machine's refusal means, in words a person can act on.
 *
 * A too-wide query is a typed refusal and says what to narrow; an index still catching up says so.
 */
export const analyticsErrorMessage = (error: unknown): string => {
  if (error instanceof DaemonCallError && error.status === 503)
    return 'Insights index is unavailable while the daemon catches up (503).';
  if (error instanceof DaemonCallError && error.code === ANALYTICS_TOO_MANY_GROUPS_CODE)
    return `${error.message}. Narrow it with a matcher such as {model=…} or {project=…}, a shorter range, or fewer \`by\` labels.`;
  return error instanceof Error ? error.message : String(error);
};

const rawEquivalentCost = (row: AnalyticsRawSession): string => {
  const value = row.equivalentApiCostUsdMicros;
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? `${costFloorReason(row) === undefined ? '' : '≥ '}${formatUsdMicros(BigInt(value))}`
    : 'No list price';
};

const rawValue = (row: AnalyticsRawSession, metric: AnalyticsMetric | undefined): string => {
  if (metric === undefined) return rawEquivalentCost(row);
  const value = analyticsRawMetricValue(row, metric);
  const floor = costFloorReason(row);
  return formatMetricMeasure(
    metric,
    { value, known: value === null ? 0 : 1, total: 1 },
    floor === undefined ? undefined : { [floor]: 1 },
  );
};

/**
 * Renders exactly one daemon response. Hosts own query execution and must pass
 * a response from their current DaemonConnection, preventing cross-daemon
 * caches or requests from entering this presentation layer.
 */
export function AnalyticsResponseView({
  response,
  chart = false,
  sessionHref,
}: {
  readonly response: AnalyticsResponse;
  /** Draw the chart of the result above its table. */
  readonly chart?: boolean;
  /** Where a session row opens; without it a row names its session without a link. */
  readonly sessionHref?: (row: AnalyticsRawSession) => string;
}) {
  const router = useOptionalRouter();
  const metric = response.parsed.metric;
  const recount = notCountedAgainLine(oldCountsOf(response.scope));
  const scope = (
    <p className="m-0 text-meta text-muted">
      {response.scope.matched} of {response.scope.indexed} session{response.scope.indexed === 1 ? '' : 's'} matched
      {recount === null ? null : <span data-analytics-recount="">. {recount}</span>}
    </p>
  );
  if (response.kind === 'aggregate') {
    return (
      <div className="grid min-w-0 gap-xs">
        {scope}
        {chart && <AnalyticsQueryChart response={response} />}
        <AnalyticsResultTable
          response={response}
          caption={`Result for ${response.query}`}
          metric={response.parsed.metric}
        />
      </div>
    );
  }

  return (
    <div className="grid min-w-0 gap-xs">
      {scope}
      {analyticsRankingIncomplete(response) ? (
        <p role="status" className="m-0 text-meta text-warn">
          {ANALYTICS_INCOMPLETE_RANKING}
        </p>
      ) : (
        response.truncated && (
          <p role="status" className="m-0 text-meta text-warn">
            Showing the server-capped result; this query is truncated.
          </p>
        )
      )}
      {response.results.length === 0 ? (
        <p className="m-0 rounded-control border border-border-soft bg-surface px-3 py-3 text-cell text-muted">
          No indexed session matched this query.
        </p>
      ) : (
        response.results.map(row => (
          <div
            key={row.id}
            className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 rounded-panel border border-border-soft bg-surface px-panel py-2 text-cell"
          >
            {sessionHref ? (
              <RouteLink
                to={sessionHref(row)}
                {...(router ? { onNavigate: router.navigate } : {})}
                className="mono min-w-0 truncate text-2xs text-accent hover:underline"
                data-raw-session={row.id}
              >
                {row.label ?? row.id}
              </RouteLink>
            ) : (
              <span className="mono truncate text-2xs text-accent">{row.id}</span>
            )}
            <span className="text-right font-medium tabular-nums text-fg">{rawValue(row, metric)}</span>
            <span className="text-muted">
              {row.model ?? 'model unknown'} · {row.status ?? 'status unknown'} · {row.tokens ?? 'tokens unknown'}{' '}
              tokens
            </span>
            <span className="text-right text-2xs text-faint">
              {metric ? ANALYTICS_METRIC_LABELS[metric] : 'Equivalent API cost'}
            </span>
          </div>
        ))
      )}
    </div>
  );
}

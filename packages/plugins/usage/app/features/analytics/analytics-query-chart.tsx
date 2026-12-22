/**
 * The chart of a query result: ONE metric, drawn with the shared metric chart. A result with a day or week
 * in its grouping is a TREND — bars in time order, one stacked series per other group (see
 * `analytics-trend-points.ts`); any other grouping is a set of bars, biggest first.
 */

import type { AnalyticsMeasure, AnalyticsMetric } from '../../../contract/index.ts';
import {
  AnalyticsMetricChart,
  DonutChart,
  type DonutSlice,
  type MetricChartPoint,
  useDataView,
} from '@ferretry/app/ui';
import { ChartBox, NEUTRAL_TONE } from './analytics-cool.tsx';
import { isTrend, trendChartModel } from './analytics-trend-points.ts';
import { durationAxisTicks, formatAxisDuration } from './analytics-overview.ts';
import {
  ANALYTICS_METRIC_LABELS,
  type AnalyticsAggregateResponse,
  analyticsMetricMeasure,
  formatMetricMeasure,
} from './analytics-result-table.tsx';

/** The most bars a categorical chart draws; the table below still lists every group. */
export const QUERY_CHART_MAX_BARS = 12;

/**
 * The metrics whose figures ADD UP across groups, so the groups are parts of one whole. An explicit list: a metric added
 * later is "not additive" (it keeps its bars) until someone says it adds up here. A session is in exactly one group of
 * a single `by` label (the daemon groups on one value per label), so even a count of sessions does not double count.
 */
const ADDITIVE_METRICS: ReadonlySet<AnalyticsMetric> = new Set<AnalyticsMetric>([
  'cost_usd',
  'cost_now_usd',
  'tokens',
  'tokens_input',
  'tokens_output',
  'tokens_cache_read',
  'tokens_cache_write',
  'tokens_reasoning',
  'turns',
  'sessions',
]);

/** The most slices a donut draws: past this, the smallest fold into "other N" (the table under it lists every group). */
const QUERY_DONUT_MAX_SLICES = 6;

/** What a group states: its whole value, else the lower bound of the sessions that did; `null` when none did. */
const figureOf = (measure: AnalyticsMeasure): number | null =>
  measure.known === 0 && measure.total > 0 ? null : (measure.value ?? measure.knownSum ?? null);

/**
 * Whether Cool draws this result as a donut: a total that adds up, split one way, not over time, in 2 or more groups.
 * "Not truncated" holds by construction: an AGGREGATE answer is never cut short (only a raw answer carries `truncated`);
 * a query with more groups than the daemon allows is refused with `too_many_groups` and has no result to draw.
 */
export const queryDonutApplies = (response: AnalyticsAggregateResponse): boolean => {
  const metric = queryChartMetric(response);
  const adds =
    response.aggregation === 'count'
      ? metric === 'sessions'
      : response.aggregation === 'sum' && ADDITIVE_METRICS.has(metric);
  return (
    adds &&
    response.parsed.groupBy.length === 1 &&
    !isTrend(response) &&
    response.results.length >= 2 &&
    // A result nothing states a figure for has no ring to draw: the bars say so.
    response.results.some(result => figureOf(analyticsMetricMeasure(result, metric)) !== null)
  );
};

interface DonutPart {
  readonly label: string;
  readonly measure: AnalyticsMeasure;
  /** The "other N" part. */
  readonly other?: true;
}

const foldParts = (parts: readonly DonutPart[]): readonly DonutPart[] => {
  const ranked = [...parts].sort((left, right) => (figureOf(right.measure) ?? -1) - (figureOf(left.measure) ?? -1));
  if (ranked.length <= QUERY_DONUT_MAX_SLICES) return ranked;
  const shown = ranked.slice(0, QUERY_DONUT_MAX_SLICES - 1);
  const folded = ranked.slice(QUERY_DONUT_MAX_SLICES - 1);
  const known = folded.reduce((sum, part) => sum + part.measure.known, 0);
  const total = folded.reduce((sum, part) => sum + part.measure.total, 0);
  const sum = folded.reduce((acc, part) => acc + (figureOf(part.measure) ?? 0), 0);
  return [
    ...shown,
    {
      other: true,
      label: `other ${String(folded.length)}`,
      measure: { value: known < total ? null : sum, known, total, knownSum: sum },
    },
  ];
};

function QueryDonut({
  response,
  metric,
}: {
  readonly response: AnalyticsAggregateResponse;
  readonly metric: AnalyticsMetric;
}) {
  const parts = foldParts(
    response.results.map(result => ({
      label: pointLabel(result.labels),
      measure: analyticsMetricMeasure(result, metric),
    })),
  );
  const drawn = parts.filter(part => figureOf(part.measure) !== null);
  const partial = parts.some(part => part.measure.known < part.measure.total);
  const slices: DonutSlice[] = parts.map((part, index) => {
    const figure = figureOf(part.measure);
    return {
      key: `${String(index)}:${part.label}`,
      label: part.label,
      value: figure ?? 0,
      text: formatMetricMeasure(metric, part.measure),
      ...(figure === null ? { share: '—' } : {}),
      ...(figure === null || part.other === true ? { tone: NEUTRAL_TONE } : {}),
    };
  });
  return (
    <ChartBox>
      <DonutChart
        centre={{
          value: drawn.reduce((sum, part) => sum + (figureOf(part.measure) ?? 0), 0),
          label: ANALYTICS_METRIC_LABELS[metric],
        }}
        format={value => `${partial ? '≥ ' : ''}${formatMetricMeasure(metric, { value, known: 1, total: 1 })}`}
        hideTitle
        note={
          partial
            ? 'Some sessions are unknown, so a group is at least what is shown; a group with no figure is listed and left out of the ring.'
            : undefined
        }
        slices={slices}
        title={ANALYTICS_METRIC_LABELS[metric]}
      />
    </ChartBox>
  );
}

/** The metric a result is drawn for: the one asked for, else cost (sessions for a count). */
export const queryChartMetric = (response: AnalyticsAggregateResponse): AnalyticsMetric =>
  response.parsed.metric ?? (response.aggregation === 'count' ? 'sessions' : 'cost_usd');

const pointLabel = (labels: Readonly<Record<string, string | null>>): string =>
  Object.values(labels)
    .map(value => value ?? 'unknown')
    .join(' · ') || 'All sessions';

/** One bar per group; a group the metric is not fully known for is flagged as a lower bound. */
export const queryChartPoints = (response: AnalyticsAggregateResponse, metric: AnalyticsMetric): MetricChartPoint[] => {
  const points = response.results.map((result, index): MetricChartPoint => {
    const measure = analyticsMetricMeasure(result, metric);
    // A group some sessions could not state still draws what the others did, hatched as a lower bound.
    const value = measure.value ?? measure.knownSum ?? 0;
    const label = pointLabel(result.labels);
    return {
      key: `${index}:${label}`,
      label,
      values: [value],
      flagged: measure.known < measure.total,
      empty: measure.value === 0 && measure.known === measure.total,
      readout: `${label} · ${formatMetricMeasure(metric, measure)}`,
    };
  });
  return points.sort((left, right) => (right.values[0] ?? 0) - (left.values[0] ?? 0)).slice(0, QUERY_CHART_MAX_BARS);
};

export function AnalyticsQueryChart({ response }: { readonly response: AnalyticsAggregateResponse }) {
  const cool = useDataView() === 'cool';
  const metric = queryChartMetric(response);
  if (cool && queryDonutApplies(response)) return <QueryDonut metric={metric} response={response} />;
  const trend = isTrend(response);
  const { series, points } = trend
    ? trendChartModel(response, metric)
    : {
        series: [{ key: metric, label: ANALYTICS_METRIC_LABELS[metric], tone: 'accent' as const }],
        points: queryChartPoints(response, metric),
      };
  if (points.length === 0) return null;
  // Model ids and the like are too long to sit flat under a bar; a date is short and stays flat.
  const rotateLabels = !trend && points.some(point => point.label.length > 6);
  const isDuration = metric.startsWith('duration_');
  const format = (value: number) => formatMetricMeasure(metric, { value, known: 1, total: 1 });
  return (
    <AnalyticsMetricChart
      title={ANALYTICS_METRIC_LABELS[metric]}
      series={series}
      points={points}
      rotateLabels={rotateLabels}
      {...(trend ? { resting: 'last' as const } : {})}
      format={format}
      {...(isDuration ? { formatAxis: formatAxisDuration, axisTicks: durationAxisTicks } : {})}
      flagNote={
        metric === 'cost_usd' || metric === 'cost_now_usd'
          ? 'at least — some sessions are unpriced'
          : 'at least — some sessions are unknown'
      }
      emptyText="Nothing to draw: every value is zero."
    />
  );
}

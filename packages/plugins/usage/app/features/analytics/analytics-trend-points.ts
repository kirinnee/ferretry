/**
 * A time series from an aggregate answer: one bar per day (or week), one stacked series per other group. Honest by rule:
 * a day with no sessions is a known zero (sum and count only; an average of nothing is not zero), a bar some sessions could
 * not state keeps the hatched lower-bound cap and reads "at least", and at most four series are drawn (three, then "Other").
 */
import type { AnalyticsMeasure, AnalyticsMetric } from '../../../contract/index.ts';
import type { MetricChartPoint, MetricChartSeries, MetricChartTone } from '@ferretry/app/ui';
import {
  type AnalyticsAggregateResponse,
  analyticsMetricMeasure,
  formatMetricMeasure,
} from './analytics-result-table.tsx';
import { isAdditive, isTimeLabel } from './analytics-query-trend.ts';

const TONES: readonly MetricChartTone[] = ['accent', 'ok', 'pend', 'info'];
const OTHER = 'Other';
/** How a series with no value for a label is spelled; a real value "unknown" keeps its own spelling. */
const MISSING = 'unknown (none)';
const DAY_MS = 86_400_000;
/** More buckets than a chart can show a bar each for; a longer fill is left as the answer's own days. */
const MAX_FILLED_BUCKETS = 400;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** An ISO week key, "2026-W42", which is how the daemon names a week bucket. */
const ISO_WEEK = /^(\d{4})-W(\d{2})$/;

/** The time label the answer is bucketed by, or undefined when it is not a time series. */
const trendBucketLabel = (response: AnalyticsAggregateResponse): 'day' | 'week' | undefined =>
  response.parsed.groupBy.find(isTimeLabel);

/** Whether an answer is drawn as a trend: it has a time label, and anything else it is split by can stack. */
export const isTrend = (response: AnalyticsAggregateResponse): boolean => {
  const bucket = trendBucketLabel(response);
  if (bucket === undefined) return false;
  const others = response.parsed.groupBy.filter(label => label !== bucket);
  return others.length === 0 || isAdditive(response.aggregation, response.parsed.metric);
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/**
 * The x-axis label of a bucket. A day is its MM-DD. A week is "W42" (an ISO week key) or its Monday as
 * "Sep 15" (a date key): a phone gives a week's bar about six characters, and "2026-W42" truncated to
 * "2026-…" made five weeks read alike. The year is added ("W01 '27") only on the first bucket and where it
 * changes, so a year boundary is never ambiguous. The bucket key and the hover readout keep the full key.
 */
const bucketLabel = (date: string, bucket: 'day' | 'week', previous: string | undefined): string => {
  const iso = bucket === 'week' ? ISO_WEEK.exec(date) : null;
  if (!iso && !DATE.test(date)) return date;
  if (bucket === 'day') return date.slice(5);
  const year = date.slice(0, 4);
  const text = iso ? `W${iso[2]}` : `${MONTHS[Number(date.slice(5, 7)) - 1]} ${Number(date.slice(8))}`;
  return previous === undefined || previous.slice(0, 4) !== year ? `${text} '${year.slice(2)}` : text;
};

const shiftDate = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** Every bucket from the first to the last, step by step, or the buckets as given when they are not dates. */
const filledBuckets = (present: readonly string[], step: number): readonly string[] => {
  const first = present[0];
  const last = present.at(-1);
  if (first === undefined || last === undefined || !present.every(bucket => DATE.test(bucket))) return present;
  const span = Math.round((Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / DAY_MS / step) + 1;
  if (span > MAX_FILLED_BUCKETS) return present;
  return Array.from({ length: span }, (_, index) => shiftDate(first, index * step));
};

/** What a bar draws for a measure: its value, else the lower bound it adds up to, else nothing. */
const drawn = (measure: AnalyticsMeasure): number => measure.value ?? measure.knownSum ?? 0;

/** Some sessions could not state the figure, or none could. */
const isPartial = (measure: AnalyticsMeasure): boolean => measure.known < measure.total || measure.value === null;

/** Measures added together: exact when every part is, else the lower bound the stated parts add up to. */
const addMeasures = (measures: readonly AnalyticsMeasure[]): AnalyticsMeasure => {
  const known = measures.reduce((sum, measure) => sum + measure.known, 0);
  const total = measures.reduce((sum, measure) => sum + measure.total, 0);
  const stated = measures.reduce((sum, measure) => sum + drawn(measure), 0);
  if (measures.every(measure => measure.value !== null)) return { value: stated, known, total };
  const any = measures.some(measure => measure.value !== null || measure.knownSum !== undefined);
  return { value: null, known, total, ...(any ? { knownSum: stated } : {}) };
};

interface Series {
  readonly key: string;
  readonly name: string;
  readonly cells: ReadonlyMap<string, AnalyticsMeasure>;
}

/** The chart series and bars for a trend answer, in time order; empty when the answer has nothing. */
export const trendChartModel = (
  response: AnalyticsAggregateResponse,
  metric: AnalyticsMetric,
): { readonly series: readonly MetricChartSeries[]; readonly points: readonly MetricChartPoint[] } => {
  const none = { series: [], points: [] };
  const bucket = trendBucketLabel(response);
  if (bucket === undefined) return none;
  const others = response.parsed.groupBy.filter(label => label !== bucket);
  // A series is its tuple of label values, so a missing label is not the text "unknown".
  const byKey = new Map<string, { name: string; cells: Map<string, AnalyticsMeasure> }>();
  for (const result of response.results) {
    const when = result.labels[bucket];
    if (when === null || when === undefined) continue;
    const values = others.map(label => result.labels[label] ?? null);
    const key = JSON.stringify(values);
    const entry = byKey.get(key) ?? { name: values.map(value => value ?? MISSING).join(' · '), cells: new Map() };
    entry.cells.set(when, analyticsMetricMeasure(result, metric));
    byKey.set(key, entry);
  }
  const present = [...new Set([...byKey.values()].flatMap(({ cells }) => [...cells.keys()]))].sort();
  if (present.length === 0) return none;
  const buckets = isAdditive(response.aggregation, metric)
    ? filledBuckets(present, bucket === 'week' ? 7 : 1)
    : present;

  // The biggest series first; beyond four, the rest are summed into one.
  const size = ({ cells }: Series): number => [...cells.values()].reduce((sum, cell) => sum + drawn(cell), 0);
  const ranked: Series[] = [...byKey].map(([key, entry]) => ({ key, ...entry }));
  ranked.sort((a, b) => size(b) - size(a) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  const kept = ranked.length > TONES.length ? ranked.slice(0, TONES.length - 1) : ranked;
  const columns: Series[] = kept.map(entry => (others.length === 0 ? { ...entry, key: metric } : entry));
  const rest = ranked.slice(kept.length);
  if (rest.length > 0) {
    const parts = new Map<string, AnalyticsMeasure[]>();
    for (const { cells } of rest) for (const [when, cell] of cells) parts.set(when, [...(parts.get(when) ?? []), cell]);
    // A tuple key is a JSON array, so "Other" can never be the key of a real series.
    columns.push({
      key: OTHER,
      name: OTHER,
      cells: new Map([...parts].map(([when, list]) => [when, addMeasures(list)])),
    });
  }
  const series = columns.map(
    (column, index): MetricChartSeries => ({
      key: column.key,
      label: column.name || 'All sessions',
      tone: TONES[index] ?? 'accent',
    }),
  );

  // A bucket a series has no row for is a known zero (only an additive trend is filled to have them).
  const NONE: AnalyticsMeasure = { value: 0, known: 1, total: 1 };
  const points = buckets.map((when, position): MetricChartPoint => {
    const measures = columns.map(column => column.cells.get(when) ?? NONE);
    const texts = measures.map(measure => formatMetricMeasure(metric, measure));
    const label = bucketLabel(when, bucket, buckets[position - 1]);
    // The hover line names a week by its full Monday date; the axis label is the short one.
    const named = bucket === 'week' && (DATE.test(when) || ISO_WEEK.test(when)) ? `week of ${when}` : label;
    const parts = series.length > 1 ? series.map((entry, index) => `${entry.label} ${texts[index]}`).join(' · ') : '';
    return {
      key: when,
      label,
      values: measures.map(drawn),
      texts,
      flagged: measures.some(isPartial),
      empty: measures.every(measure => measure.value === 0 && !isPartial(measure)),
      readout: `${named} · ${parts === '' ? texts[0] : parts}`,
    };
  });
  return { series, points };
};

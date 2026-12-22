import { RadarChart, vizTone } from '@ferretry/app/ui';
import type { COMPARE_METRICS, ContextAnalysis } from '../../../contract/index.ts';
import { percentText, tokensText, usdText } from './format.ts';

type MetricKey = (typeof COMPARE_METRICS)[number];
type Compare = Extract<ContextAnalysis['compare'], { status: 'ok' }>;

/** Each measure turned so that further out always costs more: a cache hit becomes the share NOT served from the cache. */
const MEASURES: Record<MetricKey, { label: string; value: (raw: number) => number; text: (value: number) => string }> =
  {
    inPerTurn: { label: 'Tokens in per turn', value: raw => raw, text: tokensText },
    cacheHitPercent: { label: 'Input not from cache', value: raw => 100 - raw, text: percentText },
    costPerTurnUsdMicros: { label: 'Cost per turn', value: raw => raw, text: usdText },
  };

const NO_MEDIAN = 'no multiple (the median is 0)';

/**
 * THIS SCOPE AGAINST YOUR MIDDLE PACK, as a radar: each measure as a multiple of the median, so the median is the ring at
 * 1x. A median of 0 or a figure that is not known cannot be a multiple, so it is left out of the shape and said in words.
 */
export function CompareRadar({
  compare,
  scope,
}: {
  readonly compare: Compare;
  readonly scope: ContextAnalysis['scope'];
}) {
  const rows = compare.metrics.map(metric => {
    const measure = MEASURES[metric.key];
    const median = measure.value(metric.median);
    const pack = metric.thisPack === null ? null : measure.value(metric.thisPack);
    const multiple = pack === null || median <= 0 ? null : pack / median;
    return { measure, median, pack, multiple };
  });
  const axes = compare.metrics.map((metric, index) => {
    const max = Math.max(2, Math.ceil((rows[index]?.multiple ?? 0) * 2) / 2);
    return { key: metric.key, label: MEASURES[metric.key].label, max, maxText: `${max.toFixed(1)}x the median` };
  });
  const times = (multiple: number): string => `${multiple.toFixed(1)}x`;
  return (
    <RadarChart
      axes={axes}
      items={[
        {
          key: 'this',
          label: scope === 'pack' ? 'This pack' : 'This ferret',
          tone: vizTone(0),
          values: rows.map(row => row.multiple),
          texts: rows.map(row =>
            row.multiple !== null && row.pack !== null
              ? `${times(row.multiple)} · ${row.measure.text(row.pack)}`
              : row.pack === null
                ? 'not known'
                : NO_MEDIAN,
          ),
        },
      ]}
      note="Each axis is a multiple of your median, with its own outer edge. Further out always costs more: a cache hit is shown as the share not served from the cache (100 minus the hit), for this scope and for the median."
      ring={{
        label: `Median of ${String(compare.packs)} packs`,
        values: rows.map(row => (row.median > 0 ? 1 : null)),
        texts: rows.map(row => (row.median > 0 ? `1.0x · ${row.measure.text(row.median)}` : NO_MEDIAN)),
      }}
      title="This scope against the median"
    />
  );
}

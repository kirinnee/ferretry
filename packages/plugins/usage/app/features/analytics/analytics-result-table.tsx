/** An aggregate answer as a sortable table (a list on a phone): every figure says how much of it is known. */
import { cn } from '@ferretry/app/ui';
import { ArrowDown, ArrowDownUp, ArrowUp } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  ANALYTICS_METRIC_MEASURES,
  ANALYTICS_RATIO_METRICS,
  type AnalyticsAggregateResult,
  type AnalyticsMeasure,
  type AnalyticsMetric,
  type AnalyticsResponse,
  analyticsMetricValue,
} from '../../../contract/index.ts';
import { browserClock } from '../../shell.ts';
import {
  type AnalyticsCostGaps,
  costGapEntries,
  costGapReason,
  sumCostGaps,
  unpricedLabel,
} from './analytics-cost-gaps.ts';
import { formatDollars } from './analytics-overview.ts';

export type AnalyticsAggregateResponse = Extract<AnalyticsResponse, { readonly kind: 'aggregate' }>;
type Direction = 'asc' | 'desc';
type Sort = { readonly key: string; readonly direction: Direction };
type Fmt = (measure: AnalyticsMeasure) => string;

const UNKNOWN: AnalyticsMeasure = { value: null, known: 0, total: 0 };
const NUMBER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const isCost = (metric: AnalyticsMetric): boolean => metric === 'cost_usd' || metric === 'cost_now_usd';
/** What a measure shows and sorts by: its value, else the sum of what is known. */
const shown = (measure: AnalyticsMeasure): number | null => measure.value ?? measure.knownSum ?? null;
const bound = (measure: AnalyticsMeasure): string => (measure.known < measure.total ? '≥ ' : '');
const coverage = (measure: AnalyticsMeasure): string | undefined =>
  measure.known < measure.total ? `${measure.known}/${measure.total}` : undefined;

export const ANALYTICS_METRIC_LABELS: { readonly [M in AnalyticsMetric]: string } = {
  tokens: 'Tokens',
  tokens_input: 'Input tokens',
  tokens_output: 'Output tokens',
  tokens_cache_read: 'Cache read tokens',
  tokens_cache_write: 'Cache write tokens',
  tokens_reasoning: 'Reasoning tokens',
  cost_usd: 'Equivalent API cost',
  cost_now_usd: "At today's prices",
  turns: 'Turns',
  sessions: 'Sessions',
  duration_active_seconds: 'Active time',
  duration_wall_seconds: 'Wall time',
  duration_active_seconds_per_turn: 'Active time per turn',
};

/** One metric of one group as a measure in the metric's own unit; a floor stays a floor (`knownSum`). */
export const analyticsMetricMeasure = (result: AnalyticsAggregateResult, metric: AnalyticsMetric): AnalyticsMeasure => {
  const { measure, scale } = ANALYTICS_METRIC_MEASURES[metric];
  if (measure === 'sessions') return { value: result.sessions, known: result.sessions, total: result.sessions };
  const { knownSum, ...stated } = (result[measure] as AnalyticsMeasure | undefined) ?? UNKNOWN;
  const value = analyticsMetricValue(result, metric);
  if (knownSum === undefined || value !== null || ANALYTICS_RATIO_METRICS.has(metric)) return { ...stated, value };
  return { ...stated, value, knownSum: knownSum * scale };
};

export const formatUsdMicros = (value: bigint): string => {
  const absolute = value < 0n ? -value : value;
  const fraction = (absolute % 1_000_000n).toString().padStart(6, '0').replace(/0+$/u, '').padEnd(2, '0');
  return `${value < 0n ? '-' : ''}$${(absolute / 1_000_000n).toLocaleString('en-US')}.${fraction}`;
};

/** `1h 02m`, `3m 05s`, `42s`: two units at most. */
const duration = (seconds: number): string => {
  let rest = Math.round(seconds);
  if (rest <= 0) return '0s';
  const parts: string[] = [];
  for (const [unit, size] of [
    ['h', 3600],
    ['m', 60],
    ['s', 1],
  ] as const) {
    const count = Math.floor(rest / size);
    rest -= count * size;
    if (count > 0 || parts.length > 0)
      parts.push(`${parts.length > 0 ? String(count).padStart(2, '0') : count}${unit}`);
  }
  return parts.slice(0, 2).join(' ');
};

export const formatMetricMeasure = (metric: AnalyticsMetric, measure: AnalyticsMeasure): string => {
  const value = shown(measure);
  if (value === null) return isCost(metric) ? 'Unpriced' : 'Unknown';
  if (isCost(metric)) return `${bound(measure)}${formatDollars(value)}`;
  return `${bound(measure)}${metric.startsWith('duration_') ? duration(value) : NUMBER.format(value)}`;
};

const metricNote = (metric: AnalyticsMetric, measure: AnalyticsMeasure): string | undefined =>
  measure.known < measure.total
    ? `${isCost(metric) ? 'priced' : 'known'} ${measure.known} of ${measure.total}`
    : undefined;

const tokens: Fmt = measure => {
  const value = shown(measure);
  return value === null ? '—' : `${bound(measure)}${NUMBER.format(value)}`;
};
const equivalentCost: Fmt = measure => {
  const value = shown(measure);
  return value === null ? 'Unpriced' : `${bound(measure)}${formatUsdMicros(BigInt(Math.round(value)))}`;
};

interface Column {
  readonly key: string;
  readonly header: string;
  readonly hint?: string;
  readonly numeric: boolean;
  readonly measure?: (result: AnalyticsAggregateResult) => AnalyticsMeasure;
  readonly fmt?: Fmt;
  /** A named metric: the note is worded for it, and an unknown figure is muted. */
  readonly metric?: AnalyticsMetric;
  /** The unpriced reasons hang under this figure. */
  readonly gaps?: boolean;
  readonly bold?: boolean;
}

const LABEL_NAMES: Readonly<Record<string, string>> = { pricing_model: 'pricing model', token_data: 'token data' };
const groupHeader = (labels: readonly string[]): string => {
  if (labels.length === 0) return 'Group';
  const words = labels.map(label => LABEL_NAMES[label] ?? label).join(' · ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const COST_HINT =
  'what these tokens would cost at API rates, at the rate in force the day each session ran; never billed spend';
const NOW_HINT = 'the same tokens at the API rates in the catalog today; never billed spend';

const column = (
  key: string,
  header: string,
  measure: Column['measure'],
  fmt: Fmt = tokens,
  extra: Partial<Column> = {},
): Column => ({ key, header, numeric: true, measure, fmt, ...extra });

const columnsFor = (response: AnalyticsAggregateResponse, metric?: AnalyticsMetric): readonly Column[] => {
  const group: Column = {
    key: 'group',
    header: groupHeader(Object.keys(response.results[0]?.labels ?? {})),
    numeric: false,
  };
  const sessions: Column = { key: 'sessions', header: 'Sessions', numeric: true };
  if (response.aggregation === 'count') return [group, sessions];
  const total = column('total', 'Total', r => r.tokens);
  const cost = column('cost', 'Equivalent API cost', r => r.equivalentApiCostUsdMicros, equivalentCost, {
    hint: COST_HINT,
    gaps: true,
    bold: true,
  });
  const costNow = column(
    'costNow',
    "At today's prices",
    r => r.equivalentApiCostCurrentUsdMicros ?? UNKNOWN,
    equivalentCost,
    { hint: NOW_HINT, bold: true },
  );
  if (metric === undefined)
    return [
      group,
      sessions,
      column('input', 'Input', r => r.inputTokens, tokens, {
        hint: 'uncached input; cache reads and writes are the next two columns',
      }),
      column('output', 'Output', r => r.outputTokens),
      column('cacheRead', 'Cache read', r => r.cachedInputTokens),
      column('cacheWrite', 'Cache write', r => r.cacheWriteInputTokens),
      total,
      cost,
      costNow,
    ];
  const named = column(
    'metric',
    ANALYTICS_METRIC_LABELS[metric],
    r => analyticsMetricMeasure(r, metric),
    m => formatMetricMeasure(metric, m),
    { metric, gaps: isCost(metric), bold: true },
  );
  if (metric !== 'cost_usd') return [group, named, sessions];
  const now = {
    ...costNow,
    measure: (r: AnalyticsAggregateResult) => analyticsMetricMeasure(r, 'cost_now_usd'),
    fmt: (m: AnalyticsMeasure) => formatMetricMeasure('cost_now_usd', m),
    metric: 'cost_now_usd',
    gaps: true,
  } satisfies Column;
  return [group, named, now, { ...total, header: 'Tokens' }, sessions];
};

interface Row {
  readonly key: string;
  readonly group: string;
  readonly sessions: number;
  readonly costGaps?: AnalyticsCostGaps | undefined;
  readonly cells: Readonly<Record<string, AnalyticsMeasure>>;
}

const sumMeasures = (measures: readonly AnalyticsMeasure[]): AnalyticsMeasure => ({
  value: measures.some(m => shown(m) !== null) ? measures.reduce((sum, m) => sum + (shown(m) ?? 0), 0) : null,
  known: measures.reduce((sum, m) => sum + m.known, 0),
  total: measures.reduce((sum, m) => sum + m.total, 0),
});

/** A group's name: its label values joined, or "All sessions" when the query does not group. */
export const analyticsGroupName = (labels: Readonly<Record<string, string | null>>): string =>
  Object.values(labels)
    .map(value => value ?? 'unknown')
    .join(' · ') || 'All sessions';

const buildRows = (response: AnalyticsAggregateResponse, columns: readonly Column[], withTotal: boolean): Row[] => {
  const measured = columns.filter(col => col.measure);
  const rows = response.results.map((result, index): Row => {
    const group = analyticsGroupName(result.labels);
    return {
      key: `${index}:${group}`,
      group,
      sessions: result.sessions,
      costGaps: result.costGaps,
      cells: Object.fromEntries(measured.map(col => [col.key, col.measure?.(result) ?? UNKNOWN])),
    };
  });
  if (!withTotal) return rows;
  const cells = Object.fromEntries(
    measured.map(col => [col.key, sumMeasures(rows.map(row => row.cells[col.key] ?? UNKNOWN))]),
  );
  return [
    ...rows,
    {
      key: 'total',
      group: 'Total',
      sessions: rows.reduce((sum, row) => sum + row.sessions, 0),
      costGaps: sumCostGaps(rows.map(row => row.costGaps)),
      cells,
    },
  ];
};

const defaultSort = (response: AnalyticsAggregateResponse, metric?: AnalyticsMetric): Sort => {
  const labels = Object.keys(response.results[0]?.labels ?? {});
  if (labels.length > 0 && labels.every(label => label === 'day' || label === 'week'))
    return { key: 'group', direction: 'asc' };
  if (response.aggregation === 'count') return { key: 'sessions', direction: 'desc' };
  return { key: metric === undefined ? 'cost' : 'metric', direction: 'desc' };
};

/** Groups that know nothing sort last in either direction; ties keep their order. */
const sorted = (rows: readonly Row[], { key, direction }: Sort): Row[] => {
  const sign = direction === 'desc' ? -1 : 1;
  const rank = (row: Row): number | null => (key === 'sessions' ? row.sessions : shown(row.cells[key] ?? UNKNOWN));
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => {
      if (key === 'group') return sign * left.row.group.localeCompare(right.row.group) || left.index - right.index;
      const a = rank(left.row);
      const b = rank(right.row);
      if (a === null || b === null) return a === b ? left.index - right.index : a === null ? 1 : -1;
      return sign * (a - b) || left.index - right.index;
    })
    .map(item => item.row);
};

function Unpriced({ gaps, className }: { readonly gaps: AnalyticsCostGaps | undefined; readonly className?: string }) {
  const label = unpricedLabel(gaps);
  if (label === undefined || gaps === undefined) return null;
  return (
    <details className={cn('text-2xs text-faint', className)} data-analytics-unpriced="">
      <summary className="cursor-pointer select-none">{label}</summary>
      <ul className="m-0 list-none p-0">
        {costGapEntries(gaps).map(([reason, count]) => (
          <li key={reason}>
            {NUMBER.format(count)} · {costGapReason(reason)}
          </li>
        ))}
      </ul>
    </details>
  );
}

const CELL = 'whitespace-nowrap px-cell-x py-row-y text-right font-mono tabular-nums';

function Cell({ row, col }: { readonly row: Row; readonly col: Column }) {
  const measure = row.cells[col.key] ?? UNKNOWN;
  const gaps = col.gaps ? row.costGaps : undefined;
  const known = shown(measure) !== null;
  const text = col.metric && !known ? 'text-muted' : col.bold && known ? 'font-semibold' : undefined;
  const note = gaps ? undefined : col.metric ? metricNote(col.metric, measure) : coverage(measure);
  return (
    <td className={`${CELL} text-fg`}>
      <span className={text}>{col.fmt?.(measure)}</span>
      {note && (
        <span className="ml-1 text-2xs text-faint" title={col.metric ? undefined : `counted for ${note} sessions`}>
          {col.metric ? note : `[${note}]`}
        </span>
      )}
      <Unpriced gaps={gaps} />
    </td>
  );
}

function TableRow({ row, columns, emphasis = false }: { row: Row; columns: readonly Column[]; emphasis?: boolean }) {
  return (
    <tr className={cn('kt-row', emphasis && 'border-t border-border font-semibold')}>
      {columns.map(col =>
        col.key === 'group' ? (
          <th
            key={col.key}
            scope="row"
            className="sticky left-0 z-10 max-w-[16rem] truncate bg-surface px-cell-x py-row-y text-left font-normal text-fg"
            title={row.group}
          >
            {row.group}
          </th>
        ) : col.key === 'sessions' ? (
          <td key={col.key} className={`${CELL} text-muted`}>
            {NUMBER.format(row.sessions)}
          </td>
        ) : (
          <Cell key={col.key} row={row} col={col} />
        ),
      )}
    </tr>
  );
}

/** The phone's list: one line per group, its sessions and tokens under it. */
function ResultList({ rows, columns }: { readonly rows: readonly Row[]; readonly columns: readonly Column[] }) {
  const find = (key: string) => columns.find(col => col.key === key);
  const primary = find('metric') ?? find('cost');
  const now = find('costNow');
  const total = find('total');
  return (
    <ul className="kt-panel m-0 grid list-none p-0 sm:hidden" data-analytics-result-list="">
      {rows.map(row => {
        const measure = primary && (row.cells[primary.key] ?? UNKNOWN);
        const nowMeasure = now && (row.cells[now.key] ?? UNKNOWN);
        const note =
          primary?.gaps && row.costGaps
            ? undefined
            : primary?.metric
              ? measure && metricNote(primary.metric, measure)
              : measure && coverage(measure) && `priced for ${coverage(measure)}`;
        return (
          <li
            key={row.key}
            className={cn(
              'grid grid-cols-[minmax(0,1fr)_auto] gap-x-md px-cell-x py-row-y text-cell',
              row.key === 'total'
                ? 'border-t border-border font-semibold'
                : 'border-t border-border-soft first:border-t-0',
            )}
          >
            <span className="min-w-0 break-words text-fg">{row.group}</span>
            {primary && measure ? (
              <span className="mono text-right tabular-nums text-fg">{primary.fmt?.(measure)}</span>
            ) : (
              <span />
            )}
            <span className="text-2xs text-muted">
              {NUMBER.format(row.sessions)} session{row.sessions === 1 ? '' : 's'}
              {total ? ` · ${tokens(row.cells[total.key] ?? UNKNOWN)} tokens` : ''}
            </span>
            {now && nowMeasure && nowMeasure.total > 0 ? (
              <span className="text-right text-2xs text-muted">
                today <span className="mono tabular-nums">{now.fmt?.(nowMeasure)}</span>
              </span>
            ) : (
              <span className="text-right text-2xs text-faint">{note}</span>
            )}
            {primary?.gaps && <Unpriced gaps={row.costGaps} className="col-span-2" />}
          </li>
        );
      })}
    </ul>
  );
}

const word = (direction: Direction): 'ascending' | 'descending' => (direction === 'desc' ? 'descending' : 'ascending');

export function AnalyticsResultTable({
  response,
  caption = 'Analytics aggregate result',
  metric,
  today = browserClock.now().toISOString().slice(0, 10),
}: {
  readonly response: AnalyticsAggregateResponse;
  readonly caption?: string;
  readonly metric?: AnalyticsMetric;
  /** The day "at today's prices" is as of. */
  readonly today?: string;
}) {
  const [picked, setPicked] = useState<Sort | null>(null);
  const columns = useMemo(() => columnsFor(response, metric), [response, metric]);
  const withTotal =
    response.aggregation === 'sum' && response.results.length > 1 && !(metric && ANALYTICS_RATIO_METRICS.has(metric));
  const all = useMemo(() => buildRows(response, columns, withTotal), [response, columns, withTotal]);
  const sort = picked && columns.some(col => col.key === picked.key) ? picked : defaultSort(response, metric);
  const body = useMemo(
    () =>
      sorted(
        all.filter(row => row.key !== 'total'),
        sort,
      ),
    [all, sort],
  );
  const total = all.find(row => row.key === 'total');
  if (response.results.length === 0)
    return (
      <p className="m-0 text-cell text-muted" role="status">
        No groups matched. Nothing was assumed to be zero.
      </p>
    );
  const costShown = columns.some(col => col.key === 'cost' || (col.key === 'metric' && col.gaps));
  const active = columns.find(col => col.key === sort.key) ?? (columns[0] as Column);
  return (
    <div className="grid min-w-0 gap-2">
      {costShown && (
        <p className="m-0 text-2xs text-muted" data-analytics-rate-legend="">
          <strong className="font-semibold">At the time</strong>: each session at the rate in force the day it ran.{' '}
          <strong className="font-semibold">At today's prices</strong> ({today}): the same tokens at the catalog rate
          now.
        </p>
      )}
      <ResultList rows={total ? [...body, total] : body} columns={columns} />
      <div className="kt-panel hidden min-w-0 max-w-full overflow-x-auto overscroll-x-contain scroll-thin sm:block">
        <table className="w-full min-w-[44rem] border-collapse text-cell">
          <caption className="sr-only">
            {caption}. Sorted by {active.header} {word(sort.direction)}.
          </caption>
          <thead>
            <tr>
              {columns.map(col => {
                const isActive = col.key === sort.key;
                const next: Direction = isActive
                  ? sort.direction === 'desc'
                    ? 'asc'
                    : 'desc'
                  : col.key === 'group'
                    ? 'asc'
                    : 'desc';
                const Arrow = !isActive ? ArrowDownUp : sort.direction === 'desc' ? ArrowDown : ArrowUp;
                return (
                  <th
                    key={col.key}
                    scope="col"
                    aria-sort={isActive ? word(sort.direction) : 'none'}
                    className={cn(
                      'kt-label border-b border-border bg-surface-2 p-0',
                      col.key === 'group' && 'sticky left-0 z-20',
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => setPicked({ key: col.key, direction: next })}
                      title={col.hint}
                      aria-label={`${col.header}: sort ${word(next)}`}
                      className={cn(
                        'flex min-h-[44px] w-full items-center gap-1 whitespace-nowrap px-cell-x py-row-y',
                        col.numeric ? 'justify-end text-right' : 'justify-start text-left',
                        isActive ? 'text-accent' : 'text-muted hover:text-fg',
                      )}
                    >
                      {col.header}
                      <Arrow size={12} className={isActive ? undefined : 'opacity-50'} aria-hidden="true" />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {body.map(row => (
              <TableRow key={row.key} row={row} columns={columns} />
            ))}
          </tbody>
          {total && (
            <tfoot>
              <TableRow row={total} columns={columns} emphasis />
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

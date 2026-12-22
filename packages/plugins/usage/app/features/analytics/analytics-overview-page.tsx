/** Insights › Overview: what a period took across every machine (cost, tokens, turns, time), where it went, and which sessions took it. */
import { useOptionalRouter } from '@ferretry/app';
import { AnalyticsMetricChart, type MetricChartPoint, type MetricChartSeries, RouteLink } from '@ferretry/app/ui';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { daemonFerretPath } from '../../shell.ts';
import { Segmented } from '../../shell/segmented.tsx';
import { MetricSplit } from './analytics-cost-rows.tsx';
import type { AnalyticsRequest } from './analytics-custom-query.tsx';
import { type AnalyticsMachine, type MachineOutcome, machinesSummary, readEveryMachine } from './analytics-fanout.ts';
import {
  ANALYTICS_BUCKETINGS,
  ANALYTICS_RANGES,
  type AnalyticsBucketing,
  type AnalyticsOverview,
  type AnalyticsRange,
  analyticsOverview,
  analyticsRangeDays,
  DEFAULT_ANALYTICS_RANGE,
  durationAxisTicks,
  formatAxisDuration,
  formatAxisUsd,
  formatCount,
  formatDay,
  formatDollars,
  formatDuration,
  formatMetric,
  formatTokens,
  formatUsd,
  formatWeek,
  type MachineWindowRead,
  metricReading,
  OVERVIEW_METRICS,
  OVERVIEW_SPLITS,
  type OverviewBucket,
  type OverviewMetric,
  type OverviewTopSession,
  type OverviewTotals,
  overviewGroups,
  overviewWeeks,
  rankTopSessions,
  readMachineWindow,
  TOKEN_KIND_LABELS,
  TOKEN_KINDS,
  TOP_SESSION_ORDERS,
  type TopSessionOrder,
  tokenTotal,
  topSessionValue,
} from './analytics-overview.ts';

/** How many sessions the overview lists before "See all". */
export const TOP_SESSIONS_SHOWN = 5;

/** Per measure: its chart title, its short label, and what a session with no figure for it is called. */
const METRICS: Readonly<Record<OverviewMetric, { title: string; label: string; unknown: string }>> = {
  cost: { title: 'Equivalent API cost', label: 'Cost', unknown: 'unpriced' },
  tokens: { title: 'Tokens', label: 'Tokens', unknown: 'not counted' },
  turns: { title: 'Turns', label: 'Turns', unknown: 'not counted' },
  active: { title: 'Active time', label: 'Active time', unknown: 'not timed' },
};

/** Per ranking: its label, the number it shows, how it is spelled and what a session without it is called. */
const ORDERS: Readonly<
  Record<
    TopSessionOrder,
    { label: string; unknown: string; format: (value: number) => string; missing: (totals: OverviewTotals) => number }
  >
> = {
  tokens: { label: 'Tokens', unknown: 'not counted', format: formatTokens, missing: totals => totals.tokensUnknown },
  duration: {
    label: 'Duration',
    unknown: 'not timed',
    format: formatDuration,
    missing: totals => totals.activeUnknown,
  },
  cost: { label: 'Cost', unknown: 'unpriced', format: formatDollars, missing: totals => totals.unpriced },
};

const TOKEN_SERIES: readonly MetricChartSeries[] = TOKEN_KINDS.map((kind, index) => ({
  key: kind,
  label: TOKEN_KIND_LABELS[kind],
  tone: (['accent', 'ok', 'pend', 'info'] as const)[index] ?? 'accent',
}));

const plural = (count: number, word: string): string => `${formatCount(count)} ${word}${count === 1 ? '' : 's'}`;

/** The chart's points for one measure: a value per bucket, stacked by token kind for tokens. */
export const overviewChartPoints = (
  buckets: readonly OverviewBucket[],
  metric: OverviewMetric,
  bucketing: AnalyticsBucketing,
): readonly MetricChartPoint[] =>
  buckets.map(bucket => {
    const { value, unknown } = metricReading(bucket.totals, metric);
    const label = bucketing === 'day' ? formatDay(bucket.key) : formatWeek(bucket.key);
    const values = metric === 'tokens' ? TOKEN_KINDS.map(kind => bucket.totals.tokens[kind]) : [value];
    return {
      key: bucket.key,
      label,
      values,
      flagged: unknown > 0 || bucket.partial,
      empty: bucket.countedSessions === 0,
      readout: [
        label,
        formatMetric(
          metric,
          values.reduce((sum, each) => sum + each, 0),
        ),
        plural(bucket.countedSessions, 'session'),
        ...(unknown > 0 ? [`${unknown} ${METRICS[metric].unknown}`] : []),
        ...(bucket.partial ? ['only partly listed'] : []),
      ].join(' · '),
    };
  });

export interface AnalyticsOverviewPageProps {
  readonly machines: readonly AnalyticsMachine[];
  readonly requestAnalytics: AnalyticsRequest;
  readonly now: () => Date;
  /** The IANA zone days are counted in; absent, UTC. The daemon is asked in the same zone. */
  readonly timeZone?: string;
}

export function AnalyticsOverviewPage({ machines, requestAnalytics, now, timeZone }: AnalyticsOverviewPageProps) {
  const [range, setRange] = useState<AnalyticsRange>(DEFAULT_ANALYTICS_RANGE);
  const [bucketing, setBucketing] = useState<AnalyticsBucketing>('day');
  const [reads, setReads] = useState<readonly MachineOutcome<MachineWindowRead>[]>([]);
  const [clock] = useState(now);
  const days = useMemo(() => analyticsRangeDays(range, clock, timeZone), [clock, range, timeZone]);

  // Each machine lands as it answers, so a slow one never holds the others' figures back.
  useEffect(() => {
    let current = true;
    setReads([]);
    void readEveryMachine(
      machines,
      connection =>
        readMachineWindow(query => requestAnalytics(connection, query), days, {
          daemonId: connection.daemonId,
          name: machines.find(machine => machine.connection === connection)?.name ?? '',
        }),
      outcome => {
        if (current) setReads(previous => [...previous, outcome]);
      },
    );
    return () => {
      current = false;
    };
  }, [days, machines, requestAnalytics]);

  const answered = useMemo(() => reads.flatMap(read => (read.status === 'answered' ? [read.value] : [])), [reads]);
  const failed = reads.flatMap(read => (read.status === 'failed' ? [read] : []));
  const overview = useMemo(
    () =>
      analyticsOverview(
        days,
        answered.flatMap(read => read.rows),
        answered.flatMap(read => read.partial),
      ),
    [answered, days],
  );
  const pending = machines.length - reads.length;
  const summary = machinesSummary(reads, machines.length);

  return (
    <div className="grid min-w-0 gap-5" data-analytics-overview="">
      <div className="flex flex-wrap items-center justify-between gap-x-md gap-y-sm">
        <p className="m-0 min-w-0 text-meta text-muted" data-analytics-status="">
          Last {range} days{summary === null ? ' · this machine' : ` · ${summary}`}
          {pending > 0 && reads.length > 0 ? ` · waiting for ${plural(pending, 'machine')}` : ''}
        </p>
        <div className="flex flex-wrap items-center gap-sm">
          <div className="w-fit max-w-full">
            <Segmented<`${AnalyticsRange}`>
              fit
              label="Period"
              name="analytics-range"
              options={ANALYTICS_RANGES.map(option => ({ id: `${option}`, label: `${option}d` }))}
              value={`${range}`}
              onChoose={next => setRange(Number(next) as AnalyticsRange)}
            />
          </div>
          <div className="w-32">
            <Segmented<AnalyticsBucketing>
              label="Bucket"
              name="analytics-bucketing"
              options={ANALYTICS_BUCKETINGS.map(option => ({ id: option, label: option === 'day' ? 'Day' : 'Week' }))}
              value={bucketing}
              onChoose={setBucketing}
            />
          </div>
        </div>
      </div>

      {failed.length > 0 && (
        <ul role="status" className="m-0 grid list-none gap-xs p-0 text-meta text-warn" data-analytics-failed="">
          {failed.map(outcome => (
            <li key={outcome.machine.connection.daemonId}>
              {outcome.machine.name} did not answer: {outcome.error} Its sessions are not included.
            </li>
          ))}
        </ul>
      )}

      <div aria-live="polite" aria-busy={pending > 0} className="grid min-w-0 gap-5">
        {reads.length === 0 ? (
          <p role="status" className="m-0 py-6 text-cell text-muted">
            Reading this period's sessions…
          </p>
        ) : answered.length === 0 ? (
          <p
            role="alert"
            className="m-0 rounded-panel border border-err-border bg-err-bg px-panel py-2 text-cell text-err"
          >
            No machine answered, so there is nothing to show. Nothing was assumed to be zero.
          </p>
        ) : (
          <Sections overview={overview} bucketing={bucketing} machines={machines.length} />
        )}
      </div>
    </div>
  );
}

function Figure({
  label,
  value,
  note,
  warn = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly note: ReactNode;
  readonly warn?: boolean;
}) {
  return (
    <div className="grid h-full min-w-0 content-start gap-xs bg-surface px-md py-sm" data-analytics-figure={label}>
      <span className="text-meta text-muted">{label}</span>
      <span className="mono text-title font-semibold leading-tight tabular-nums text-fg">{value}</span>
      <span className={`text-2xs ${warn ? 'text-warn' : 'text-muted'}`}>{note}</span>
    </div>
  );
}

function Figures({ overview }: { readonly overview: AnalyticsOverview }) {
  const { totals } = overview;
  const { tokens } = totals;
  const input = tokens.input + tokens.cacheRead + tokens.cacheWrite;
  const activeSessions = totals.sessions - totals.activeUnknown;
  const wallSessions = totals.sessions - totals.wallUnknown;
  const busiest = overview.days.reduce<OverviewBucket | null>(
    (best, day) => (day.countedSessions > (best?.countedSessions ?? 0) ? day : best),
    null,
  );
  const activeNote =
    activeSessions === 0
      ? totals.sessions === 0
        ? 'No sessions'
        : 'Not recorded for these sessions'
      : [
          `${formatDuration(totals.activeMs / 1000 / activeSessions)} / session`,
          ...(totals.activeTurns > 0 ? [`${formatDuration(totals.activeMs / 1000 / totals.activeTurns)} / turn`] : []),
        ].join(' · ');
  const tokenNote = [
    ...(input > 0 ? [`${Math.round((100 * tokens.cacheRead) / input)}% of input from cache`] : []),
    ...(totals.tokensUnknown > 0 ? [`${totals.tokensUnknown} not counted`] : []),
  ].join(' · ');
  const secondary: readonly (readonly [string, ReactNode])[] = [
    ['Sessions', formatCount(totals.sessions)],
    [
      'Wall time',
      <>
        {wallSessions === 0 ? '—' : formatDuration(totals.wallMs / 1000)}
        {wallSessions > 0 && (
          <span className="text-muted"> · {formatDuration(totals.wallMs / 1000 / wallSessions)} / session</span>
        )}
      </>,
    ],
    ...(busiest
      ? [['Busiest day', `${formatDay(busiest.key)} · ${plural(busiest.countedSessions, 'session')}`] as const]
      : []),
  ];
  return (
    <>
      <section
        aria-label="Summary"
        className="grid grid-cols-2 gap-px overflow-hidden rounded-panel border border-border bg-border lg:grid-cols-4"
      >
        <Figure
          label="Equivalent API cost"
          value={totals.sessions > 0 && totals.unpriced === totals.sessions ? 'Unpriced' : formatUsd(totals.costMicros)}
          warn={totals.unpriced > 0}
          note={
            totals.unpriced > 0
              ? `${totals.unpriced} of ${plural(totals.sessions, 'session')} unpriced, not included`
              : 'At API rates; not what a plan bills'
          }
        />
        <Figure label="Tokens" value={formatTokens(tokenTotal(tokens))} note={tokenNote || 'Input and output'} />
        <Figure
          label="Turns"
          value={formatCount(totals.turns)}
          note={totals.sessions > 0 ? `${(totals.turns / totals.sessions).toFixed(1)} per session` : 'No sessions'}
        />
        <Figure
          label="Active time"
          value={formatDuration(totals.activeMs / 1000)}
          warn={totals.activeUnknown > 0 && activeSessions === 0}
          note={activeNote}
        />
      </section>
      <dl className="m-0 flex flex-wrap gap-x-md gap-y-xs text-meta text-muted" data-analytics-secondary="">
        {secondary.map(([name, value]) => (
          <div key={name} className="flex gap-xs">
            <dt>{name}</dt>
            <dd className="m-0 tabular-nums text-fg">{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

function Sections({
  overview,
  bucketing,
  machines,
}: {
  readonly overview: AnalyticsOverview;
  readonly bucketing: AnalyticsBucketing;
  readonly machines: number;
}) {
  const [metric, setMetric] = useState<OverviewMetric>('cost');
  const { title, unknown } = METRICS[metric];
  const buckets = bucketing === 'day' ? overview.days : overviewWeeks(overview.days, overview.rows);
  const { partialDays } = overview;
  return (
    <>
      <Figures overview={overview} />

      {partialDays > 0 && (
        <p role="status" className="m-0 text-meta text-warn">
          {partialDays} busy day{partialDays === 1 ? ' was' : 's were'} only partly listed, so the figures for{' '}
          {partialDays === 1 ? 'it are' : 'them are'} a lower bound.
        </p>
      )}

      <section aria-label="Over time" className="kt-panel grid min-w-0 gap-sm px-panel py-md">
        <div className="min-w-0 sm:w-fit sm:min-w-[24rem]">
          <Segmented<OverviewMetric>
            fit
            label="Measure"
            name="analytics-metric"
            options={OVERVIEW_METRICS.map(option => ({ id: option, label: METRICS[option].label }))}
            value={metric}
            onChoose={setMetric}
          />
        </div>
        <AnalyticsMetricChart
          title={`${title} per ${bucketing}`}
          series={metric === 'tokens' ? TOKEN_SERIES : [{ key: metric, label: title, tone: 'accent' }]}
          points={overviewChartPoints(buckets, metric, bucketing)}
          format={value => formatMetric(metric, value)}
          formatAxis={metric === 'cost' ? formatAxisUsd : metric === 'active' ? formatAxisDuration : formatTokens}
          {...(metric === 'active' ? { axisTicks: durationAxisTicks } : {})}
          flagNote={`has ${unknown} sessions`}
          emptyText="Nothing in this period."
        />
      </section>

      <div className="grid min-w-0 gap-5 lg:grid-cols-2">
        {OVERVIEW_SPLITS.map(split => (
          <section
            key={split}
            aria-labelledby={`analytics-split-${split}`}
            className="kt-panel grid min-w-0 content-start gap-sm px-md py-md"
            data-analytics-split={split}
          >
            <h3 id={`analytics-split-${split}`} className="m-0 flex items-baseline justify-between gap-md text-cell">
              <span className="font-semibold text-fg">By {split}</span>
              <span className="text-meta font-normal text-muted">{title}</span>
            </h3>
            <MetricSplit
              label={`${title} by ${split}`}
              rows={overviewGroups(overview.rows, split, metric).map(group => ({
                key: group.key,
                ...metricReading(group.totals, metric),
                sessions: group.totals.sessions,
              }))}
              format={value => formatMetric(metric, value)}
              unknownWord={unknown}
              limit={split === 'purpose' ? 6 : 5}
            />
          </section>
        ))}
      </div>

      <TopSessions sessions={overview.topSessions} machines={machines} />
    </>
  );
}

function TopSessions({
  sessions,
  machines,
}: {
  readonly sessions: readonly OverviewTopSession[];
  readonly machines: number;
}) {
  const [order, setOrder] = useState<TopSessionOrder>('tokens');
  const [all, setAll] = useState(false);
  const ranked = rankTopSessions(sessions, order);
  const shown = all ? ranked : ranked.slice(0, TOP_SESSIONS_SHOWN);
  return (
    <section
      aria-labelledby="analytics-top-sessions"
      className="kt-panel grid min-w-0 content-start gap-sm px-md py-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-md gap-y-sm">
        <h3 id="analytics-top-sessions" className="m-0 text-cell font-semibold text-fg">
          Top sessions
        </h3>
        <div className="w-60">
          <Segmented<TopSessionOrder>
            label="Rank sessions by"
            name="analytics-top-order"
            options={TOP_SESSION_ORDERS.map(option => ({ id: option, label: ORDERS[option].label }))}
            value={order}
            onChoose={setOrder}
          />
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="m-0 text-cell text-muted">No sessions in this period.</p>
      ) : (
        <ul aria-label={`Sessions by ${ORDERS[order].label.toLowerCase()}`} className="m-0 grid list-none gap-0 p-0">
          {shown.map(session => (
            <TopSessionRow
              key={`${session.daemonId}\n${session.id}`}
              session={session}
              order={order}
              showMachine={machines > 1}
            />
          ))}
        </ul>
      )}
      {ranked.length > TOP_SESSIONS_SHOWN && (
        <button
          type="button"
          className="min-h-[44px] justify-self-start text-meta text-accent hover:underline"
          aria-expanded={all}
          onClick={() => setAll(current => !current)}
        >
          {all ? 'Show fewer' : `See all ${ranked.length}`}
        </button>
      )}
    </section>
  );
}

function TopSessionRow({
  session,
  order,
  showMachine,
}: {
  readonly session: OverviewTopSession;
  readonly order: TopSessionOrder;
  readonly showMachine: boolean;
}) {
  const router = useOptionalRouter();
  const { format, missing, unknown: unknownWord } = ORDERS[order];
  const value = topSessionValue(session, order);
  const unknown = missing(session.totals);
  const meta = [
    session.runtime,
    session.project,
    ...(showMachine ? [session.machine] : []),
    session.model,
    ...(session.children > 0 ? [`+${session.children} child${session.children === 1 ? '' : 'ren'}`] : []),
  ].filter((part): part is string => part !== null);
  return (
    <li className="border-t border-border-soft first:border-t-0">
      <RouteLink
        to={daemonFerretPath(session.daemonId, session.id)}
        {...(router ? { onNavigate: router.navigate } : {})}
        className="grid min-h-[44px] grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-md gap-y-xs py-sm text-cell hover:bg-surface-2"
        data-top-session={session.id}
      >
        <span className="min-w-0 truncate font-semibold text-fg">{session.label ?? session.id}</span>
        <span
          className={`mono whitespace-nowrap text-right font-semibold tabular-nums ${value === null ? 'text-warn' : 'text-fg'}`}
          title={unknown > 0 ? `${unknown} of ${plural(session.totals.sessions, 'session')} ${unknownWord}` : undefined}
        >
          {value === null ? unknownWord : `${unknown > 0 ? '≥ ' : ''}${format(value)}`}
        </span>
        <span className="col-span-2 min-w-0 truncate text-2xs text-muted">{meta.join(' · ')}</span>
      </RouteLink>
    </li>
  );
}

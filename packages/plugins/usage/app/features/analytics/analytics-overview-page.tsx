/**
 * INSIGHTS › OVERVIEW — what a period took, across every machine: equivalent API cost, tokens, turns
 * and time, then where they went and which sessions took them.
 *
 * Answer first, in the order a reader asks: a status line (the period and which machines answered), a
 * strip of four equal figures, one chart of the chosen measure, the same measure split by model,
 * runtime, machine and project, and the sessions that took the most — each of which opens that
 * session on its own machine.
 *
 * The figures are computed from per-session rows (see `analytics-overview.ts`), so an unknown value
 * never wipes out a known total: the total stays a number and the gap is counted beside it, once.
 */

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useOptionalRouter } from '@ferretry/app';
import { Fold, FoldControls, FoldPage, RouteLink, useDataView, useDocumentVisible } from '@ferretry/app/ui';
import { type DaemonConnection, daemonFerretPath, type UsageClient } from '../../shell.ts';
import type { LiveCost } from '../../../contract/index.ts';
import { budgetAmountWords } from '../../../contract/budget.ts';
import { listenFor, PacedLoop, readFailed, readOk } from '../live/paced-loop.ts';

import { Segmented } from '../../shell/segmented.tsx';
import { MetricSplit } from './analytics-cost-rows.tsx';
import { SplitDonut } from './analytics-cool.tsx';
import { SideBySide } from './analytics-side-by-side.tsx';
import type { AnalyticsRequest } from './analytics-custom-query.tsx';
import { type AnalyticsMachine, machinesSummary, readEveryMachine } from './analytics-fanout.ts';
import { type CommandRequest, CommandInsightsSection } from '../commands/command-insights-section.tsx';
import { AnalyticsMetricChart, type MetricChartPoint, type MetricChartSeries } from '@ferretry/app/ui';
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
  formatDuration,
  formatMetric,
  formatTokens,
  formatUsd,
  formatWeek,
  metricReading,
  OVERVIEW_METRICS,
  OVERVIEW_SPLITS,
  type OverviewBucket,
  type OverviewRow,
  type OverviewMetric,
  type OverviewSplit,
  type OverviewTopSession,
  overviewGroups,
  overviewWeeks,
  rankTopSessions,
  TOKEN_KIND_LABELS,
  TOKEN_KINDS,
  TOP_SESSION_ORDERS,
  type TopSessionOrder,
  tokenTotal,
  topSessionValue,
} from './analytics-overview.ts';
import { readMachineWindow } from './analytics-overview-load.ts';
import {
  applyRefresh,
  EMPTY_LOADED,
  type Loaded,
  type MachineReads,
  OVERVIEW_REFRESH_MS,
  periodIncludesToday,
  refreshDelay,
  updatedWords,
} from './overview-refresh.ts';
import {
  COMMANDS_CLOSED_LINE,
  METRIC_LABELS,
  METRIC_TITLES,
  overTimeSummary,
  SIDE_BY_SIDE_CLOSED_LINE,
  SPLIT_TITLES,
  splitSummary,
  topSessionsSummary,
  UNKNOWN_WORDS,
} from './overview-words.ts';
import { addReports, atLeastLine, keepsOldPriceLine, notesSummary, recountLine } from './recount-words.ts';
import { sameAnswer } from '../live/same-answer.ts';
import { type CostRead, runningCounts, runningEndingLine, runningNow, runningNowLine } from './running-now.ts';

/** How many sessions the overview lists before "See all". */
export const TOP_SESSIONS_SHOWN = 5;

const ORDER_LABELS: Readonly<Record<TopSessionOrder, string>> = {
  tokens: 'Tokens',
  duration: 'Duration',
  cost: 'Cost',
};

const ORDER_UNKNOWN: Readonly<Record<TopSessionOrder, string>> = {
  tokens: 'not counted',
  duration: 'not timed',
  cost: 'unpriced',
};

const TOKEN_SERIES: readonly MetricChartSeries[] = TOKEN_KINDS.map((kind, index) => ({
  key: kind,
  label: TOKEN_KIND_LABELS[kind],
  tone: (['accent', 'ok', 'pend', 'info'] as const)[index]!,
}));

const plural = (count: number, word: string): string => `${formatCount(count)} ${word}${count === 1 ? '' : 's'}`;

const unknownCount = (bucket: OverviewBucket, metric: OverviewMetric): number =>
  metricReading(bucket.totals, metric).unknown;

interface LiveFerrets {
  readonly known: number;
  readonly unknown: number;
  /** Of the unknown ones under Cost: counted (their tokens are) but their model has no price now. */
  readonly noPrice?: number;
}

/** What is said of the ferrets with no figure: "1 no price, 1 not counted yet" (a ferret with no price is not promised a dollar). */
const missingWords = ({ unknown, noPrice = 0 }: LiveFerrets): string =>
  [
    ...(noPrice > 0 ? [`${String(noPrice)} no price`] : []),
    ...(unknown - noPrice > 0 ? [`${String(unknown - noPrice)} not counted yet`] : []),
  ].join(', ');

/**
 * "2 ferrets", "2 ferrets, 1 not counted yet", "1 ferret not counted yet", "1 ferret with no price": only the ferrets with a figure are in
 * the stripes.
 */
const liveWords = (ferrets: LiveFerrets): string => {
  const { known, unknown, noPrice = 0 } = ferrets;
  if (known === 0)
    return noPrice === 0
      ? `${plural(unknown, 'ferret')} not counted yet`
      : noPrice === unknown
        ? `${plural(unknown, 'ferret')} with no price`
        : `${plural(unknown, 'ferret')}: ${missingWords(ferrets)}`;
  return unknown === 0 ? plural(known, 'ferret') : `${plural(known, 'ferret')}, ${missingWords(ferrets)}`;
};

/**
 * What a bar's readout says of its running ferrets. An amount is printed only when some ferret has one: "$0.00 still running" for
 * ferrets whose cost is not known would say 0 where the truth is "not known". Active time is never known for a running ferret (it is
 * measured from the transcript when it ends), so it says "not timed while running", never "yet".
 */
const stillRunning = (metric: OverviewMetric, live: number, ferrets: LiveFerrets): string => {
  if (metric === 'active')
    return `still running: ${plural(ferrets.known + ferrets.unknown, 'ferret')}, not timed while running`;
  if (ferrets.known === 0)
    return `still running: ${plural(ferrets.unknown, 'ferret')}, ${
      (ferrets.noPrice ?? 0) === 0
        ? 'not counted yet'
        : ferrets.noPrice === ferrets.unknown
          ? 'no price'
          : missingWords(ferrets)
    }`;
  return `${formatMetric(metric, live)} still running (${liveWords(ferrets)})`;
};

const RUNNING_SERIES: MetricChartSeries = { key: 'running', label: 'Still running', tone: 'accent', striped: true };

/** Does any bucket hold a ferret that is still running? Then the chart draws that part apart, striped. */
export const hasRunning = (buckets: readonly OverviewBucket[]): boolean =>
  buckets.some(bucket => bucket.live.sessions > 0);

/**
 * The running ferrets of a bucket for one measure: how many have a figure in the striped part, and how many are running but have none
 * (read in part, or no price), which are drawn as nothing and said as "not counted yet", never as part of the bar.
 */
export const liveFerrets = (bucket: OverviewBucket, metric: OverviewMetric): LiveFerrets => {
  const unknown = metricReading(bucket.live, metric).unknown;
  // Under Cost, a ferret whose tokens ARE known but whose cost is not has a model with no price (one with nothing read has neither).
  const noPrice =
    metric === 'cost' ? Math.min(unknown, Math.max(0, bucket.live.unpriced - bucket.live.tokensUnknown)) : 0;
  return { known: bucket.live.sessions - unknown, unknown, ...(noPrice > 0 ? { noPrice } : {}) };
};

/** The series of the over-time chart: the measure (or the token kinds), and a striped "Still running" last when some is. */
export const overviewChartSeries = (metric: OverviewMetric, withRunning: boolean): readonly MetricChartSeries[] => [
  ...(metric === 'tokens' ? TOKEN_SERIES : [{ key: metric, label: METRIC_TITLES[metric], tone: 'accent' as const }]),
  ...(withRunning ? [RUNNING_SERIES] : []),
];

/** The chart's points for one measure: a value per bucket, stacked by token kind for tokens, and the running part on top. */
export const overviewChartPoints = (
  buckets: readonly OverviewBucket[],
  metric: OverviewMetric,
  bucketing: AnalyticsBucketing,
): readonly MetricChartPoint[] => {
  const withRunning = hasRunning(buckets);
  return buckets.map(bucket => {
    const unknown = unknownCount(bucket, metric);
    const label = bucketing === 'day' ? formatDay(bucket.key) : formatWeek(bucket.key);
    const live = metricReading(bucket.live, metric).value;
    // The ended part is what is left of the bucket's figure when the running rows' share is taken off: a sum of known values, so exact.
    const ended =
      metric === 'tokens'
        ? TOKEN_KINDS.map(kind => bucket.totals.tokens[kind] - bucket.live.tokens[kind])
        : [metricReading(bucket.totals, metric).value - live];
    const values = withRunning ? [...ended, live] : ended;
    const total = values.reduce((sum, value) => sum + value, 0);
    return {
      key: bucket.key,
      label,
      values,
      flagged: unknown > 0 || bucket.partial,
      empty: bucket.countedSessions === 0,
      readout: [
        label,
        formatMetric(metric, total),
        ...(bucket.live.sessions > 0 ? [stillRunning(metric, live, liveFerrets(bucket, metric))] : []),
        plural(bucket.countedSessions, 'session'),
        ...(unknown > 0 ? [`${unknown} ${UNKNOWN_WORDS[metric]}`] : []),
        ...(bucket.partial ? ['only partly listed'] : []),
      ].join(' · '),
    };
  });
};

/** What a split shows, in either view: the same folded rows and the same words. */
const splitProps = (rows: readonly OverviewRow[], split: OverviewSplit, metric: OverviewMetric) => ({
  label: `${METRIC_TITLES[metric]} ${SPLIT_TITLES[split].toLowerCase()}`,
  rows: overviewGroups(rows, split, metric).map(group => {
    const reading = metricReading(group.totals, metric);
    return { key: group.key, value: reading.value, unknown: reading.unknown, sessions: group.totals.sessions };
  }),
  format: (value: number) => formatMetric(metric, value),
  unknownWord: UNKNOWN_WORDS[metric],
  limit: split === 'purpose' ? 6 : 5,
});

/** The folding memory of the overview page, on this device. */
const INSIGHTS_FOLD_PAGE = 'usage-insights';

/** Reads one machine's running ferrets and what they cost so far. */
export type CostRequest = (daemon: DaemonConnection) => Promise<LiveCost>;

export interface AnalyticsOverviewPageProps {
  readonly machines: readonly AnalyticsMachine[];
  readonly requestAnalytics: AnalyticsRequest;
  readonly now: () => Date;
  /** Reads what each kind of command cost for the period on one machine; absent, the overview shows no Commands. */
  readonly requestCommands?: CommandRequest;
  /** Reads one machine's running ferrets (`GET /v1/usage/cost`); absent, the overview says nothing of them. */
  readonly requestCost?: CostRequest;
  /** The IANA zone days are counted in; absent, UTC. The daemon is asked in the same zone. */
  readonly timeZone?: string;
  /** This daemon's client, for its "something moved" event: the page then reads at once-ish (never over once per 2.5 s) and keeps its slow timer. */
  readonly events?: Pick<UsageClient, 'subscribe' | 'feed'>;
}

export function AnalyticsOverviewPage({
  machines,
  requestAnalytics,
  now,
  timeZone,
  requestCommands,
  requestCost,
  events,
}: AnalyticsOverviewPageProps) {
  const [range, setRange] = useState<AnalyticsRange>(DEFAULT_ANALYTICS_RANGE);
  const [bucketing, setBucketing] = useState<AnalyticsBucketing>('day');
  // What is on screen. A new read replaces it whole, and never clears it first (see `overview-refresh.ts`).
  const [loaded, setLoaded] = useState<Loaded>(EMPTY_LOADED);
  const [costs, setCostsState] = useState<readonly CostRead[] | undefined>(undefined);
  // What the running line last said, for the compare of the next read (kept in a ref: an updater may run later).
  const lastCosts = useRef<readonly CostRead[] | undefined>(undefined);
  const setCosts = useCallback((read: readonly CostRead[] | undefined): void => {
    lastCosts.current = read;
    setCostsState(read);
  }, []);
  const visible = useDocumentVisible();
  // A page that opens while hidden reads nothing until it is looked at.
  const [seen, setSeen] = useState(visible);
  useEffect(() => {
    if (visible) setSeen(true);
  }, [visible]);
  const nowRef = useRef(now);
  nowRef.current = now;
  const loadedAt = useRef<number | undefined>(undefined);
  loadedAt.current = loaded.at;
  const { reads, days } = loaded;

  const readWindow = useCallback(
    (window: readonly string[], onOutcome?: (outcome: MachineReads[number]) => void, beforeRequest?: () => void) =>
      readEveryMachine(
        machines,
        connection => {
          const machine = machines.find(candidate => candidate.connection === connection)!;
          return readMachineWindow(
            query => {
              beforeRequest?.();
              // Every read asks for the running ferrets too; a daemon that does not know the question is asked the old way (the host's request does that).
              return requestAnalytics(connection, query, { running: true });
            },
            window,
            {
              daemonId: connection.daemonId,
              name: machine.name,
            },
          );
        },
        onOutcome,
      ),
    [machines, requestAnalytics],
  );
  const readCosts = useCallback(async (): Promise<readonly CostRead[] | undefined> => {
    if (requestCost === undefined) return undefined;
    const outcomes = await readEveryMachine(machines, connection => requestCost(connection));
    return outcomes.map(outcome =>
      outcome.status === 'answered'
        ? { name: outcome.machine.name, status: 'answered', cost: outcome.value }
        : { name: outcome.machine.name, status: 'failed' },
    );
  }, [machines, requestCost]);

  // The first read of a period: machines show up one by one as they answer.
  useEffect(() => {
    if (!seen) return;
    let current = true;
    const window = analyticsRangeDays(range, nowRef.current(), timeZone);
    setLoaded({ ...EMPTY_LOADED, days: window });
    void readWindow(window, outcome => {
      if (current) setLoaded(previous => ({ ...previous, reads: [...previous.reads, outcome] }));
    }).then(() => {
      if (current) setLoaded(previous => ({ ...previous, at: nowRef.current().getTime() }));
    });
    void readCosts().then(read => {
      if (current) setCosts(read);
    });
    return () => {
      current = false;
    };
  }, [seen, range, readWindow, readCosts, timeZone, setCosts]);

  // Then again while the page is looked at and its period ends today: the old numbers stay until the new ones are all there.
  // ONE read at a time: a read still out when the page is hidden is kept, and coming back waits for it instead of starting a second
  // beside it; while hidden it starts no further request (a month is read day by day), and what it brings is dropped.
  const ready = loaded.at !== undefined;
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const inflight = useRef<{ readonly key: string; readonly done: Promise<void> } | null>(null);
  const refreshKey = `${String(range)}|${timeZone ?? ''}|${machines.map(machine => machine.connection.daemonId).join(',')}`;
  const refreshKeyRef = useRef(refreshKey);
  refreshKeyRef.current = refreshKey;
  const refreshNow = useCallback((): Promise<void> => {
    if (inflight.current?.key === refreshKey) return inflight.current.done;
    const at = nowRef.current();
    const window = analyticsRangeDays(range, at, timeZone);
    if (!periodIncludesToday(window, at, timeZone)) return Promise.resolve();
    let dropped = false;
    const stopWhileHidden = (): void => {
      if (visibleRef.current) return;
      dropped = true;
      throw new Error('the page is hidden');
    };
    const done = Promise.all([readWindow(window, undefined, stopWhileHidden), readCosts()])
      .then(([outcomes, read]) => {
        // What was read for a page that was hidden, or for another period, is not shown.
        if (dropped || !visibleRef.current || refreshKeyRef.current !== refreshKey) return;
        // The time is kept now, not at the next render: what waits for this read counts its delay from it.
        loadedAt.current = nowRef.current().getTime();
        setLoaded(previous => applyRefresh(previous, window, outcomes, nowRef.current().getTime()));
        setCosts(read);
      })
      .finally(() => {
        if (inflight.current?.done === done) inflight.current = null;
      });
    inflight.current = { key: refreshKey, done };
    return done;
  }, [range, readCosts, readWindow, refreshKey, timeZone, setCosts]);
  // "Running now" alone: one cheap read of what the running ferrets cost (/v1/usage/cost), no day of figures.
  const refreshRunning = useCallback(async (): Promise<boolean> => {
    if (requestCost === undefined) return false;
    const key = refreshKeyRef.current;
    const read = await readCosts();
    if (!visibleRef.current || refreshKeyRef.current !== key) return false;
    // Compared HERE, not inside the updater (React may run that later, and a new number would be taken for "nothing new"). `computedAt`
    // differs on every read and is not a change.
    const changed = lastCosts.current === undefined || !sameAnswer(lastCosts.current, read);
    if (changed) setCostsState(read);
    return changed;
  }, [readCosts, requestCost, setCosts]);
  useEffect(() => {
    if (!ready || !visible) return;
    let stopped = false;
    let stops: (() => void)[] = [];
    let loops: PacedLoop[] = [];
    // TWO loops read for this page, because one whole read of it is heavy (about 32 requests and 580 KB). The whole read keeps
    // today's timer (60 s) and hears NO event, never sooner. The daemon's "something moved" event (a ferret that runs moved) reads
    // only the "Running now" line.
    const begin = (afterMs: number): void => {
      if (stopped) return;
      const whole = new PacedLoop({
        costly: true,
        fallbackMs: () => OVERVIEW_REFRESH_MS,
        read: async () => {
          try {
            await refreshNow();
            return readOk(true, false);
          } catch {
            return readFailed;
          }
        },
      });
      // No timer of its own: the whole read above renews the line every minute. Events only bring it forward.
      const running = new PacedLoop({
        // The "Running now" read: at once on an event, once more when the first read found nothing new (3 s after it, but never within 5 s
        // of it: the daemon may not have re-read the file yet), and never more than one read in 5 s (60 ferrets: one read is about 36 KB, the owner may read
        // through a tunnel; measured: about 12 reads and 0.43 MB a minute at the most, only while the page is open and ferrets move).
        confirmUnchanged: true,
        minGapMs: 5_000,
        fallbackMs: () => undefined,
        read: async () => {
          try {
            const changed = await refreshRunning();
            return readOk(changed, false);
          } catch {
            return readFailed;
          }
        },
      });
      whole.start(afterMs);
      // The first look at the running ferrets comes with the whole read; this loop waits for its first event.
      running.listen();
      loops = [whole, running];
      if (events !== undefined) stops = [listenFor(events, running)];
    };
    const waiting = inflight.current;
    if (waiting === null) begin(refreshDelay(loadedAt.current, nowRef.current().getTime()));
    else void waiting.done.then(() => begin(refreshDelay(loadedAt.current, nowRef.current().getTime())));
    return () => {
      stopped = true;
      for (const stop of stops) stop();
      for (const loop of loops) loop.stop();
    };
  }, [ready, visible, refreshNow, refreshRunning, events]);

  const answered = useMemo(
    () => reads.flatMap(outcome => (outcome.status === 'answered' ? [outcome.value] : [])),
    [reads],
  );
  const failed = reads.flatMap(outcome => (outcome.status === 'failed' ? [outcome] : []));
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
  const updated = answered.length === 0 ? undefined : updatedWords(loaded, timeZone ?? 'UTC');
  const counts = useMemo(
    () =>
      runningCounts(
        reads.flatMap(outcome =>
          outcome.status === 'answered' ? [{ name: outcome.machine.name, running: outcome.value.running }] : [],
        ),
        // "In the numbers" is what stands in a bar of THIS page: the running rows of the period with a figure, not the daemon's count.
        overview.live.sessions - overview.live.tokensUnknown,
        // The reason "started before this period" is counted from the joined running rows whose day really lies outside the period.
        answered
          .flatMap(read => read.rows)
          .filter(row => row.running && row.tokens !== null && row.day !== null && !days.includes(row.day)).length,
      ),
    [reads, overview, answered, days],
  );
  const counting = counts.counting > 0 && counts.running > 0;
  const running =
    costs === undefined && !counting
      ? undefined
      : runningNowLine(costs === undefined ? undefined : runningNow(costs), costs?.length ?? 0, counts);
  // Three short notes (just ended, not counted again yet, keeps its old price) live in ONE closed fold, so a phone never has four lines on top.
  const notes: readonly OverviewNote[] = [
    { key: 'running-gaps', text: runningEndingLine(counts) },
    { key: 'recount', text: recountLine(answered.map(read => read.countedOldWay)) },
    { key: 'keeps-old-price', text: keepsOldPriceLine(answered.map(read => read.keepsOldPrice)) },
    { key: 'at-least', text: atLeastLine(answered.map(read => read.atLeast)) },
  ].flatMap(note => (note.text === null ? [] : [{ key: note.key, text: note.text }]));
  const notesHeading = notesSummary({
    recount: answered.map(read => read.countedOldWay),
    keeps: answered.map(read => read.keepsOldPrice),
    floor: answered.map(read => read.atLeast),
    justEnded: counts.ending,
  });

  return (
    <div className="grid min-w-0 gap-5" data-analytics-overview="">
      <div className="flex flex-wrap items-center justify-between gap-x-md gap-y-sm">
        <div className="grid min-w-0 gap-xs">
          {running === undefined ? null : (
            <p className="m-0 min-w-0 text-cell text-fg" data-analytics-running="">
              {running}
            </p>
          )}
          <p className="m-0 min-w-0 text-meta text-muted" data-analytics-status="">
            Last {range} days{summary === null ? ' · this machine' : ` · ${summary}`}
            {pending > 0 && reads.length > 0 ? ` · waiting for ${plural(pending, 'machine')}` : ''}
            {updated === undefined ? null : <span data-analytics-updated=""> · {updated}</span>}
          </p>
        </div>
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

      {/* Not a live region: a refresh changes numbers every minute, and opening a section adds a whole picture; only the state sentences speak. */}
      <div aria-busy={pending > 0} className="grid min-w-0 gap-5">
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
          <OverviewSections
            notes={notes}
            notesHeading={notesHeading}
            floor={addReports(answered.map(read => read.atLeast)).total}
            overview={overview}
            bucketing={bucketing}
            machines={machines.length}
            names={ferretNames(costs)}
            commands={
              requestCommands === undefined ? undefined : (
                <CommandInsightsSection
                  machines={machines}
                  request={requestCommands}
                  days={days}
                  {...(loaded.at === undefined ? {} : { refreshedAt: loaded.at })}
                  {...(timeZone === undefined ? {} : { zone: timeZone })}
                />
              )
            }
          />
        )}
      </div>
    </div>
  );
}

function Figure({
  label,
  value,
  prefix,
  note,
  warn = false,
}: {
  readonly label: string;
  readonly value: string;
  /** Small words before the value ("at least"). */
  readonly prefix?: string;
  readonly note: ReactNode;
  readonly warn?: boolean;
}) {
  return (
    <div className="grid h-full min-w-0 content-start gap-xs bg-surface px-md py-sm" data-analytics-figure={label}>
      <span className="text-meta text-muted">{label}</span>
      <span className="mono text-title font-semibold leading-tight tabular-nums text-fg">
        {prefix === undefined ? null : <span className="font-normal text-meta text-muted">{prefix} </span>}
        {value}
      </span>
      <span className={`text-2xs ${warn ? 'text-warn' : 'text-muted'}`}>{note}</span>
    </div>
  );
}

function Figures({ floor, overview }: { readonly floor: number; readonly overview: AnalyticsOverview }) {
  const { totals } = overview;
  const tokens = tokenTotal(totals.tokens);
  const input = totals.tokens.input + totals.tokens.cacheRead + totals.tokens.cacheWrite;
  const activeSessions = totals.sessions - totals.activeUnknown;
  const wallSessions = totals.sessions - totals.wallUnknown;
  const busiest = overview.days.reduce<OverviewBucket | null>(
    (best, bucket) =>
      bucket.countedSessions > 0 && (best === null || bucket.countedSessions > best.countedSessions) ? bucket : best,
    null,
  );
  const allUnpriced = totals.sessions > 0 && totals.unpriced === totals.sessions;
  return (
    <>
      <section
        aria-label="Summary"
        className="grid grid-cols-2 gap-px overflow-hidden rounded-panel border border-border bg-border lg:grid-cols-4"
      >
        <Figure
          label="Equivalent API cost"
          {...(floor > 0 && !allUnpriced ? { prefix: budgetAmountWords('', true).trim() } : {})}
          value={allUnpriced ? 'Unpriced' : formatUsd(totals.costMicros)}
          warn={totals.unpriced > 0}
          note={
            totals.unpriced > 0
              ? `${totals.unpriced} of ${plural(totals.sessions, 'session')} unpriced, not included`
              : 'At API rates; not what a plan bills'
          }
        />
        <Figure
          label="Tokens"
          {...(floor > 0 && totals.tokensUnknown < totals.sessions
            ? { prefix: budgetAmountWords('', true).trim() }
            : {})}
          value={formatTokens(tokens)}
          note={
            [
              ...(input > 0 ? [`${Math.round((100 * totals.tokens.cacheRead) / input)}% of input from cache`] : []),
              ...(totals.tokensUnknown > 0 ? [`${totals.tokensUnknown} not counted`] : []),
            ].join(' · ') || 'Input and output'
          }
        />
        <Figure
          label="Turns"
          {...(floor > 0 && totals.sessions > 0 ? { prefix: budgetAmountWords('', true).trim() } : {})}
          value={formatCount(totals.turns)}
          note={totals.sessions > 0 ? `${(totals.turns / totals.sessions).toFixed(1)} per session` : 'No sessions'}
        />
        <Figure
          label="Active time"
          value={formatDuration(totals.activeMs / 1000)}
          warn={totals.activeUnknown > 0 && activeSessions === 0}
          note={
            activeSessions === 0
              ? totals.sessions === 0
                ? 'No sessions'
                : 'Not recorded for these sessions'
              : [
                  `${formatDuration(totals.activeMs / 1000 / activeSessions)} / session`,
                  ...(totals.activeTurns > 0
                    ? [`${formatDuration(totals.activeMs / 1000 / totals.activeTurns)} / turn`]
                    : []),
                ].join(' · ')
          }
        />
      </section>
      <dl className="m-0 flex flex-wrap gap-x-md gap-y-xs text-meta text-muted" data-analytics-secondary="">
        <div className="flex gap-xs">
          <dt>Sessions</dt>
          <dd className="m-0 tabular-nums text-fg">{formatCount(totals.sessions)}</dd>
        </div>
        <div className="flex gap-xs">
          <dt>Wall time</dt>
          <dd className="m-0 tabular-nums text-fg">
            {wallSessions === 0 ? '—' : formatDuration(totals.wallMs / 1000)}
            {wallSessions > 0 && (
              <span className="text-muted"> · {formatDuration(totals.wallMs / 1000 / wallSessions)} / session</span>
            )}
          </dd>
        </div>
        {busiest && (
          <div className="flex gap-xs">
            <dt>Busiest day</dt>
            <dd className="m-0 tabular-nums text-fg">
              {formatDay(busiest.key)} · {plural(busiest.countedSessions, 'session')}
            </dd>
          </div>
        )}
      </dl>
    </>
  );
}

/** One short note about the numbers; `key` names its data attribute (`data-analytics-<key>`). */
interface OverviewNote {
  readonly key: string;
  readonly text: string;
}

function OverviewSections({
  floor,
  notes,
  notesHeading,
  overview,
  bucketing,
  machines,
  names,
  commands,
}: {
  /** How many sessions of the period hold figures that are a floor: above 0, the cost is "at least". */
  readonly floor: number;
  readonly notes: readonly OverviewNote[];
  readonly notesHeading: string | null;
  readonly overview: AnalyticsOverview;
  readonly bucketing: AnalyticsBucketing;
  readonly machines: number;
  /** Names of the ferrets running now, by id (from the running list the page already read). */
  readonly names: ReadonlyMap<string, string>;
  readonly commands: ReactNode;
}) {
  const [metric, setMetric] = useState<OverviewMetric>('cost');
  const cool = useDataView() === 'cool';
  const buckets = bucketing === 'day' ? overview.days : overviewWeeks(overview.days, overview.rows);
  const points = overviewChartPoints(buckets, metric, bucketing);
  return (
    <FoldPage page={INSIGHTS_FOLD_PAGE}>
      <Figures floor={floor} overview={overview} />

      {overview.partialDays > 0 && (
        <p role="status" className="m-0 text-meta text-warn">
          {overview.partialDays} busy day{overview.partialDays === 1 ? ' was' : 's were'} only partly listed, so the
          figures for {overview.partialDays === 1 ? 'it are' : 'them are'} a lower bound.
        </p>
      )}

      {/* The measure decides what Over time and every split show, so it is never behind a fold or a hidden section. */}
      <div className="min-w-0 sm:w-fit sm:min-w-[24rem]" data-analytics-measure="">
        <Segmented<OverviewMetric>
          fit
          label="Measure"
          name="analytics-metric"
          options={OVERVIEW_METRICS.map(option => ({ id: option, label: METRIC_LABELS[option] }))}
          value={metric}
          onChoose={setMetric}
        />
      </div>
      <FoldControls />

      {notes.length === 0 ? null : (
        <Fold
          className="border-t border-border"
          level={3}
          id="about-numbers"
          summary={notesHeading ?? ''}
          title="About these numbers"
        >
          <ul className="m-0 grid list-none gap-xs p-0 pb-md text-meta text-warn" data-analytics-notes="">
            {notes.map(note => (
              <li key={note.key} {...{ [`data-analytics-${note.key}`]: '' }}>
                {note.text}
              </li>
            ))}
          </ul>
        </Fold>
      )}

      <Fold
        className="border-t border-border"
        level={3}
        id="over-time"
        summary={overTimeSummary(overview.totals, metric, overview.days.length)}
        title="Over time"
      >
        <section aria-label="Over time" className="grid min-w-0 gap-sm pb-md">
          <AnalyticsMetricChart
            title={`${METRIC_TITLES[metric]} per ${bucketing}`}
            series={overviewChartSeries(metric, hasRunning(buckets))}
            points={points}
            format={value => formatMetric(metric, value)}
            formatAxis={
              metric === 'cost'
                ? formatAxisUsd
                : metric === 'active'
                  ? formatAxisDuration
                  : value => formatTokens(value)
            }
            {...(metric === 'active' ? { axisTicks: durationAxisTicks } : {})}
            flagNote={`has ${UNKNOWN_WORDS[metric]} sessions`}
            emptyText="Nothing in this period."
          />
        </section>
      </Fold>

      {OVERVIEW_SPLITS.map(split => (
        <Fold
          className="border-t border-border"
          level={3}
          id={`split-${split}`}
          key={split}
          summary={splitSummary(overview.rows, split, metric)}
          title={SPLIT_TITLES[split]}
        >
          <div className="grid min-w-0 content-start gap-sm pb-md" data-analytics-split={split}>
            <p className="m-0 text-meta text-muted">{METRIC_TITLES[metric]}</p>
            {cool ? (
              <SplitDonut {...splitProps(overview.rows, split, metric)} total={METRIC_TITLES[metric]} />
            ) : (
              <MetricSplit {...splitProps(overview.rows, split, metric)} />
            )}
          </div>
        </Fold>
      ))}
      {commands === undefined ? null : (
        <Fold
          className="border-t border-border"
          id="commands"
          level={3}
          summary={COMMANDS_CLOSED_LINE}
          title="Commands"
        >
          <div className="grid min-w-0 content-start gap-sm pb-md" data-analytics-split="commands">
            <p className="m-0 text-meta text-muted">what running things cost</p>
            {commands}
          </div>
        </Fold>
      )}

      {cool && (
        <Fold
          className="border-t border-border"
          level={3}
          id="side-by-side"
          summary={SIDE_BY_SIDE_CLOSED_LINE}
          title="Side by side"
        >
          <SideBySide rows={overview.rows} />
        </Fold>
      )}

      <TopSessions sessions={overview.topSessions} machines={machines} names={names} />
    </FoldPage>
  );
}

const ORDER_FORMAT: Readonly<Record<TopSessionOrder, (value: number) => string>> = {
  tokens: formatTokens,
  duration: formatDuration,
  cost: value => formatUsd(Math.round(value * 1_000_000)),
};

const orderUnknown = (session: OverviewTopSession, order: TopSessionOrder): number =>
  order === 'tokens'
    ? session.totals.tokensUnknown
    : order === 'duration'
      ? session.totals.activeUnknown
      : session.totals.unpriced;

function TopSessions({
  sessions,
  machines,
  names,
}: {
  readonly sessions: readonly OverviewTopSession[];
  readonly machines: number;
  /** Names of the ferrets running now, from the list the page already holds: a lead without a row in the answer is named from it. */
  readonly names: ReadonlyMap<string, string>;
}) {
  const [order, setOrder] = useState<TopSessionOrder>('tokens');
  const [all, setAll] = useState(false);
  const ranked = rankTopSessions(sessions, order);
  const shown = all ? ranked : ranked.slice(0, TOP_SESSIONS_SHOWN);
  return (
    <Fold
      className="border-t border-border"
      level={3}
      id="top-sessions"
      summary={topSessionsSummary(sessions)}
      title="Top sessions"
    >
      <div className="grid min-w-0 content-start gap-sm pb-md">
        <div className="flex flex-wrap items-center justify-end gap-x-md gap-y-sm">
          <div className="w-60">
            <Segmented<TopSessionOrder>
              label="Rank sessions by"
              name="analytics-top-order"
              options={TOP_SESSION_ORDERS.map(option => ({ id: option, label: ORDER_LABELS[option] }))}
              value={order}
              onChoose={setOrder}
            />
          </div>
        </div>
        {shown.length === 0 ? (
          <p className="m-0 text-cell text-muted">No sessions in this period.</p>
        ) : (
          <ul aria-label={`Sessions by ${ORDER_LABELS[order].toLowerCase()}`} className="m-0 grid list-none gap-0 p-0">
            {shown.map(session => (
              <TopSessionRow
                key={`${session.daemonId}\n${session.id}`}
                session={session}
                order={order}
                showMachine={machines > 1}
                name={names.get(session.id)}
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
      </div>
    </Fold>
  );
}

/** The names of the ferrets running now, by id, from the running list the page already read; nothing is asked for them. */
const ferretNames = (costs: readonly CostRead[] | undefined): ReadonlyMap<string, string> =>
  new Map(
    (costs ?? []).flatMap(read =>
      read.status === 'answered'
        ? read.cost.sessions.map((session): [string, string] => [session.id, session.name])
        : [],
    ),
  );

function TopSessionRow({
  session,
  order,
  showMachine,
  name,
}: {
  readonly name: string | undefined;
  readonly session: OverviewTopSession;
  readonly order: TopSessionOrder;
  readonly showMachine: boolean;
}) {
  const router = useOptionalRouter();
  const value = topSessionValue(session, order);
  const unknown = orderUnknown(session, order);
  const meta = [
    // First, so a line cut at the edge (390 px) keeps it.
    ...(session.rootCounted ? [] : ['its own session is not counted here']),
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
        <span className="min-w-0 truncate font-semibold text-fg">{session.label ?? name ?? session.id}</span>
        <span
          className={`mono whitespace-nowrap text-right font-semibold tabular-nums ${value === null ? 'text-warn' : 'text-fg'}`}
          title={
            unknown > 0
              ? `${unknown} of ${plural(session.totals.sessions, 'session')} ${ORDER_UNKNOWN[order]}`
              : undefined
          }
        >
          {value === null
            ? ORDER_UNKNOWN[order]
            : `${session.atLeast && order !== 'duration' ? 'at least ' : unknown > 0 ? '≥ ' : ''}${ORDER_FORMAT[order](value)}`}
        </span>
        <span className="col-span-2 min-w-0 truncate text-2xs text-muted">{meta.join(' · ')}</span>
      </RouteLink>
    </li>
  );
}

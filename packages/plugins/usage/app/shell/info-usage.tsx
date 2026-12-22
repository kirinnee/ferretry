/**
 * `ferret.side:usage`: Info › Usage — context and turns (the ferret's live reading; the analytics row only when that
 * route is unavailable), tokens and cost (its analytics row), spend now, and the quota of its login. Unknown is never
 * drawn as zero.
 */
import { useFerretWorkspace, useOptionalRouter, useRead } from '@ferretry/app';
import { Loading, RouteLink } from '@ferretry/app/ui';
import { type FerretLiveRead, FerretLiveReadSchema } from '@ferretry/core-ferrets/contract';
import { type ReactNode, useEffect, useState } from 'react';
import {
  type AnalyticsRawSession,
  type CostFigure,
  costWords,
  figureKind,
  type LiveCost,
  partlyRead,
  sessionsMissing,
} from '../../contract/index.ts';
import { usageRoutes } from '../api.ts';
import { fetchSessionAnalytics } from '../features/analytics/analytics-api.ts';
import { costGapReason } from '../features/analytics/analytics-cost-gaps.ts';
import { formatTokens, formatUsd } from '../features/analytics/analytics-overview.ts';
import { analyticsIdQuery } from '../features/analytics/session-analytics-query.ts';
import { usdText } from '../features/context/format.ts';
import { type DaemonUsageStore, useUsage } from '../lib/usage-store.ts';
import { browserClock, daemonInsightsPath, type UsageClient, useDaemonConnection } from '../shell.ts';
import { quotaMoneyText, quotaResetsIn } from './quota-readout.tsx';

/** The `ferret.side` panel Usage's manifest places beside the chat. */
const INSIGHTS_PANEL = 'insights';
const POLL_MS = 10_000;

type Polled<Value> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'read'; readonly value: Value };

/** Reads while the card is open: what the last read said, and `unavailable` if it failed (never a stale figure). */
function usePolled<Value>(
  read: (signal: AbortSignal) => Promise<Value>,
  client: UsageClient,
  subject: string | undefined,
): Polled<Value> {
  const [state, setState] = useState<Polled<Value>>({ kind: 'loading' });
  // biome-ignore lint/correctness/useExhaustiveDependencies: the client and the subject are the identity of what is read
  useEffect(() => {
    const abort = new AbortController();
    const poll = (): void => {
      read(abort.signal).then(
        value => abort.signal.aborted || setState({ kind: 'read', value }),
        () => abort.signal.aborted || setState({ kind: 'unavailable' }),
      );
    };
    setState({ kind: 'loading' });
    poll();
    const timer = setInterval(poll, POLL_MS);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [client, subject]);
  return state;
}

/** `~$0.12`: `~` marks an estimate, `*` a floor, `unpriced (n)` calls with no price at all, never $0. */
const spendText = (figure: CostFigure, coverage?: LiveCost['coverage'], detail = false, partial = false): string =>
  costWords(figure, coverage, usdText, detail, partial);
const figureText = (figure: CostFigure, partial: boolean): string =>
  spendText(figure, undefined, figureKind(figure) === 'unpriced', partial);

const percentOf = (value: number): number => Math.max(0, Math.min(100, Math.round(value)));

function Row({
  label,
  hint,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      className="flex min-w-0 items-baseline justify-between gap-sm text-cell"
      data-info-row={label}
      {...(hint === undefined ? {} : { title: hint })}
    >
      <span className="text-muted">{label}</span>
      <span className="flex min-w-0 items-baseline gap-xs">{children}</span>
    </div>
  );
}
const Muted = ({ children }: { readonly children: ReactNode }) => <span className="text-muted">{children}</span>;
const Note = ({ children }: { readonly children: ReactNode }) => <p className="m-0 text-meta text-muted">{children}</p>;
const Mono = ({ children }: { readonly children: ReactNode }) => <span className="mono tabular-nums">{children}</span>;

function Meter({ label, percent }: { readonly label: string; readonly percent: number }) {
  return (
    <span className="flex items-center gap-xs">
      <progress aria-label={label} max={100} value={percentOf(percent)} />
      <span className="mono tabular-nums">{percentOf(percent)}%</span>
    </span>
  );
}

function tokensText(row: AnalyticsRawSession): string {
  const parts = [
    ['in', row.inputTokens],
    ['out', row.outputTokens],
    ['cache', row.cachedInputTokens],
  ].flatMap(([label, value]) => (value === null ? [] : [`${label} ${formatTokens(value as number)}`]));
  return parts.length === 0 ? 'unknown' : parts.join(' · ');
}

/** How much of a floor was priced ("3 of 12 priced"), so a `*` is never a bare asterisk. */
const PricedPart = ({ figure }: { readonly figure: CostFigure }) =>
  figureKind(figure) === 'floor' ? (
    <Muted>{`${figure.calls - figure.unpricedCalls} of ${figure.calls} priced`}</Muted>
  ) : null;

/** The last hour, day and week and the run so far, each an API-equivalent estimate; unread is said, never a $0. */
function SpendNow({
  spend,
  own,
}: {
  readonly spend: Polled<LiveCost>;
  readonly own: (cost: LiveCost) => LiveCost['sessions'][number] | undefined;
}) {
  if (spend.kind === 'loading') return null;
  const heading = <h3 className="m-0 mt-2 text-meta font-semibold text-muted">Spend now · estimate</h3>;
  if (spend.kind === 'unavailable')
    return (
      <>
        {heading}
        <Row label="Spend">
          <Muted>not available from this machine</Muted>
        </Row>
      </>
    );
  const cost = spend.value;
  const mine = own(cost);
  if (mine === undefined || (mine.status !== 'read' && mine.status !== 'partial'))
    return (
      <>
        {heading}
        <Row label="Spend" hint={cost.note}>
          <Muted>{mine?.note ?? 'not counted yet'}</Muted>
        </Row>
      </>
    );
  const shown = [
    ...Object.values(mine.windows),
    ...Object.values(cost.windows),
    ...(mine.total === null ? [] : [mine.total]),
  ];
  const kinds = new Set(shown.map(figureKind));
  // A partly read ferret has counted only so far: its figures are floors. So is a window that lost calls to its cap.
  const partial = mine.status === 'partial';
  const lost = mine.floor ?? [];
  const isFloor =
    kinds.has('floor') ||
    partial ||
    lost.length > 0 ||
    (cost.floor?.length ?? 0) > 0 ||
    partlyRead(cost.coverage) ||
    sessionsMissing(cost.coverage) > 0;
  const floorHint = isFloor
    ? 'Some calls had no price, some sessions are not counted yet or are only partly read, so a figure marked * is a floor.'
    : cost.note;
  const pack = cost.sessions.length > 1 ? cost.windows : null;
  return (
    <>
      {heading}
      {(
        [
          ['Last hour', '1h'],
          ['Last day', '24h'],
          ['Last week', '7d'],
        ] as const
      ).map(([label, key]) => (
        <Row key={key} label={label} hint={floorHint}>
          <Mono>{figureText(mine.windows[key], partial || lost.includes(key))}</Mono>
          <PricedPart figure={mine.windows[key]} />
        </Row>
      ))}
      {mine.total === null ? null : (
        <Row label="Run so far" hint={floorHint}>
          <Mono>{figureText(mine.total, partial)}</Mono>
          <PricedPart figure={mine.total} />
        </Row>
      )}
      {pack === null ? null : (
        <Row label="With helpers" hint={`${cost.note} Last day, this ferret and ${cost.sessions.length - 1} below it.`}>
          <Mono>{spendText(pack['24h'], cost.coverage, false, cost.floor?.includes('24h') === true)}</Mono>
          <Muted>last day</Muted>
        </Row>
      )}
      {isFloor ? (
        <Note>
          * a floor: some calls had no price, some sessions are not counted yet or only partly read, or a long session
          lost its oldest detail.
        </Note>
      ) : null}
      {partial && mine.note !== undefined ? <Note>{mine.note}</Note> : null}
      {kinds.has('unpriced') ? (
        <Note>Unpriced: calls ran and none had a price in the catalog, so there is no figure, and it is not zero.</Note>
      ) : null}
      {cost.coverage.why === undefined ? null : <Note>{cost.coverage.why}</Note>}
    </>
  );
}

export function FerretUsageInfoPanel({
  client,
  store,
  subject,
  now = () => browserClock.now().getTime(),
}: {
  readonly client: UsageClient;
  readonly store: DaemonUsageStore;
  readonly subject?: string;
  readonly now?: () => number;
}) {
  const connection = useDaemonConnection();
  const router = useOptionalRouter();
  const workspace = useFerretWorkspace();
  useUsage(store);
  const live = usePolled<FerretLiveRead>(
    async signal =>
      FerretLiveReadSchema.parse(
        await client.call('GET /v1/ferrets/:ferretId/live', { params: { ferretId: subject ?? '' }, signal }),
      ),
    client,
    subject,
  );
  const spend = usePolled<LiveCost>(
    signal => usageRoutes(client).cost({ query: { under: subject ?? '' }, quiet: true, signal }),
    client,
    subject,
  );
  const analytics = useRead(async () => {
    if (subject === undefined) return null;
    const response = await fetchSessionAnalytics(
      connection,
      client,
      { daemonId: connection.daemonId, sessionId: subject },
      analyticsIdQuery(subject),
    );
    return response.kind === 'raw' ? (response.results.find(entry => entry.id === subject) ?? null) : null;
  }, [client, connection, subject]);
  if (subject === undefined) return null;

  const row = analytics.value ?? null;
  const readState = analytics.value !== undefined ? 'ready' : analytics.error !== undefined ? 'failed' : 'loading';
  const liveRead = live.kind === 'read' ? live.value : undefined;
  // The live reading wins (the analytics row is the end of the PREVIOUS turn during a long one); the row stands in only
  // when the route is unavailable.
  const pending = liveRead === undefined && (live.kind === 'loading' || readState === 'loading');
  const contextPercent = liveRead ? liveRead.contextPercent : (row?.contextEndPercent ?? null);
  const contextWindow = liveRead && liveRead.contextPercent !== null ? liveRead.contextWindow : null;
  const contextTokens = liveRead && liveRead.contextPercent !== null ? liveRead.contextTokens : null;
  const turns = liveRead ? liveRead.turns : (row?.turns ?? null);
  const contextWords =
    contextWindow === null
      ? null
      : contextTokens === null
        ? `of ${formatTokens(contextWindow)} tokens`
        : `${formatTokens(contextTokens)} of ${formatTokens(contextWindow)} tokens`;
  const contextHint =
    contextTokens !== null && contextWindow !== null
      ? `${contextTokens.toLocaleString('en-US')} of ${contextWindow.toLocaleString('en-US')} tokens used in the context window`
      : undefined;

  // Inside this ferret's own workspace the link brings its Insights panel on screen; elsewhere it is the machine's page.
  const here =
    workspace !== null &&
    workspace.daemon === connection.daemonId &&
    workspace.ferret === subject &&
    workspace.shows(INSIGHTS_PANEL)
      ? workspace
      : null;
  const quota = row?.agent == null ? null : store.quotaFor(row.agent);
  const stamp = now();
  const windows = (
    [
      ['5 hours', quota?.fiveHourPercent, quota?.fiveHourResetAt],
      ['Week', quota?.weeklyPercent, quota?.weeklyResetAt],
    ] as const
  ).flatMap(([label, percent, resetAt]) => {
    if (percent == null) return [];
    const resets = quotaResetsIn(resetAt, stamp);
    return [
      <Row key={label} label={label}>
        <Meter label={`${label} quota used`} percent={percent} />
        {resets === null ? null : <Muted>resets in {resets}</Muted>}
      </Row>,
    ];
  });
  const reading = <Loading kind="bar" label="Reading…" />;

  return (
    <section aria-label="Usage" className="grid min-w-0 gap-sm px-panel py-3" data-info-usage={readState}>
      {readState === 'loading' ? reading : null}
      {readState === 'failed' ? (
        <Muted>
          Couldn’t read: {analytics.error instanceof Error ? analytics.error.message : String(analytics.error)}
        </Muted>
      ) : null}
      {readState === 'ready' && row === null && (liveRead?.turns ?? 0) === 0 ? (
        <Muted>No turns recorded yet</Muted>
      ) : null}
      <Row label="Context" {...(contextHint === undefined ? {} : { hint: contextHint })}>
        {pending ? (
          reading
        ) : contextPercent === null ? (
          <Muted>Not reported yet</Muted>
        ) : (
          <>
            <Meter label="Context used" percent={contextPercent} />
            {contextWords === null ? null : <Muted>{contextWords}</Muted>}
          </>
        )}
      </Row>
      <Row label="Turns">{pending ? reading : turns === null ? <Muted>unknown</Muted> : String(turns)}</Row>
      <SpendNow spend={spend} own={cost => cost.sessions.find(session => String(session.id) === subject)} />
      {row === null ? null : (
        <>
          <Row label="Tokens">{tokensText(row)}</Row>
          <Row label="Cost (equiv.)">
            {row.equivalentApiCostUsdMicros === null ? (
              <Muted>
                usage unknown — {row.costGap == null ? 'no pricing for this model' : costGapReason(row.costGap)}
              </Muted>
            ) : (
              <>
                {formatUsd(row.equivalentApiCostUsdMicros)}
                <Muted>this ferret</Muted>
              </>
            )}
          </Row>
        </>
      )}
      <Row label="Insights">
        <RouteLink
          className="text-cell"
          data-info-open-insights=""
          title={here === null ? 'Open the machine’s Insights' : 'Show this ferret’s Insights panel'}
          to={daemonInsightsPath(connection.daemonId)}
          {...(here === null
            ? router
              ? { onNavigate: router.navigate }
              : {}
            : { onNavigate: () => here.showPanel(INSIGHTS_PANEL) })}
        >
          Open Insights
        </RouteLink>
      </Row>
      {row === null ? null : (
        <>
          <h3 className="m-0 mt-2 text-meta font-semibold text-muted">Login quota · {row.agent ?? 'unknown login'}</h3>
          {windows.length === 0 ? (
            <Row label="Quota">{quotaMoneyText(quota) ?? <Muted>usage unknown</Muted>}</Row>
          ) : (
            windows
          )}
          {quota?.atLimit === true ? <Row label="State">At its limit</Row> : null}
        </>
      )}
    </section>
  );
}

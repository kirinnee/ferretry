/**
 * `ferret.side:usage`: Info › Usage — how full this ferret's context is, what its turns have cost, and how much of its
 * login's quota is left (today's `session-info/info-usage.tsx`).
 *
 * Every number has a source and none is invented: context and turns are the ferret's live reading (a fact it does not
 * state is unknown; the analytics row stands in only when the live route is unavailable), tokens and cost are this
 * ferret's own analytics row (read scoped to the ferret, where the daemon enforces the id), and the quota is the
 * daemon's passive usage feed for the login the row names. The row gates only tokens, cost and quota. A total the analytics could not price says "unknown", never $0.00, and a login with no
 * quota reading says "usage unknown". The quota says when it was read, and a window that has refilled since has no number.
 */
import { useFerretWorkspace, useOptionalRouter } from '@ferretry/app';
import { Loading, RouteLink } from '@ferretry/app/ui';
import { type FerretLiveRead, FerretLiveReadSchema } from '@ferretry/core-ferrets/contract';
import { useEffect, useState } from 'react';
import { quotaWords } from '@ferretry/plugin-logins/contract';
import {
  type AnalyticsRawSession,
  type CostFigure,
  figureKind,
  costFloorReason,
  costFloorSentence,
  costOfLoginWords,
  partlyRead,
  quotaNow,
  sessionsMissing,
} from '../../contract/index.ts';
import { fetchSessionAnalytics } from '../features/analytics/analytics-api.ts';
import { costGapReason } from '../features/analytics/analytics-cost-gaps.ts';
import { formatTokens, formatUsd } from '../features/analytics/analytics-overview.ts';
import { analyticsIdQuery } from '../features/analytics/session-analytics-query.ts';
import { useUsage } from '../hooks/use-usage.ts';
import { type LiveSpend, spendText, useLiveSpend } from '../lib/live-cost.ts';
import type { DaemonUsageStore } from '../lib/usage-store.ts';
import { browserClock, daemonInsightsPath, type UsageClient, useDaemonConnection } from '../shell.ts';
import { quotaMoneyText, quotaResetsIn } from './quota-readout.tsx';

/** This ferret's own analytics: the `ferret.side` panel Usage's manifest places beside the chat. */
const INSIGHTS_PANEL = 'insights';

/** How often the live turns and context are read again while the panel is open. */
const LIVE_POLL_MS = 10_000;

/** What the live route said: nothing yet, its answer, or that it is not there (an error, a 404, a 501, an odd answer). */
type Live =
  | { readonly kind: 'loading' }
  | { readonly kind: 'read'; readonly read: FerretLiveRead }
  | { readonly kind: 'unavailable' };

/**
 * The ferret's turns and context as its state document stands now (`GET /v1/ferrets/:ferretId/live`): the analytics
 * end-of-turn row is only the previous turn's numbers during a long turn, so this is read in preference. A successful
 * read is the answer even for a fact it does not state (that fact is unknown, never the row's); the row stands in
 * only when the route itself is unavailable.
 */
function useLive(client: UsageClient, subject: string | undefined): Live {
  const [live, setLive] = useState<Live>({ kind: 'loading' });
  useEffect(() => {
    if (subject === undefined) return;
    let current = true;
    const read = (): void => {
      client.call('GET /v1/ferrets/:ferretId/live', { params: { ferretId: subject } }).then(
        answer => {
          if (!current) return;
          const parsed = FerretLiveReadSchema.safeParse(answer);
          setLive(parsed.success ? { kind: 'read', read: parsed.data } : { kind: 'unavailable' });
        },
        () => {
          if (current) setLive({ kind: 'unavailable' });
        },
      );
    };
    setLive({ kind: 'loading' });
    read();
    const timer = setInterval(read, LIVE_POLL_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [client, subject]);
  return live;
}

/** The context and turns as the panel draws them, and where they came from. */
type Figures =
  | { readonly kind: 'pending' }
  | {
      readonly kind: 'known';
      readonly contextPercent: number | null;
      readonly contextWindow: number | null;
      readonly contextTokens: number | null;
      readonly turns: number | null;
    };

/** Live when the route answered (a fact it leaves out is unknown); the analytics row only when the route is unavailable. */
function figuresOf(live: Live, analytics: Read, row: AnalyticsRawSession | null): Figures {
  if (live.kind === 'read')
    return {
      kind: 'known',
      contextPercent: live.read.contextPercent,
      contextWindow: live.read.contextPercent === null ? null : live.read.contextWindow,
      contextTokens: live.read.contextPercent === null ? null : live.read.contextTokens,
      turns: live.read.turns,
    };
  if (live.kind === 'loading' || analytics.kind === 'loading') return { kind: 'pending' };
  return {
    kind: 'known',
    contextPercent: row?.contextEndPercent ?? null,
    contextWindow: null,
    contextTokens: null,
    turns: row?.turns ?? null,
  };
}

type Read =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly row: AnalyticsRawSession | null }
  | { readonly kind: 'failed'; readonly reason: string };

/** “124K of 200K tokens”: the used count only beside the window it is out of; the window alone says “of 200K tokens”. */
function contextWordsOf(figures: Extract<Figures, { kind: 'known' }>): string | null {
  if (figures.contextWindow === null) return null;
  const window = formatTokens(figures.contextWindow);
  return figures.contextTokens === null
    ? `of ${window} tokens`
    : `${formatTokens(figures.contextTokens)} of ${window} tokens`;
}

const percentOf = (value: number): number => Math.max(0, Math.min(100, Math.round(value)));

function Row({
  label,
  hint,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly children: React.ReactNode;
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

const Muted = ({ children }: { readonly children: React.ReactNode }) => <span className="text-muted">{children}</span>;

function Meter({ label, percent }: { readonly label: string; readonly percent: number }) {
  const value = percentOf(percent);
  return (
    <span className="flex items-center gap-xs">
      <progress aria-label={label} max={100} value={value} />
      <span className="mono tabular-nums">{value}%</span>
    </span>
  );
}

function tokensText(row: AnalyticsRawSession): string {
  const part = (label: string, value: number | null) => (value === null ? null : `${label} ${formatTokens(value)}`);
  const parts = [
    part('in', row.inputTokens),
    part('out', row.outputTokens),
    part('cache', row.cachedInputTokens),
  ].filter((text): text is string => text !== null);
  return parts.length === 0 ? 'unknown' : parts.join(' · ');
}

/** A figure in words; calls with no price at all get the long sentence, since a card has the room for it. */
const figureText = (figure: CostFigure, partial: boolean): string =>
  spendText(figure, undefined, figureKind(figure) === 'unpriced', partial);

/** How much of a floor was priced ("3 of 12 priced"), so a `*` is never a bare asterisk; nothing for a figure that is whole or absent. */
function PricedPart({ figure }: { readonly figure: CostFigure }) {
  return figureKind(figure) === 'floor' ? (
    <Muted>{`${String(figure.calls - figure.unpricedCalls)} of ${String(figure.calls)} priced`}</Muted>
  ) : null;
}

/**
 * What this ferret is spending as it runs: the last hour, day and week, and the run so far, each marked `~` as an
 * API-equivalent estimate. A ferret not read yet says so, and a daemon that cannot answer says that: neither is a $0.
 */
function SpendNow({ spend }: { readonly spend: LiveSpend }) {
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
  const { cost, own } = spend;
  if (own === undefined || (own.status !== 'read' && own.status !== 'partial'))
    return (
      <>
        {heading}
        <Row label="Spend" hint={cost.note}>
          <Muted>{own?.note ?? 'not counted yet'}</Muted>
        </Row>
      </>
    );
  const shown = [
    ...Object.values(own.windows),
    ...Object.values(cost.windows),
    ...(own.total === null ? [] : [own.total]),
  ];
  const kinds = new Set(shown.map(figureKind));
  // A partly read ferret (its read paused, was cut short or is still going) has counted only so far: its figures are floors,
  // and before its first counted call it has none.
  const partial = own.status === 'partial';
  // A window in which the session lost calls to its cell cap (the oldest detail is dropped) is a floor too, and only that window.
  const lost = own.floor ?? [];
  const isFloor =
    kinds.has('floor') ||
    partial ||
    lost.length > 0 ||
    (cost.floor?.length ?? 0) > 0 ||
    partlyRead(cost.coverage) ||
    sessionsMissing(cost.coverage) > 0;
  const floor = isFloor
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
        <Row key={key} label={label} hint={floor}>
          <span className="mono tabular-nums">{figureText(own.windows[key], partial || lost.includes(key))}</span>
          <PricedPart figure={own.windows[key]} />
        </Row>
      ))}
      {own.total === null ? null : (
        <Row label="Run so far" hint={floor}>
          <span className="mono tabular-nums">{figureText(own.total, partial)}</span>
          <PricedPart figure={own.total} />
        </Row>
      )}
      {pack === null ? null : (
        <Row
          label="With helpers"
          hint={`${cost.note} Last day, this ferret and ${String(cost.sessions.length - 1)} below it.`}
        >
          <span className="mono tabular-nums">
            {spendText(pack['24h'], cost.coverage, false, cost.floor?.includes('24h') === true)}
          </span>
          <Muted>last day</Muted>
        </Row>
      )}
      {isFloor ? (
        <p className="m-0 text-meta text-muted">
          * a floor: some calls had no price, some sessions are not counted yet or only partly read, or a long session
          lost its oldest detail.
        </p>
      ) : null}
      {partial && own.note !== undefined ? <p className="m-0 text-meta text-muted">{own.note}</p> : null}
      {kinds.has('unpriced') ? (
        <p className="m-0 text-meta text-muted">
          No list price: calls ran and none had a price in the catalog, so there is no figure, and it is not zero.
        </p>
      ) : null}
      {cost.coverage.why === undefined ? null : <p className="m-0 text-meta text-muted">{cost.coverage.why}</p>}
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
  const [read, setRead] = useState<Read>({ kind: 'loading' });
  const live = useLive(client, subject);
  const spend = useLiveSpend(client, subject);
  useUsage(store, connection);
  useEffect(() => {
    if (subject === undefined) return;
    let current = true;
    setRead({ kind: 'loading' });
    fetchSessionAnalytics(
      connection,
      client,
      { daemonId: connection.daemonId, sessionId: subject },
      analyticsIdQuery(subject),
    ).then(
      response => {
        if (!current) return;
        const row = response.kind === 'raw' ? (response.results.find(entry => entry.id === subject) ?? null) : null;
        setRead({ kind: 'ready', row });
      },
      (reason: unknown) => {
        if (current) setRead({ kind: 'failed', reason: reason instanceof Error ? reason.message : String(reason) });
      },
    );
    return () => {
      current = false;
    };
  }, [client, connection, subject]);
  if (subject === undefined) return null;

  // Inside this ferret's own workspace, on this daemon, whose layout places the Insights panel, the link brings THIS
  // ferret's analytics on screen (v4 opened the ferret-scoped pane); anywhere else it is the machine's Insights page.
  const here =
    workspace !== null &&
    workspace.daemon === connection.daemonId &&
    workspace.ferret === subject &&
    workspace.shows(INSIGHTS_PANEL)
      ? workspace
      : null;
  const row = read.kind === 'ready' ? read.row : null;
  // The live reading wins: the analytics row is the end of the PREVIOUS turn while a long one runs. The row gates only
  // what the row alone holds (tokens, cost, quota); the live context, turns and Insights link stand without it.
  const figures = figuresOf(live, read, row);
  const contextWords = figures.kind === 'known' ? contextWordsOf(figures) : null;
  const contextHint =
    figures.kind === 'known' && figures.contextTokens !== null && figures.contextWindow !== null
      ? `${figures.contextTokens.toLocaleString('en-US')} of ${figures.contextWindow.toLocaleString('en-US')} tokens used in the context window`
      : null;
  const liveTurns = live.kind === 'read' ? (live.read.turns ?? 0) : 0;
  const quota =
    row?.agent == null ? null : store.quotaFor(connection.daemonId, { state: {}, config: { agent: row.agent } });
  const stamp = now();
  const quotaRead = quota === null ? undefined : quotaNow(quota, stamp);
  const windows = (
    [
      ['5 hours', quotaRead?.fiveHour],
      ['Week', quotaRead?.weekly],
    ] as const
  ).flatMap(([label, meaning]) => {
    if (meaning?.kind === 'refilled')
      return [
        <Row key={label} label={label}>
          <Muted>{quotaWords(meaning, stamp)}</Muted>
        </Row>,
      ];
    if (meaning?.kind !== 'live') return [];
    const resets = quotaResetsIn(meaning.resetsAt, stamp);
    return [
      <Row key={label} label={label}>
        <Meter label={`${label} quota used`} percent={meaning.usedPercent} />
        {resets === null ? null : <Muted>resets in {resets}</Muted>}
      </Row>,
    ];
  });

  const floor = row === null ? undefined : costFloorReason(row);

  return (
    <section aria-label="Usage" className="grid min-w-0 gap-sm px-panel py-3" data-info-usage={read.kind}>
      {read.kind === 'failed' ? <Muted>Couldn’t read: {read.reason}</Muted> : null}
      {read.kind === 'ready' && row === null && liveTurns === 0 ? <Muted>No turns recorded yet</Muted> : null}
      <Row label="Context" {...(contextHint === null ? {} : { hint: contextHint })}>
        {figures.kind === 'pending' ? (
          <Loading kind="bar" label="Reading…" />
        ) : figures.contextPercent === null ? (
          <Muted>Not reported yet</Muted>
        ) : (
          <>
            <Meter label="Context used" percent={figures.contextPercent} />
            {contextWords === null ? null : <Muted>{contextWords}</Muted>}
          </>
        )}
      </Row>
      <Row label="Turns">
        {figures.kind === 'pending' ? (
          <Loading kind="bar" label="Reading…" />
        ) : figures.turns === null ? (
          <Muted>unknown</Muted>
        ) : (
          String(figures.turns)
        )}
      </Row>
      <SpendNow spend={spend} />
      {row === null ? null : (
        <>
          <Row label="Tokens">{tokensText(row)}</Row>
          <Row label="Cost (equiv.)">
            {row.equivalentApiCostUsdMicros === null ? (
              <Muted>
                {costGapReason(row.costGap ?? 'unknown_pricing_model', {
                  model: row.pricingModel ?? row.unpricedModel,
                  harness: row.harness,
                })}
              </Muted>
            ) : (
              <>
                {costOfLoginWords(
                  `${floor === undefined ? '' : 'at least '}${formatUsd(row.equivalentApiCostUsdMicros)}`,
                  quota?.billing,
                  row.harness,
                )}
                <Muted>this ferret</Muted>
                {floor === undefined ? null : <Muted>{costFloorSentence(floor, { model: row.pricingModel })}</Muted>}
              </>
            )}
          </Row>
        </>
      )}
      {/* Where the tokens, cost and quota will stand: the live rows above are already true, so the wait sits in the place of what it is waiting for. */}
      {read.kind === 'loading' ? <Loading compact kind="panel" label="Reading the usage…" /> : null}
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
          {windows.length === 0 || quotaRead?.age === undefined ? null : (
            <Row label="Read">
              <Muted>{quotaRead.age}</Muted>
            </Row>
          )}
          {quotaRead?.atLimit === true ? <Row label="State">At its limit</Row> : null}
        </>
      )}
    </section>
  );
}

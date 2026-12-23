// SESSION COST — the side pane's answer to "what has this session cost so far?".
//
// Answer first: two numbers (this session, and this session with its children), then the split by
// model, then the context, turns and cache share. No table and no query box: every row is a label, a
// bar and an amount, so the amount is on screen at any pane width down to 320px. The query language is
// one link away — "Open in Insights" arrives at the Insights page with this session's tree already
// in Custom query.
//
// Two reads, both through the paired connection the pane was given. The session's own row goes through
// the session-scoped read, where the DAEMON enforces the id, so nothing in this pane can widen into a
// fleet query. Its children come from one read of the session's tree, filtered to its descendants here.
// A daemon or session switch remounts the body (it is keyed), so a late answer for the previous session
// lands in an unmounted instance and is never shown.

import { type AnalyticsRawSession, type AnalyticsResponse, InsightsChanged } from '../../../contract/index.ts';
import { ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { requestSidePanel, useOptionalRouter, useSlotPanels } from '@ferretry/app';
import { DataViewSwitch, Loading, RouteLink, useDataView, useDocumentVisible } from '@ferretry/app/ui';
import { FerretsChanged, FerretStateSchema } from '@ferretry/core-ferrets/contract';
import type { LiveUsageClient } from '../../hooks/use-config-file-changes.ts';

import {
  browserClock,
  type DaemonConnection,
  type DaemonSessionScope,
  daemonInsightsQueryPath,
  type UsageClient,
} from '../../shell.ts';
import { fetchAnalytics, fetchSessionAnalytics } from './analytics-api.ts';
import { CostSplit, UnpricedChip } from './analytics-cost-rows.tsx';
import { CostDonut, TokensDonut } from './analytics-cool.tsx';
import { formatTokens, formatUsd } from './analytics-overview.ts';
import { analyticsErrorMessage } from './analytics-response-view.tsx';
import { analyticsIdQuery } from './session-analytics-query.ts';
import { type SessionCost, sessionCost, sessionTreeMatcher } from './session-cost.ts';

/** What a read asks beyond its query: `running` adds the ferrets running now, as rows made when it is asked. */
export interface SessionAnalyticsAsk {
  readonly running?: boolean;
}

/** Injectable request seam for the session-scoped read. */
export type SessionAnalyticsRequest = (
  daemon: DaemonConnection,
  scope: DaemonSessionScope,
  query?: string,
  ask?: SessionAnalyticsAsk,
) => Promise<AnalyticsResponse>;

/** Injectable read of the session's tree (a fleet query). */
export type SessionFleetRequest = (
  daemon: DaemonConnection,
  query?: string,
  ask?: SessionAnalyticsAsk,
) => Promise<AnalyticsResponse>;

/** Shows this ferret's Time panel beside its chat: `daemon` is the machine, `ferret` the one this pane is about. */
type OpenTime = (target: { readonly daemon: string; readonly ferret: string }) => void;

const openTimePanel: OpenTime = ({ daemon, ferret }) => requestSidePanel({ daemon, ferret, panelId: 'time' });

/** The query "Open in Insights" carries: cost by model across this session's whole tree. */
export const sessionAnalyticsLinkQuery = (session: Pick<AnalyticsRawSession, 'id' | 'tree'>): string =>
  `sum by (model) ${sessionTreeMatcher(session)}`;

export interface SessionAnalyticsSurfaceProps {
  readonly connection: DaemonConnection;
  /** This daemon's client; the default reads go through it. */
  readonly client: UsageClient;
  readonly scope: DaemonSessionScope;
  /** Injectable for deterministic render and screenshot harnesses. */
  readonly requestAnalytics?: SessionAnalyticsRequest;
  /** Injectable fleet read used for the session's tree. */
  readonly requestFleetAnalytics?: SessionFleetRequest;
  /** Injectable: opens this ferret's Time panel. Defaults to the workspace's own side-panel request. */
  readonly openTime?: OpenTime;
  /** Injectable: whether the layout places Time beside this ferret. Defaults to the layout's own answer. */
  readonly timePlaced?: boolean;
  /** Injectable: the least wait between two reads made on events (many events at once are one read). */
  readonly rereadMs?: number;
  /** Injectable: how often a ferret that is running is read again (the Time panel's own live rhythm). */
  readonly liveMs?: number;
}

/** At most one read per this long on events: a burst of them is one read. */
const REREAD_MS = 2_500;
/** A ferret that is running is read again this often, as the Time panel does; one that ended but is not indexed yet, less often. */
const LIVE_POLL_MS = 5_000;
const ENDING_POLL_MS = 30_000;

/** The scrolling content only; the side pane owns the titlebar and close chrome. */
export function SessionAnalyticsSurface({
  connection,
  client,
  scope,
  requestAnalytics: injected,
  requestFleetAnalytics: injectedFleet,
  openTime = openTimePanel,
  timePlaced,
  rereadMs = REREAD_MS,
  liveMs = LIVE_POLL_MS,
}: SessionAnalyticsSurfaceProps) {
  // Time is offered only where the layout places it: a link to a panel that is not there would do nothing.
  const placed = useSlotPanels('ferret.side').some(panel => panel.plugin === 'usage' && panel.id === 'time');
  // Through the shell's per-daemon client by default.
  const requestAnalytics = useMemo<SessionAnalyticsRequest>(
    () => injected ?? ((daemon, target, query, ask) => fetchSessionAnalytics(daemon, client, target, query, ask)),
    [client, injected],
  );
  const requestFleet = useMemo<SessionFleetRequest>(
    () => injectedFleet ?? ((_daemon, query, ask) => fetchAnalytics(client, query, undefined, ask)),
    [client, injectedFleet],
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-panel pb-4 pt-3 scroll-thin">
      <SessionCostBody
        key={`${scope.daemonId}\u0000${scope.sessionId}`}
        connection={connection}
        daemonId={scope.daemonId}
        sessionId={scope.sessionId}
        client={client}
        requestAnalytics={requestAnalytics}
        requestFleet={requestFleet}
        openTime={openTime}
        timePlaced={timePlaced ?? placed}
        rereadMs={rereadMs}
        liveMs={liveMs}
      />
    </div>
  );
}

type CostState =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly error: string }
  /** Not in the index. `ferret` says what the registry says of it: running, ended, or that this page could not tell. */
  | { readonly status: 'not-counted'; readonly ferret: 'running' | 'ended' | 'unknown' }
  /**
   * Counted. `live`: the ferret is still running, so every figure is "so far". `unseen`: running ferrets of its tree that are not
   * counted yet or only read in part, so a total over the tree is a floor ("at least").
   */
  | { readonly status: 'ready'; readonly cost: SessionCost; readonly live: boolean; readonly unseen: number };

/**
 * What the registry says of this ferret: running (any state but stopped), ended, or unknown when the read fails or the
 * answer is not one this page knows. Never a guess: the page claims a state only when it was told.
 */
const ferretStateOf = async (client: UsageClient, ferretId: string): Promise<'running' | 'ended' | 'unknown'> => {
  try {
    const answer = await client.call('GET /v1/ferrets/:ferretId', { params: { ferretId }, quiet: true });
    const state = FerretStateSchema.safeParse((answer as { readonly state?: unknown } | null)?.state);
    if (!state.success) return 'unknown';
    return state.data === 'stopped' ? 'ended' : 'running';
  } catch {
    return 'unknown';
  }
};

/** The daemon's word for a cost it could not state because the transcript was not read to its end. */
const NOT_READ_GAP = 'transcript_incomplete';

/** One read of the ferret's cost, which fills the cache a running ferret's row is made from. A failure is no news: the next read tries again. */
const warmCost = async (client: UsageClient, ferretId: string): Promise<void> => {
  try {
    await client.call('GET /v1/usage/cost', { query: { under: ferretId }, quiet: true });
  } catch {
    /* the answer is read again anyway */
  }
};

const rawRows = (response: AnalyticsResponse): readonly AnalyticsRawSession[] =>
  response.kind === 'raw' ? response.results : [];

function SessionCostBody({
  connection,
  daemonId,
  sessionId,
  client,
  requestAnalytics,
  requestFleet,
  openTime,
  timePlaced,
  rereadMs,
  liveMs,
}: {
  readonly connection: DaemonConnection;
  readonly liveMs: number;
  readonly client: UsageClient;
  readonly openTime: OpenTime;
  readonly timePlaced: boolean;
  readonly rereadMs: number;
  readonly daemonId: DaemonSessionScope['daemonId'];
  readonly sessionId: string;
  readonly requestAnalytics: SessionAnalyticsRequest;
  readonly requestFleet: AnalyticsRequest;
}) {
  const [state, setState] = useState<CostState>({ status: 'loading' });
  const router = useOptionalRouter();

  // READ AGAIN when this ferret changes (it ended, it was resumed) or the index took a row: the old text stays while reading,
  // a burst of events is one read, and nothing is read while the page is hidden (one read when it is shown again).
  const [round, setRound] = useState(0);
  const visible = useDocumentVisible();
  const visibleNow = useRef(visible);
  visibleNow.current = visible;
  const missed = useRef(false);
  const waiting = useRef<(() => void) | undefined>(undefined);
  const wake = useCallback(() => {
    if (!visibleNow.current) {
      missed.current = true;
      return;
    }
    if (waiting.current !== undefined) return;
    waiting.current = browserClock.after(() => {
      waiting.current = undefined;
      if (visibleNow.current) setRound(previous => previous + 1);
      else missed.current = true;
    }, rereadMs);
  }, [rereadMs]);
  useEffect(() => {
    if (!visible || !missed.current) return;
    missed.current = false;
    setRound(previous => previous + 1);
  }, [visible]);
  useEffect(() => {
    const live = client as LiveUsageClient;
    const stopFerret = live.subscribe?.(FerretsChanged, change => {
      if (change.ferret === sessionId) wake();
    });
    const stopIndex = live.subscribe?.(InsightsChanged, () => wake());
    return () => {
      stopFerret?.();
      stopIndex?.();
      waiting.current?.();
      waiting.current = undefined;
    };
  }, [client, sessionId, wake]);

  // While the ferret runs the page is read again at the Time panel's rhythm, and nothing is read while it is hidden.
  const pollMs =
    state.status === 'ready' && state.live
      ? liveMs
      : state.status === 'not-counted' && state.ferret === 'running'
        ? liveMs
        : state.status === 'not-counted' && state.ferret === 'ended'
          ? ENDING_POLL_MS
          : undefined;
  useEffect(() => {
    if (pollMs === undefined || !visible) return;
    return browserClock.after(() => setRound(previous => previous + 1), pollMs);
  }, [pollMs, round, state, visible]);

  useEffect(() => {
    let current = true;
    const load = async (): Promise<CostState> => {
      const target = { daemonId, sessionId };
      const query = analyticsIdQuery(sessionId);
      // Ask for the ferrets running now. A daemon from before the parameter refuses it (400): then the read is made without it and
      // a running ferret has only the sentence, never a figure.
      let askRunning = true;
      const readOwn = async (): Promise<AnalyticsResponse> => {
        if (!askRunning) return await requestAnalytics(connection, target, query);
        try {
          return await requestAnalytics(connection, target, query, { running: true });
        } catch (reason) {
          if ((reason as { readonly status?: unknown } | null)?.status !== 400) throw reason;
          askRunning = false;
          return await requestAnalytics(connection, target, query);
        }
      };
      let own = await readOwn();
      let session = rawRows(own).find(row => row.id === sessionId);
      // A running ferret nobody has read yet is not counted: one read of its cost fills the cache the answer is made from, once.
      if (session === undefined && askRunning && (own.running?.notCounted ?? 0) > 0) {
        await warmCost(client, sessionId);
        own = await readOwn();
        session = rawRows(own).find(row => row.id === sessionId);
      }
      if (session === undefined) return { status: 'not-counted', ferret: await ferretStateOf(client, sessionId) };
      // Ended and not indexed yet: a row stands for it with its figures unknown; it is said as not counted, never as zero.
      if (session.state === 'ended' && session.tokens === null && session.costGap === NOT_READ_GAP)
        return { status: 'not-counted', ferret: 'ended' };
      const tree = await requestFleet(
        connection,
        sessionTreeMatcher(session),
        askRunning ? { running: true } : undefined,
      );
      return {
        status: 'ready',
        cost: sessionCost(session, rawRows(tree), tree.kind === 'raw' && tree.truncated),
        live: session.state === 'running',
        unseen: (tree.running?.notCounted ?? 0) + (tree.running?.partlyRead ?? 0),
      };
    };
    load().then(
      next => {
        if (current) setState(next);
      },
      (reason: unknown) => {
        // A read made again that fails leaves what is on screen; only a first read that fails says so.
        if (current)
          setState(shown =>
            shown.status === 'ready' || shown.status === 'not-counted'
              ? shown
              : { status: 'error', error: analyticsErrorMessage(reason) },
          );
      },
    );
    return () => {
      current = false;
    };
  }, [client, connection, daemonId, requestAnalytics, requestFleet, round, sessionId]);

  const linkSession = state.status === 'ready' ? state.cost.session : { id: sessionId, tree: null };
  const link = daemonInsightsQueryPath(daemonId, sessionAnalyticsLinkQuery(linkSession));

  return (
    <section aria-label="Session cost" className="grid min-w-0 gap-md" data-session-cost={state.status}>
      <div className="justify-self-end">
        <DataViewSwitch />
      </div>
      <div aria-live="polite" aria-busy={state.status === 'loading'} className="grid min-w-0 gap-md">
        {state.status === 'loading' && <Loading kind="panel" label="Reading this session's cost…" />}
        {state.status === 'error' && (
          <p role="alert" className="m-0 text-meta text-err">
            Cost could not load: {state.error} Nothing was assumed to be zero.
          </p>
        )}
        {state.status === 'not-counted' && (
          <>
            <p className="m-0 text-cell text-muted" data-not-counted={state.ferret}>
              {state.ferret === 'running'
                ? 'This ferret is still running. Its cost comes here when it ends. Time counts live.'
                : state.ferret === 'ended'
                  ? 'Not counted yet. It comes with the next read.'
                  : 'Not counted yet. Whether this ferret is still running could not be read.'}
            </p>
            {state.ferret === 'running' && timePlaced && (
              <button
                type="button"
                onClick={() => openTime({ daemon: daemonId, ferret: sessionId })}
                className="inline-flex min-h-[44px] items-center gap-xs justify-self-start text-meta text-accent hover:underline"
                data-open-time=""
              >
                See its Time
                <ChevronRight size={14} aria-hidden="true" />
              </button>
            )}
          </>
        )}
        {state.status === 'ready' && <SessionCostFigures cost={state.cost} live={state.live} unseen={state.unseen} />}
      </div>
      <RouteLink
        to={link}
        {...(router ? { onNavigate: router.navigate } : {})}
        className="inline-flex min-h-[44px] items-center gap-xs justify-self-start text-meta text-accent hover:underline"
        data-open-analytics=""
      >
        Open in Insights
        <ChevronRight size={14} aria-hidden="true" />
      </RouteLink>
    </section>
  );
}

function CostFigure({
  label,
  value,
  note,
  unpriced,
}: {
  readonly label: string;
  readonly value: string;
  readonly note: string;
  readonly unpriced: number;
}) {
  return (
    <div className="grid min-w-0 content-start gap-xs bg-surface px-sm py-sm" data-cost-figure={label}>
      <span className="text-meta text-muted">{label}</span>
      <span className="flex flex-wrap items-center gap-xs">
        <span className="mono text-title font-semibold tabular-nums text-fg">{value}</span>
        <UnpricedChip count={unpriced} />
      </span>
      <span className="text-2xs text-muted">{note}</span>
    </div>
  );
}

function SessionCostFigures({
  cost,
  live,
  unseen,
}: {
  readonly cost: SessionCost;
  readonly live: boolean;
  readonly unseen: number;
}) {
  const cool = useDataView() === 'cool';
  const own = cost.session.equivalentApiCostUsdMicros;
  // A running ferret's figures are "so far"; a total over its tree is a FLOOR ("at least") when a child has no price or is not
  // counted yet. Unknown is never shown as 0.
  const atLeast = live && (cost.unpriced > 0 || unseen > 0);
  const so = live ? ' so far' : '';
  const facts = [
    ...(cost.session.contextEndPercent === null ? [] : [`Context at ${Math.round(cost.session.contextEndPercent)}%`]),
    ...(cost.session.turns === null ? [] : [`${cost.session.turns} turns`]),
    ...(cost.cacheReadPercent === null ? [] : [`cache reads ${Math.round(cost.cacheReadPercent)}%`]),
  ];
  return (
    <>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-panel border border-border bg-border">
        <CostFigure
          label={`This session${so}`}
          value={own === null ? (live ? 'Not known yet' : 'Unpriced') : formatUsd(own)}
          note={
            cost.session.tokens === null ? 'Tokens not counted' : `${formatTokens(cost.session.tokens)} tokens${so}`
          }
          unpriced={0}
        />
        <CostFigure
          label={`With children${so}`}
          value={`${atLeast ? 'At least ' : ''}${formatUsd(cost.withChildrenMicros)}`}
          note={`${cost.children}${cost.childrenPartial ? '+' : ''} child${cost.children === 1 ? '' : 'ren'}${
            unseen > 0 ? `, ${unseen} running not counted yet` : ''
          }`}
          unpriced={cost.unpriced}
        />
      </div>
      {cool ? (
        <>
          <CostDonut
            childrenPartial={cost.childrenPartial}
            label="Equivalent cost by model"
            shares={cost.models}
            unpriced={cost.unpriced}
          />
          <TokensDonut
            parts={[
              { key: 'input', label: 'Input', value: cost.session.inputTokens },
              { key: 'output', label: 'Output', value: cost.session.outputTokens },
              { key: 'cacheRead', label: 'Cache read', value: cost.session.cachedInputTokens },
              { key: 'cacheWrite', label: 'Cache write', value: cost.session.cacheWriteInputTokens },
            ]}
          />
        </>
      ) : (
        <CostSplit label="Equivalent cost by model" shares={cost.models} unpriced={cost.unpriced} />
      )}
      {live && (
        <p className="m-0 text-meta text-muted" data-live-note="">
          This ferret is still running, so these figures grow. They update by themselves.
        </p>
      )}
      {facts.length > 0 && <p className="m-0 text-meta text-muted">{facts.join(' · ')}</p>}
      <p className="m-0 text-2xs text-muted">
        Equivalent API cost: what these tokens cost at API rates, never billed spend.
      </p>
    </>
  );
}

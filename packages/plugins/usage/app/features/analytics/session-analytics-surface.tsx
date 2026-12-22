/** The side pane's answer to "what has this session cost so far?": this session, this session with its children, the split by model. */
import { useOptionalRouter, useRead } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';
import { ChevronRight } from 'lucide-react';
import { useMemo } from 'react';
import type { AnalyticsRawSession, AnalyticsResponse } from '../../../contract/index.ts';
import {
  type DaemonConnection,
  type DaemonSessionScope,
  daemonInsightsQueryPath,
  type UsageClient,
} from '../../shell.ts';
import { fetchAnalytics, fetchSessionAnalytics } from './analytics-api.ts';
import { CostSplit, UnpricedChip } from './analytics-cost-rows.tsx';
import type { AnalyticsRequest } from './analytics-custom-query.tsx';
import { formatTokens, formatUsd } from './analytics-overview.ts';
import { analyticsErrorMessage } from './analytics-response-view.tsx';
import { analyticsIdQuery } from './session-analytics-query.ts';
import { type SessionCost, sessionCost, sessionTreeMatcher } from './session-cost.ts';

/** Injectable request seam for the session-scoped read. */
export type SessionAnalyticsRequest = (
  daemon: DaemonConnection,
  scope: DaemonSessionScope,
  query?: string,
) => Promise<AnalyticsResponse>;

/** The query "Open in Insights" carries: cost by model across this session's whole tree. */
export const sessionAnalyticsLinkQuery = (session: Pick<AnalyticsRawSession, 'id' | 'tree'>): string =>
  `sum by (model) ${sessionTreeMatcher(session)}`;

export interface SessionAnalyticsSurfaceProps {
  readonly connection: DaemonConnection;
  /** This daemon's client; the default reads go through it. */
  readonly client: UsageClient;
  readonly scope: DaemonSessionScope;
  readonly requestAnalytics?: SessionAnalyticsRequest;
  /** The fleet read used for the session's tree. */
  readonly requestFleetAnalytics?: AnalyticsRequest;
}

const rawRows = (response: AnalyticsResponse): readonly AnalyticsRawSession[] =>
  response.kind === 'raw' ? response.results : [];

/** The scrolling content only; the side pane owns the titlebar and close chrome. */
export function SessionAnalyticsSurface({
  connection,
  client,
  scope,
  requestAnalytics: injected,
  requestFleetAnalytics: injectedFleet,
}: SessionAnalyticsSurfaceProps) {
  const router = useOptionalRouter();
  const requestAnalytics = useMemo<SessionAnalyticsRequest>(
    () => injected ?? ((daemon, target, query) => fetchSessionAnalytics(daemon, client, target, query)),
    [client, injected],
  );
  const requestFleet = useMemo<AnalyticsRequest>(
    () => injectedFleet ?? ((_daemon, query) => fetchAnalytics(client, query)),
    [client, injectedFleet],
  );
  const { daemonId, sessionId } = scope;
  // The daemon enforces the session id on the first read, so nothing here can widen into a fleet query; `null` is "not indexed yet".
  const read = useRead(async (): Promise<SessionCost | null> => {
    const own = await requestAnalytics(connection, { daemonId, sessionId }, analyticsIdQuery(sessionId));
    const session = rawRows(own).find(row => row.id === sessionId);
    if (session === undefined) return null;
    const tree = await requestFleet(connection, sessionTreeMatcher(session));
    return sessionCost(session, rawRows(tree), tree.kind === 'raw' && tree.truncated);
  }, [connection, daemonId, requestAnalytics, requestFleet, sessionId]);
  const cost = read.value;
  const status =
    read.error !== undefined ? 'error' : cost === undefined ? 'loading' : cost === null ? 'not-counted' : 'ready';
  const link = daemonInsightsQueryPath(
    daemonId,
    sessionAnalyticsLinkQuery(cost?.session ?? { id: sessionId, tree: null }),
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-panel pb-4 pt-3 scroll-thin">
      <section aria-label="Session cost" className="grid min-w-0 gap-md" data-session-cost={status}>
        <div aria-live="polite" aria-busy={status === 'loading'} className="grid min-w-0 gap-md">
          {status === 'loading' && (
            <p role="status" className="m-0 py-3 text-cell text-muted">
              Reading this session's cost…
            </p>
          )}
          {status === 'error' && (
            <p role="alert" className="m-0 text-meta text-err">
              Cost could not load: {analyticsErrorMessage(read.error)} Nothing was assumed to be zero.
            </p>
          )}
          {status === 'not-counted' && (
            <p className="m-0 text-cell text-muted">
              Not counted yet. A session's cost is recorded once it finishes, and this one has not been indexed.
            </p>
          )}
          {status === 'ready' && cost && <Figures cost={cost} />}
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
    </div>
  );
}

function Figure({ label, value, note, unpriced }: { label: string; value: string; note: string; unpriced: number }) {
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

function Figures({ cost }: { readonly cost: SessionCost }) {
  const { session } = cost;
  const own = session.equivalentApiCostUsdMicros;
  const facts = [
    ...(session.contextEndPercent === null ? [] : [`Context at ${Math.round(session.contextEndPercent)}%`]),
    ...(session.turns === null ? [] : [`${session.turns} turns`]),
    ...(cost.cacheReadPercent === null ? [] : [`cache reads ${Math.round(cost.cacheReadPercent)}%`]),
  ];
  return (
    <>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-panel border border-border bg-border">
        <Figure
          label="This session"
          value={own === null ? 'Unpriced' : formatUsd(own)}
          note={session.tokens === null ? 'Tokens not counted' : `${formatTokens(session.tokens)} tokens`}
          unpriced={0}
        />
        <Figure
          label="With children"
          value={formatUsd(cost.withChildrenMicros)}
          note={`${cost.children}${cost.childrenPartial ? '+' : ''} child${cost.children === 1 ? '' : 'ren'}`}
          unpriced={cost.unpriced}
        />
      </div>
      <CostSplit label="Equivalent cost by model" shares={cost.models} unpriced={cost.unpriced} />
      {facts.length > 0 && <p className="m-0 text-meta text-muted">{facts.join(' · ')}</p>}
      <p className="m-0 text-2xs text-muted">
        Equivalent API cost: what these tokens cost at API rates, never billed spend.
      </p>
    </>
  );
}

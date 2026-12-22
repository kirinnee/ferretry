/**
 * Insights: the Overview of a period and the Query screen under one tab, each at its own address. A `?q=` link to the
 * Overview address is a query link and is REPLACED by the Query address, so Back does not bounce through the Overview.
 * The body is keyed by the machine set, so a late answer from the previous set cannot reach the screen.
 */
import { type ComponentType, useEffect, useMemo, useState } from 'react';

import { useInsightsTimeZone } from '../../lib/insights-time-zone.ts';
import {
  browserClock,
  type DaemonConnection,
  daemonInsightsPath,
  daemonInsightsQueryPath,
  type InsightsView,
  THIS_MACHINE_NAME,
  type UsageClient,
} from '../../shell.ts';
import { INSIGHTS_COLUMN_CLASS } from '../../shell/insights-frame.tsx';
import { Segmented } from '../../shell/segmented.tsx';
import { fetchAnalytics } from './analytics-api.ts';
import type { AnalyticsRequest } from './analytics-custom-query.tsx';
import { type AnalyticsMachine, askEveryMachine } from './analytics-fanout.ts';
import { AnalyticsOverviewPage } from './analytics-overview-page.tsx';
import { AnalyticsQueryPage, type AnalyticsQueryPageProps } from './analytics-query-page.tsx';
import { InsightsTimeZonePicker } from './insights-time-zone-picker.tsx';

/** The `?q=` a link brought. */
export const analyticsLinkQuery = (search: string): string | null => new URLSearchParams(search).get('q');

/** Puts a query into the address without a new history entry. */
const replaceAddress = (to: string): void => globalThis.history.replaceState(globalThis.history.state, '', to);

const VIEWS = [
  { id: 'overview', label: 'Overview' },
  { id: 'query', label: 'Query' },
] as const;

export interface GlobalAnalyticsPageProps {
  readonly connection: DaemonConnection;
  /** This daemon's client; the default reads go through it. */
  readonly client: UsageClient;
  /** Every machine to read, this one included; defaults to this machine alone. */
  readonly machines?: readonly AnalyticsMachine[];
  readonly view?: InsightsView;
  readonly onNavigate: (to: string) => void;
  /** Hears the Query page's canonical query after each run; defaults to mirroring it into `?q=`. */
  readonly onQueryChange?: (query: string) => void;
  /** Injectable for deterministic render and screenshot harnesses. */
  readonly requestAnalytics?: AnalyticsRequest;
  /** The clock the window ends on. */
  readonly now?: () => Date;
  /** A query handed in by a link; defaults to this page's own `?q=`. */
  readonly initialQuery?: string | null;
  /** The Query page body; injectable so a test can mount the shell alone. */
  readonly QueryPage?: ComponentType<AnalyticsQueryPageProps>;
}

export function GlobalAnalyticsPage({
  connection,
  client,
  machines: given,
  view = 'overview',
  onNavigate,
  onQueryChange,
  requestAnalytics: injected,
  now,
  initialQuery,
  QueryPage = AnalyticsQueryPage,
}: GlobalAnalyticsPageProps) {
  // The zone days are counted in is the reader's; every request carries it, so the daemon groups on the calendar the page draws.
  const { choice: zoneChoice, zone, setChoice: chooseZone } = useInsightsTimeZone();
  const requestAnalytics = useMemo<AnalyticsRequest>(
    () => injected ?? ((_daemon, query) => fetchAnalytics(client, query, zone)),
    [client, injected, zone],
  );
  const machines = useMemo<readonly AnalyticsMachine[]>(
    () => given ?? [{ connection, name: THIS_MACHINE_NAME }],
    [connection, given],
  );
  // Read once: a run mirrors its own query into the address, and reading it again would run it a second time.
  const [linkQuery] = useState(() =>
    initialQuery === undefined ? analyticsLinkQuery(globalThis.location?.search ?? '') : initialQuery,
  );
  const machineKey = machines.map(machine => machine.connection.daemonId).join('\n');
  // A run keeps who did not answer with its result; value suggestions report nothing, so they never move its banner.
  const requestRun = useMemo(
    () => (query: string | undefined) => askEveryMachine(machines, requestAnalytics, query),
    [machines, requestAnalytics],
  );
  const requestValues = useMemo<AnalyticsRequest>(
    () => async (_connection, query) => (await askEveryMachine(machines, requestAnalytics, query)).response,
    [machines, requestAnalytics],
  );
  const queryLink = view === 'overview' && linkQuery ? linkQuery : null;
  useEffect(() => {
    if (queryLink === null) return;
    replaceAddress(daemonInsightsQueryPath(connection.daemonId, queryLink));
    globalThis.dispatchEvent(new PopStateEvent('popstate'));
  }, [connection.daemonId, queryLink]);
  if (queryLink !== null) return null;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-analytics-view={view}>
      <header
        className={`${INSIGHTS_COLUMN_CLASS} flex shrink-0 flex-wrap items-center justify-between gap-x-md gap-y-sm pt-3 sm:pt-4`}
      >
        <h2 className="m-0 text-title font-semibold leading-tight text-fg">Insights</h2>
        <div className="flex min-w-0 flex-wrap items-center gap-x-md gap-y-sm">
          <InsightsTimeZonePicker choice={zoneChoice} onChoose={chooseZone} />
          <div className="w-48">
            <Segmented<InsightsView>
              label="Insights page"
              name="analytics-view"
              options={VIEWS}
              value={view}
              onChoose={next =>
                onNavigate(
                  next === 'query'
                    ? daemonInsightsQueryPath(connection.daemonId)
                    : daemonInsightsPath(connection.daemonId),
                )
              }
            />
          </div>
        </div>
      </header>
      {view === 'overview' ? (
        <main
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain scroll-thin"
          aria-label="Global insights"
          data-daemon={connection.daemonId}
        >
          <div className={`${INSIGHTS_COLUMN_CLASS} grid min-w-0 grid-cols-[minmax(0,1fr)] pb-8 pt-3`}>
            <AnalyticsOverviewPage
              key={machineKey}
              machines={machines}
              requestAnalytics={requestAnalytics}
              now={now ?? browserClock.now}
              timeZone={zone}
            />
          </div>
        </main>
      ) : (
        <QueryPage
          key={machineKey}
          connection={connection}
          client={client}
          connections={machines.map(machine => machine.connection)}
          requestAnalytics={requestValues}
          requestRun={requestRun}
          timeZone={zone}
          {...(now === undefined ? {} : { now })}
          onQueryChange={
            onQueryChange ?? (query => replaceAddress(daemonInsightsQueryPath(connection.daemonId, query)))
          }
          initialQuery={linkQuery}
        />
      )}
    </div>
  );
}

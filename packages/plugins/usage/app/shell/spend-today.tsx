/** `daemon.status:spend-today`: what today's ferrets on this machine cost. Unknown is a dash, never "$0". */
import { useOptionalRouter, useRead } from '@ferretry/app';
import { RouteLink } from '@ferretry/app/ui';
import { readAnalyticsWindow, utcDay } from '../features/analytics/analytics-overview.ts';
import { fetchAnalytics } from '../features/analytics/analytics-api.ts';
import {
  browserClock,
  daemonInsightsPath,
  THIS_MACHINE_NAME,
  type UsageClient,
  useDaemonConnection,
} from '../shell.ts';

/** A true zero is "$0", a hundred or more is whole dollars. */
export const spendDollars = (usd: number): string =>
  usd === 0 ? '$0' : `$${usd >= 100 ? Math.round(usd) : usd.toFixed(2)}`;

const REFRESH_MS = 5 * 60 * 1000;

/**
 * Dollars of today's priced sessions: none today is a true zero, only unpriced ones is unknown (`null`). A failed read
 * keeps this machine's last good figure; another machine starts from the dash, never from this one's figure.
 */
function useSpendToday(client: UsageClient, now: () => Date): number | null {
  const read = useRead(
    async (): Promise<number | null> => {
      const { rows } = await readAnalyticsWindow(query => fetchAnalytics(client, query), [utcDay(now())]);
      const priced = rows.flatMap(row => row.equivalentApiCostUsdMicros ?? []);
      if (rows.length > 0 && priced.length === 0) return null;
      return priced.reduce((sum, micros) => sum + micros, 0) / 1_000_000;
    },
    [client, now],
    { every: REFRESH_MS },
  );
  return read.value ?? null;
}

export function SpendTodayPanel({
  client,
  now = browserClock.now,
}: {
  readonly client: UsageClient;
  readonly now?: () => Date;
}) {
  const connection = useDaemonConnection();
  const router = useOptionalRouter();
  const usd = useSpendToday(client, now);
  return (
    <RouteLink
      className="flex min-h-[88px] min-w-0 flex-col justify-between rounded-panel border border-border bg-surface px-panel py-2.5 text-fg no-underline transition-colors hover:bg-surface-2"
      data-home-tile="Spend today"
      to={daemonInsightsPath(connection.daemonId)}
      {...(router ? { onNavigate: router.navigate } : {})}
    >
      <span className="text-meta text-muted">Spend today</span>
      <span className="font-display text-display font-bold leading-none tracking-display">
        {usd === null ? '—' : spendDollars(usd)}
      </span>
      <span className="line-clamp-2 text-meta text-faint">{usd === null ? 'not available' : THIS_MACHINE_NAME}</span>
    </RouteLink>
  );
}

/** Daemon-bound transport for the Insights pages: the daemon's client is an explicit input to every request. */
import { normalizeAnalyticsResponse, type AnalyticsResponse } from '../../../contract/index.ts';
import { usageRoutes } from '../../api.ts';
import type { DaemonConnection, DaemonSessionScope, UsageClient } from '../../shell.ts';

const insights = async (client: UsageClient, query: Record<string, string>): Promise<AnalyticsResponse> =>
  normalizeAnalyticsResponse(await usageRoutes(client).insights({ query }));

const trimmed = (query?: string): Record<string, string> => (query?.trim() ? { q: query.trim() } : {});

/** One insights query from the daemon the client belongs to; `timeZone` is the zone whose calendar counts `day` and `week` (UTC without). */
export const fetchAnalytics = (client: UsageClient, query?: string, timeZone?: string): Promise<AnalyticsResponse> =>
  insights(client, { ...trimmed(query), ...(timeZone ? { tz: timeZone } : {}) });

/** One ferret's insights; the scope travels apart from the editable query text so the daemon enforces it. */
export const fetchSessionAnalytics = (
  daemon: DaemonConnection,
  client: UsageClient,
  scope: DaemonSessionScope,
  query?: string,
): Promise<AnalyticsResponse> => {
  if (daemon.daemonId !== scope.daemonId)
    return Promise.reject(new Error('insights scope must belong to the requested daemon'));
  return insights(client, { ...trimmed(query), session: scope.sessionId });
};

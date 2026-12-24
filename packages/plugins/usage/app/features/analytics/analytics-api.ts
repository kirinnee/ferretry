/**
 * Daemon-bound transport for the Insights pages.
 *
 * Insights data is never read from the page origin or a module singleton: the daemon's client is an
 * explicit input to every request (`GET /v1/usage/insights`).
 */
import { type AnalyticsResponse, AnalyticsResponseSchema } from '../../../contract/index.ts';
import { normalizeAnalyticsResponse } from '../../../contract/analytics-token-schema.ts';
import type { DaemonConnection, DaemonSessionScope, UsageClient } from '../../shell.ts';
import type { AnalyticsAsk } from './analytics-custom-query.tsx';

const INSIGHTS_ROUTE = 'GET /v1/usage/insights';

const assertScopeDaemon = (daemon: DaemonConnection, scope: DaemonSessionScope): void => {
  if (daemon.daemonId !== scope.daemonId) throw new Error('insights scope must belong to the requested daemon');
};

const insightsRead = async (
  client: UsageClient,
  query: Record<string, string>,
  quiet: boolean,
): Promise<AnalyticsResponse> =>
  normalizeAnalyticsResponse(
    AnalyticsResponseSchema.parse(await client.call(INSIGHTS_ROUTE, { query, ...(quiet ? { quiet: true } : {}) })),
  );

/**
 * Reads one insights query from the daemon the client belongs to.
 *
 * `quiet` (the default): a read the page makes on its own (the overview, on its rhythm) never raises a passkey prompt, which waits for
 * something the person does. A person's own Run of a query passes `false`.
 *
 * `timeZone` is the IANA zone whose calendar the daemon counts `day` and `week` in; without it the answer
 * is UTC's. `ask.running` adds `running=true`: the ferrets running now come as rows too, and the answer says how many it could count.
 */
export const fetchAnalytics = async (
  client: UsageClient,
  query?: string,
  timeZone?: string,
  ask?: AnalyticsAsk,
  quiet = true,
): Promise<AnalyticsResponse> => {
  const search: Record<string, string> = {};
  if (query?.trim()) search.q = query.trim();
  if (timeZone) search.tz = timeZone;
  if (ask?.running === true) search.running = 'true';
  return await insightsRead(client, search, quiet);
};

/**
 * Reads one ferret's insights from the daemon the client belongs to.
 *
 * Scope travels separately from editable query text so the daemon enforces it.
 * The response echoes the canonical scoped query, which the surface writes back
 * into its input after a request.
 */
export const fetchSessionAnalytics = async (
  daemon: DaemonConnection,
  client: UsageClient,
  scope: DaemonSessionScope,
  query?: string,
  ask?: { readonly running?: boolean },
): Promise<AnalyticsResponse> => {
  assertScopeDaemon(daemon, scope);
  const search: Record<string, string> = {};
  if (query?.trim()) search.q = query.trim();
  search.session = scope.sessionId;
  if (ask?.running === true) search.running = 'true';
  return await insightsRead(client, search, true);
};

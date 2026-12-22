import { ApiError, type ApiRequest, type ApiResponse, jsonResponse, queryValues } from '@ferretry/kernel/contract';
import { AnalyticsQueryError, type CommandInsights } from '../../contract/index.ts';
import { commandInsightsOf, type CommandCostStore } from '../lib/analytics/command-costs.ts';
import type { AnalyticsIndexRead } from '../lib/analytics/ingestion.ts';
import { startedWithin, wholeDaysWindow } from '../lib/analytics/results.ts';
import { timeZoneOf, type InsightsLineage } from './insights.ts';

/** Days one answer may span, both ends counted. */
export const COMMAND_INSIGHTS_MAX_DAYS = 366;
const DAY_MS = 86_400_000;
const PARAMETERS = ['from', 'to', 'tz'] as const;

/** What the route needs: the SAME index read the overview takes, and the stored command answers. */
export interface CommandInsightsSubsystem {
  index(): AnalyticsIndexRead;
  readonly commands: Pick<CommandCostStore, 'commandCosts'>;
  /** The version of the counting rules the stored answers must have been made under. */
  readonly rulesVersion: number;
}

/** One required date parameter, given once. */
function dateOf(request: ApiRequest, name: 'from' | 'to'): string {
  const values = queryValues(request, name);
  if (values.length !== 1)
    throw new ApiError(400, `commands insights needs ${name} once, as a day like 2026-10-01`, 'invalid_query');
  return values[0] as string;
}

/**
 * `GET /v1/usage/insights/commands?from=YYYY-MM-DD&to=YYYY-MM-DD&tz=<IANA zone>`: what each kind of command cost over the ended
 * sessions that STARTED on those days.
 *
 * WHICH SESSIONS, AND WHAT A DAY IS, ARE THE OVERVIEW'S: the rows of the same index read, in the window the overview's range
 * `[from..to]` reads on that zone's clock (`wholeDaysWindow`, `startedWithin`). A ferret caller reads its own lineage only,
 * exactly as `GET /v1/usage/insights` narrows it: the sessions it may not read are not in the figure and not in the counts.
 */
export function commandInsightsAnswer(
  subsystem: CommandInsightsSubsystem,
  request: ApiRequest,
  lineage?: InsightsLineage,
): ApiResponse {
  for (const [name] of request.query)
    if (!PARAMETERS.some(known => known === name))
      throw new ApiError(400, `unknown commands insights parameter ${name}`, 'unknown_parameter');
  const from = dateOf(request, 'from');
  const to = dateOf(request, 'to');
  const timeZone = timeZoneOf(request);
  let window: { from: number; to: number };
  try {
    window = wholeDaysWindow(from, to, timeZone);
  } catch (error) {
    if (error instanceof AnalyticsQueryError) throw new ApiError(400, error.message, 'invalid_query');
    throw error;
  }
  // Counted in whole calendar days of the text, not of the zone: a 23- or 25-hour day is still one day.
  const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
  if (days > COMMAND_INSIGHTS_MAX_DAYS)
    throw new ApiError(
      400,
      `commands insights covers at most ${String(COMMAND_INSIGHTS_MAX_DAYS)} days, not ${String(days)}`,
      'invalid_query',
    );
  const sessions = subsystem
    .index()
    .rows.filter(row => startedWithin(row, window) && (lineage === undefined || lineage.mayRead(row.id)))
    .map(row => row.id);
  const answer: CommandInsights = commandInsightsOf({ from, to }, sessions, subsystem.commands, subsystem.rulesVersion);
  return jsonResponse(answer);
}

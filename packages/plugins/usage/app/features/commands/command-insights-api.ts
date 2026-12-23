import { type CommandInsights, CommandInsightsSchema } from '../../../contract/index.ts';
import type { UsageClient } from '../../shell.ts';

/**
 * One read of `GET /v1/usage/insights/commands` for the days `from`..`to` (YYYY-MM-DD) in the zone `timeZone`: the calendar
 * Insights counts a `day` in. The answer is parsed against the contract, so another shape is an error the page can say.
 */
export const fetchCommandInsights = async (
  client: UsageClient,
  period: { readonly from: string; readonly to: string; readonly timeZone: string },
  signal?: AbortSignal,
): Promise<CommandInsights> =>
  CommandInsightsSchema.parse(
    await client.call('GET /v1/usage/insights/commands', {
      query: { from: period.from, to: period.to, tz: period.timeZone },
      // Read on the page's own rhythm: a passkey prompt waits for something the person does.
      quiet: true,
      ...(signal === undefined ? {} : { signal }),
    }),
  );

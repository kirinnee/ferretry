import { type LiveCost, LiveCostSchema } from '../../../contract/index.ts';
import type { UsageClient } from '../../shell.ts';

/**
 * Reads what the ferrets of this machine cost so far (`GET /v1/usage/cost`, no `under`). The page reads it on its own and an unlock
 * prompt waits for something the person does, so it is `quiet`.
 */
export const fetchRunningCost = async (client: UsageClient, signal?: AbortSignal): Promise<LiveCost> =>
  LiveCostSchema.parse(
    await client.call('GET /v1/usage/cost', { query: {}, quiet: true, ...(signal === undefined ? {} : { signal }) }),
  );

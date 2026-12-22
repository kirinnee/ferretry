import { type SystemView, SystemViewSchema } from '../../../contract/index.ts';
import type { UsageClient } from '../../shell.ts';

/** One read of `GET /v1/usage/system`, parsed against the contract: a daemon that sends another shape is an error the page can say. */
export const fetchSystem = async (client: UsageClient, signal?: AbortSignal): Promise<SystemView> =>
  SystemViewSchema.parse(
    await client.call('GET /v1/usage/system', {
      // The page reads on its own while it is open: an unlock prompt waits for something the person does.
      quiet: true,
      ...(signal === undefined ? {} : { signal }),
    }),
  );

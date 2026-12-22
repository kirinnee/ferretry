/** Every Usage route this half calls, once: the contract's rows as functions over this daemon's client. */
import { endpointsClient } from '@ferretry/kernel/manifest';
import { usageApi } from '../contract/index.ts';
import type { UsageClient } from './shell.ts';

export { usageApi };
export const usageRoutes = (client: UsageClient) => endpointsClient(usageApi, client);

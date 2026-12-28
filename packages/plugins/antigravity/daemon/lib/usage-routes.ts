/**
 * What is left on the machine's Antigravity sign-in: `GET /v1/antigravity/usage` (the contract is `contract/usage.ts`).
 *
 * A read of agy's own `usage` command, which spends nothing; `noStore`, because it is the answer of this minute. It names no account.
 */
import { jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { AntigravityUsageSchema } from '../../contract/index.ts';
import type { AntigravityUsageReader } from './usage.ts';

export function antigravityUsageRoutes(reader: Pick<AntigravityUsageReader, 'read'>) {
  return {
    'GET /v1/antigravity/usage': (async () =>
      jsonResponse(AntigravityUsageSchema.parse(await reader.read()))) satisfies RouteHandler,
  };
}

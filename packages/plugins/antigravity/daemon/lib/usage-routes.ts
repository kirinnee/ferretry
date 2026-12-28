/**
 * What is left on the machine's Antigravity sign-in: `GET /v1/antigravity/usage` (the contract is `contract/usage.ts`).
 *
 * A read of agy's own `usage` command, which spends nothing; `noStore`, because it is the answer of this minute. It names no account.
 * Without `look` it answers the sign-in panel; with it, the lists.
 */
import { type ApiRequest, jsonResponse, parseQuery, type RouteHandler } from '@ferretry/kernel/contract';
import { AntigravityLeftSchema, AntigravityLookSchema, AntigravityUsageSchema } from '../../contract/index.ts';
import type { AntigravityUsageReader } from './usage.ts';

export function antigravityUsageRoutes(reader: Pick<AntigravityUsageReader, 'read' | 'held' | 'left'>) {
  return {
    'GET /v1/antigravity/usage': (async (request: ApiRequest) => {
      const { look } = parseQuery(request, AntigravityLookSchema);
      if (look === undefined) return jsonResponse(AntigravityUsageSchema.parse(await reader.read()));
      return jsonResponse(AntigravityLeftSchema.parse(look === 'held' ? reader.held() : await reader.left()));
    }) satisfies RouteHandler,
  };
}

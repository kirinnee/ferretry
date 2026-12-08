import type { LoginsDaemonContext } from '../health/index.ts';

/**
 * The routes of the Claude 1-year token login (P2 fills this file; `daemon/index.ts` spreads its answer into the
 * routes). Today it serves none: `POST /v1/logins/:loginId/token/start` and `.../token/code` are not declared yet.
 */
export function tokenLoginRoutes(_context: LoginsDaemonContext): Readonly<Record<never, never>> {
  return {};
}

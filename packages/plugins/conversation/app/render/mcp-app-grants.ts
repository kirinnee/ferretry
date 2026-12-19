/**
 * The grants a chat lends its rows (`McpAppGrants`), apart from the bridge so the chat page can own them without carrying the
 * bridge's state machine: the bridge loads with the first app that mounts (`mcp-app-mount.tsx`), the grants load with the page.
 */

/** Who a remembered answer belongs to: ONE run of ONE ferret, and ONE server identity. */
export interface McpAppGrantScope {
  readonly ferretId: string;
  /** The ferret's RUN: an id that changes on every start or resume (the ACP session id / launch stamp). */
  readonly runId: string;
  /** The server's identity digest (its config), so a re-pointed server NAME is a different server. */
  readonly serverDigest: string;
}

/**
 * Remembered "Allow this tool" answers, keyed by (ferret, RUN, server digest, tool) — never a ferret id or a server
 * name alone, so a restarted ferret or a re-pointed server starts with nothing granted. Lives in the parent.
 *
 * "UNTIL THE FERRET STOPS" is the owner of this object's job: whoever mounts the hosts (J2) calls `clearRun(runId)`
 * when the ferret's stopped event arrives — not when a row happens to notice. `clearFerret(ferretId)` ends every run
 * of that ferret. A key that names a new run can never match an old grant, so a missed clear still fails safe.
 */
export class McpAppGrants {
  private readonly allowed = new Set<string>();

  private static key(scope: McpAppGrantScope, tool: string): string {
    return JSON.stringify([scope.ferretId, scope.runId, scope.serverDigest, tool]);
  }

  has(scope: McpAppGrantScope, tool: string): boolean {
    return this.allowed.has(McpAppGrants.key(scope, tool));
  }

  allow(scope: McpAppGrantScope, tool: string): void {
    this.allowed.add(McpAppGrants.key(scope, tool));
  }

  /** Ends every grant of one run (the ferret stopped). */
  clearRun(runId: string): void {
    this.clearWhere(entry => entry[1] === runId);
  }

  /** Ends every grant of every run of one ferret. */
  clearFerret(ferretId: string): void {
    this.clearWhere(entry => entry[0] === ferretId);
  }

  private clearWhere(match: (entry: readonly string[]) => boolean): void {
    for (const entry of [...this.allowed]) if (match(JSON.parse(entry) as string[])) this.allowed.delete(entry);
  }
}

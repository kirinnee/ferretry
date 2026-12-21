/**
 * What the chat page lends its rows so an MCP App can mount under a tool (`render/mcp-app-mount.tsx`): the run the ferret is
 * in, the grants of that run, the daemon ports and the Settings › MCP switch. It is built ONCE per page from the ferret's own
 * status, so the end of a run clears its grants whether or not any row with an app is on screen.
 */
import { documentMode } from '../render/fy-render-theme.ts';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { McpScreensChanged, McpScreensStatusSchema } from '@ferretry/plugin-mcp/contract';
import { APP_CALL_ROUTE, APP_GET_ROUTE } from '@ferretry/plugin-ferretry-harness/contract';
import { useEffect, useMemo, useRef, useState } from 'react';
import { appDraftToComposer } from '../composer/mcp-app-draft.ts';
import { McpAppGrants } from '../render/mcp-app-grants.ts';
import type { McpAppMountContext } from '../render/mcp-app-mount.tsx';
import { daemonMcpAppPorts, openInNewTab } from '../render/mcp-app-ports.ts';
import { McpAppRuns } from '../render/mcp-app-runs.ts';

/** Ferret states in which its run is over; the host also ends a run's grants on them (a second, best-effort clear). */
const ENDED = new Set(['stopped', 'completed', 'failed']);
const emptyScreenServers = () => ({
  on: new Set<string>(),
  unreviewed: new Set<string>(),
  revisions: new Map<string, string>(),
});

/** The daemon’s effective per-server switches; the first unreadable answer starts OFF; later read failures keep existing frames. */
function useMcpAppServers(
  client: Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe'>>,
  ferretId: string,
) {
  const [servers, setServers] = useState(emptyScreenServers);
  useEffect(() => {
    let live = true;
    let revision = 0;
    let knownServerIds: ReadonlySet<string> | undefined;
    const read = async () => {
      const at = ++revision;
      try {
        const answer = McpScreensStatusSchema.parse(
          await client.call('GET /v1/mcp/screens/status', { query: { ferretId }, quiet: true }),
        );
        if (live && at === revision) {
          knownServerIds = new Set(answer.servers.map(server => server.serverId));
          setServers({
            revisions: new Map(answer.servers.map(server => [server.server, server.revision])),
            on: new Set(answer.servers.filter(server => server.on && !server.changed).map(server => server.server)),
            unreviewed: new Set(answer.servers.filter(server => !server.approved).map(server => server.server)),
          });
        }
      } catch {
        // Keep an existing frame when this read fails; the daemon still gates every call.
      }
    };
    void read();
    const cancel = client.subscribe?.(McpScreensChanged, change => {
      if ('ferretId' in change && change.ferretId !== ferretId) return;
      if ('serverId' in change && knownServerIds !== undefined && !knownServerIds.has(change.serverId)) return;
      void read();
    });
    return () => {
      live = false;
      cancel?.();
    };
  }, [client, ferretId]);
  return servers;
}

export interface McpAppScopeInput {
  readonly daemonId: string;
  readonly ferretId: string;
  /** The ferret's status as the chat words it (`ChatSession.state.status`). */
  readonly status: string;
  readonly client: Pick<PluginClient, 'call'> & Partial<Pick<PluginClient, 'subscribe'>>;
}

/** The scope of one chat page, or `undefined` never — a page always has one; rows decide whether anything draws. */
export function useMcpAppScope({ daemonId, ferretId, status, client }: McpAppScopeInput): McpAppMountContext {
  const screenServers = useMcpAppServers(client, ferretId);
  const enabledServers = screenServers.on;
  const grants = useRef<McpAppGrants | null>(null);
  grants.current ??= new McpAppGrants();
  const heldGrants = grants.current;
  const runs = useMemo(() => new McpAppRuns(ferretId, heldGrants), [ferretId, heldGrants]);
  const [runId, setRunId] = useState(() => runs.runId);
  // The ferret's own status ends a run — from here, never from a row.
  useEffect(() => {
    if (runs.observe(status)) setRunId(runs.runId);
  }, [runs, status]);
  useEffect(() => {
    setRunId(runs.runId);
    return () => runs.dispose();
  }, [runs]);
  const ports = useMemo(
    () =>
      daemonMcpAppPorts(client, { call: APP_CALL_ROUTE, get: APP_GET_ROUTE }, ferretId, {
        draft: appDraftToComposer(daemonId, ferretId),
        openLink: openInNewTab,
      }),
    [client, daemonId, ferretId],
  );
  return {
    enabled: enabledServers.size > 0,
    enabledServers,
    screenRevisions: screenServers.revisions,
    unreviewedServers: screenServers.unreviewed,
    reviewHref: `/d/${encodeURIComponent(daemonId)}/settings/mcp?ferretId=${encodeURIComponent(ferretId)}`,
    ferretActive: !ENDED.has(status),
    ferretId,
    grants: heldGrants,
    ports,
    runId,
    scheme: documentMode(),
  };
}

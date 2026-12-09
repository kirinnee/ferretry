/**
 * What the chat page lends its rows so an MCP App can mount under a tool (`render/mcp-app-mount.tsx`): the run the ferret is
 * in, the grants of that run, the daemon ports and the Settings › MCP switch. It is built ONCE per page from the ferret's own
 * status, so the end of a run clears its grants whether or not any row with an app is on screen.
 */
import { documentMode } from '../render/fy-render-theme.ts';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { readConfigText } from '@ferretry/std/yaml';
import { APP_CALL_ROUTE, APP_GET_ROUTE } from '@ferretry/plugin-ferretry-harness/contract';
import { useEffect, useMemo, useRef, useState } from 'react';
import { CONVERSATION_CONFIG_FILE, MCP_APPS_KEY } from '../../contract/index.ts';
import { appDraftToComposer } from '../composer/mcp-app-draft.ts';
import { McpAppGrants } from '../render/mcp-app-bridge.ts';
import type { McpAppMountContext } from '../render/mcp-app-mount.tsx';
import { daemonMcpAppPorts, openInNewTab } from '../render/mcp-app-ports.ts';
import { McpAppRuns } from '../render/mcp-app-runs.ts';

/**
 * What `conversation.yaml` SAYS about showing apps: ON only when it says `mcpApps: true` (a missing file or key is OFF). This is
 * the text on disk, which is NOT what is in effect while the kernel holds an edit of it (`useMcpAppsEnabled` asks for that).
 */
export const mcpAppsOn = (text: string): boolean => {
  const read = readConfigText(text);
  if (!read.ok) return false;
  const value = read.read.value;
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)[MCP_APPS_KEY] === true
    : false;
};

/** Ferret states in which its run is over; the host also ends a run's grants on them (a second, best-effort clear). */
const ENDED = new Set(['stopped', 'completed', 'failed']);

/**
 * The switch as this machine has it IN EFFECT; OFF while it cannot be read. The file route answers the text on disk together with
 * its `state`: only `ok` means the text is what is in effect. A held (`pending`) or invalid file keeps its text — a held "turn
 * apps on" edit says `mcpApps: true` and must NOT run third-party code before the owner confirms it — so anything but `ok` is OFF.
 */
function useMcpAppsEnabled(client: Pick<PluginClient, 'call'>): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const file = (await client.call('GET /v1/config/file', { query: { path: CONVERSATION_CONFIG_FILE } })) as {
          readonly text?: unknown;
          readonly state?: unknown;
        };
        if (live) setOn(file.state === 'ok' && typeof file.text === 'string' && mcpAppsOn(file.text));
      } catch {
        if (live) setOn(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [client]);
  return on;
}

export interface McpAppScopeInput {
  readonly daemonId: string;
  readonly ferretId: string;
  /** The ferret's status as the chat words it (`ChatSession.state.status`). */
  readonly status: string;
  readonly client: Pick<PluginClient, 'call'>;
}

/** The scope of one chat page, or `undefined` never — a page always has one; rows decide whether anything draws. */
export function useMcpAppScope({ daemonId, ferretId, status, client }: McpAppScopeInput): McpAppMountContext {
  const enabled = useMcpAppsEnabled(client);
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
    enabled,
    ferretActive: !ENDED.has(status),
    ferretId,
    grants: heldGrants,
    ports,
    runId,
    scheme: documentMode(),
  };
}

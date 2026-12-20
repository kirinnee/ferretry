/** The MCP Registry row's state: read once, read again every few seconds while the first read runs, and set by the person. */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useState } from 'react';
import { McpRegistryStatusSchema, type McpRegistryStatus } from '../../contract/index.ts';

const READING_POLL_MS = 3_000;
const READ_ROUTE = 'GET /v1/registry-mcp';
const SWITCH_ROUTE = 'PUT /v1/registry-mcp/added';

export interface McpRegistryRow {
  /** Absent until the first answer; absent again when the machine cannot be asked. */
  readonly status: McpRegistryStatus | undefined;
  readonly busy: boolean;
  /** The last switch that did not go through. */
  readonly failed: boolean;
  readonly set: (added: boolean) => void;
}

export function useMcpRegistryRow(client: Pick<PluginClient, 'call'>, pollMs = READING_POLL_MS): McpRegistryRow {
  const [status, setStatus] = useState<McpRegistryStatus | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const read = useCallback(async (): Promise<void> => {
    try {
      setStatus(McpRegistryStatusSchema.parse(await client.call(READ_ROUTE)));
    } catch {
      // A read that fails shows what was last known: the row is not a place for a second error.
    }
  }, [client]);

  useEffect(() => {
    void read();
  }, [read]);

  const reading = status?.state === 'reading';
  useEffect(() => {
    if (!reading) return;
    const timer = setInterval(() => void read(), pollMs);
    return () => clearInterval(timer);
  }, [reading, read, pollMs]);

  const set = useCallback(
    (added: boolean): void => {
      setBusy(true);
      setFailed(false);
      client
        .call(SWITCH_ROUTE, { body: { added } })
        .then(answer => setStatus(McpRegistryStatusSchema.parse(answer)))
        .catch(() => setFailed(true))
        .finally(() => setBusy(false));
    },
    [client],
  );

  return { status, busy, failed, set };
}

/**
 * The MCP Registry row's state: read once, read again every few seconds while the first read runs (and slower while the
 * list has failed or cannot be asked, so a later success shows), and set by the person.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import { McpRegistryStatusSchema, type McpRegistryStatus } from '../../contract/index.ts';

const READING_POLL_MS = 3_000;
/** After a failed read the list tries again by itself, and so does the row, more gently. */
const FAILED_POLL_MS = 30_000;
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

export function useMcpRegistryRow(
  client: Pick<PluginClient, 'call'>,
  pollMs = READING_POLL_MS,
  failedPollMs = FAILED_POLL_MS,
): McpRegistryRow {
  const [status, setStatus] = useState<McpRegistryStatus | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  /** The last read could not be made at all (the machine did not answer). */
  const [unreachable, setUnreachable] = useState(false);
  /** One number that moves with every Add and Remove: an answer asked for under an older one is thrown away. */
  const turn = useRef(0);

  const read = useCallback(async (): Promise<void> => {
    const asked = turn.current;
    try {
      const answer = McpRegistryStatusSchema.parse(await client.call(READ_ROUTE));
      if (turn.current !== asked) return;
      setStatus(answer);
      setUnreachable(false);
    } catch {
      // A read that fails shows what was last known: the row is not a place for a second error.
      if (turn.current === asked) setUnreachable(true);
    }
  }, [client]);

  useEffect(() => {
    void read();
  }, [read]);

  // While the first read runs, often; while the list has failed or the machine cannot be asked, gently, so a later
  // success shows without a reload. Once on, and once off, nothing is asked again.
  const every =
    status?.state === 'reading' ? pollMs : status?.state === 'failed' || unreachable ? failedPollMs : undefined;
  useEffect(() => {
    if (every === undefined) return;
    const timer = setInterval(() => void read(), every);
    return () => clearInterval(timer);
  }, [every, read]);

  const set = useCallback(
    (added: boolean): void => {
      turn.current += 1;
      const mine = turn.current;
      setBusy(true);
      setFailed(false);
      client
        .call(SWITCH_ROUTE, { body: { added } })
        .then(answer => {
          const next = McpRegistryStatusSchema.parse(answer);
          // A later Add or Remove has been pressed since: its answer is the one that counts.
          if (turn.current === mine) setStatus(next);
        })
        .catch(() => {
          if (turn.current === mine) setFailed(true);
        })
        .finally(() => {
          if (turn.current === mine) setBusy(false);
        });
    },
    [client],
  );

  return { status, busy, failed, set };
}

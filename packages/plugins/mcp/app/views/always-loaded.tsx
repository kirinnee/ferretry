/**
 * "Always loaded", in an added server's details on Settings › MCP servers: the item's `pinned` key, for the harness this
 * row is of. A harness with no setting for it gets one line naming it, and no switch.
 */
import { harnessName } from '@ferretry/plugin-runtimes/contract';
import { useState } from 'react';
import { type McpInventoryServer, MCP_PIN_SETTING } from '../../contract/index.ts';
import type { McpStoredUsed } from '../../contract/stored.ts';

export function McpAlwaysLoaded({
  name,
  harness,
  pinned,
  canChange,
  onSet,
}: {
  readonly name: string;
  readonly harness: McpInventoryServer['harness'];
  readonly pinned: boolean;
  readonly canChange: boolean;
  readonly onSet: (pinned: boolean) => Promise<McpStoredUsed>;
}) {
  // What was just asked for, shown at once; dropped when the machine says no.
  const [asked, setAsked] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  if (MCP_PIN_SETTING[harness] === undefined)
    return (
      <p className="m-0 px-xs pb-sm text-meta text-muted" data-mcp-pin-unsupported={name}>
        {harnessName(harness)} cannot always load a server’s tools.
      </p>
    );
  const change = async (next: boolean): Promise<void> => {
    setAsked(next);
    setBusy(true);
    setProblem('');
    try {
      const used = await onSet(next);
      if (used.held.length > 0) {
        setAsked(null);
        setProblem(used.held.join(' '));
      }
    } catch (cause) {
      setAsked(null);
      setProblem(cause instanceof Error ? cause.message : 'This machine did not answer.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-col px-xs pb-sm" data-mcp-pin={name}>
      <label className="inline-flex min-h-[44px] items-center gap-2 text-cell">
        <input
          checked={asked ?? pinned}
          disabled={busy || !canChange}
          onChange={event => void change(event.currentTarget.checked)}
          type="checkbox"
        />
        Always loaded
      </label>
      <p className="m-0 text-meta text-muted">
        Its tools are always in the ferret’s first message. Uses more of its memory. Applies to every ferret that has
        this server.
      </p>
      {problem === '' ? null : (
        <p className="fy-mcp-stored-problem m-0" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

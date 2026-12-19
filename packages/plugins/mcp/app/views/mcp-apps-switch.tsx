/**
 * Settings › MCP › "Show MCP apps in chat": a switch for this machine. An MCP server can ship a small interactive page with a
 * tool's result; the chat runs it only when this is on. OFF by default — it is a third party's page, and it can ask the ferret's
 * server for tool calls (each one asks the person first).
 */
import { useCallback, useEffect, useState } from 'react';
import type { McpClient } from '../lib/client.ts';
import { type McpAppsSave, readMcpAppsSwitch, saveMcpAppsSwitch } from '../lib/mcp-apps-file.ts';

type Stage =
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly on: boolean; readonly note?: string }
  | { readonly kind: 'unavailable'; readonly reason: string };

const NOTES: Readonly<Record<McpAppsSave, string | undefined>> = {
  applied: undefined,
  broken: 'conversation.yaml has a mistake, so it was not changed. Fix the file first.',
  held: 'Held: the owner has to confirm turning this on, at the machine.',
};

export function McpAppsSwitch({ client }: { readonly client: McpClient }) {
  const [stage, setStage] = useState<Stage>({ kind: 'reading' });
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const read = await readMcpAppsSwitch(client);
        if (live)
          setStage(
            read === null
              ? { kind: 'unavailable', reason: 'conversation.yaml has a mistake, so the switch cannot be read.' }
              : { kind: 'ready', on: read.on, ...(read.held ? { note: NOTES.held as string } : {}) },
          );
      } catch {
        if (live) setStage({ kind: 'unavailable', reason: 'This machine did not answer.' });
      }
    })();
    return () => {
      live = false;
    };
  }, [client]);

  const change = useCallback(
    async (next: boolean) => {
      try {
        const saved = await saveMcpAppsSwitch(client, next);
        const note = NOTES[saved];
        setStage({ kind: 'ready', on: saved === 'applied' ? next : !next, ...(note === undefined ? {} : { note }) });
      } catch {
        setStage({ kind: 'unavailable', reason: 'The change was not saved: this machine did not answer.' });
      }
    },
    [client],
  );

  if (stage.kind === 'reading') return null;
  if (stage.kind === 'unavailable')
    return (
      <p className="m-0 break-words text-meta text-warn" data-mcp-apps-unavailable="">
        {stage.reason}
      </p>
    );
  return (
    <div className="flex min-w-0 flex-col gap-1" data-mcp-apps="">
      <label className="inline-flex items-center gap-2 text-cell">
        <input
          checked={stage.on}
          data-mcp-apps-switch=""
          onChange={event => void change(event.currentTarget.checked)}
          type="checkbox"
        />
        Show MCP apps in chat
      </label>
      <p className="m-0 text-meta leading-base text-muted">
        An MCP server can send a small interactive page with a tool’s result. It is the server author’s page: it runs
        with no network and no storage, and every tool call it asks for needs your yes. Off, the chat shows only the
        text.
      </p>
      {stage.note === undefined ? null : (
        <p className="m-0 text-meta text-warn" data-mcp-apps-note="" role="status">
          {stage.note}
        </p>
      )}
    </div>
  );
}

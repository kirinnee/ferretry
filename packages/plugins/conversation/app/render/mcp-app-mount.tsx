/**
 * WHERE AN MCP APP SITS IN THE CHAT: under the tool row whose result named it.
 *
 * The chat page (the ferret's store) owns everything that outlives a row — the run id, the grants and their clearing, the
 * daemon ports, the Settings › MCP switch — and lends it to the rows through one context, so no row decides when a grant
 * ends. A row with an app and no context (a page that did not lend one) draws nothing: the tool's text is already in the row.
 *
 * OFF (the default) shows one quiet line, not the app: an owner who never turned apps on can see that one was there and where
 * the switch is. Nothing is fetched and no frame is made while it is off.
 */
import { createContext, useContext, useMemo } from 'react';
import type { ToolCall } from '../chat/transcript-entries.ts';
import { resultText } from '../chat/tool-extract.ts';
import type { McpAppGrants } from './mcp-app-bridge.ts';
import { McpAppHost } from './mcp-app-host.tsx';
import type { McpAppPorts } from './mcp-app-ports.ts';

export interface McpAppMountContext {
  readonly ferretId: string;
  readonly runId: string;
  readonly grants: McpAppGrants;
  readonly ports: McpAppPorts;
  /** Settings › MCP › "Show MCP apps in chat". */
  readonly enabled: boolean;
  /** The ferret is running (false once it stopped: its run's "Allow this tool" answers end). */
  readonly ferretActive: boolean;
  readonly scheme: 'dark' | 'light';
}

export const McpAppMountScope = createContext<McpAppMountContext | undefined>(undefined);

const NO_INPUT: Readonly<Record<string, unknown>> = Object.freeze({});

const inputOf = (input: unknown): Readonly<Record<string, unknown>> =>
  typeof input === 'object' && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>) : NO_INPUT;

/** One app under its row. */
export function McpAppMount({ call }: { readonly call: ToolCall }) {
  const scope = useContext(McpAppMountScope);
  // A refresh rebuilds every row's objects; the app, its input and its result are held by what they SAY, so a refresh that
  // changed none of them neither refetches the page nor restarts the frame.
  const appKey = JSON.stringify(call.app ?? null);
  const inputKey = JSON.stringify(call.use.input ?? null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: held by content, see above
  const app = useMemo(() => call.app, [appKey]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: held by content, see above
  const toolInput = useMemo(() => inputOf(call.use.input), [inputKey]);
  if (scope === undefined || app === undefined) return null;
  if (!scope.enabled)
    return (
      <p className="fy-mcp-app__hint kt-chrome" data-mcp-app-off="">
        An interactive app is available. Turn on “Show MCP apps in chat” in Settings › MCP to run it.
      </p>
    );
  const text = call.result === undefined ? null : (resultText(call.result) ?? '');
  return (
    <McpAppHost
      app={app}
      appName={app.server}
      enabled
      ferretActive={scope.ferretActive}
      ferretId={scope.ferretId}
      grants={scope.grants}
      ports={scope.ports}
      resultIsError={call.result?.isError === true}
      resultText={text}
      runId={scope.runId}
      scheme={scope.scheme}
      toolInput={toolInput}
    />
  );
}

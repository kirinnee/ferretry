/**
 * WHERE AN MCP APP SITS IN THE CHAT: under the tool row whose result named it.
 *
 * The chat page (the ferret's store) owns everything that outlives a row — the run id, the grants and their clearing, the
 * daemon ports, the Settings › MCP switch — and lends it to the rows through one context, so no row decides when a grant
 * ends. A row with an app and no context (a page that did not lend one) draws nothing: the tool's text is already in the row.
 *
 * A never-approved server gets one quiet Review link. An explicit OFF keeps only the tool’s existing text. Neither fetches a page or makes a frame.
 */
import { type ComponentProps, createContext, useContext, useMemo } from 'react';
import type { ToolCall } from '../chat/transcript-entries.ts';
import { resultText } from '../chat/tool-extract.ts';
import { lazyPiece } from '../lazy-piece.tsx';
import type { McpAppGrants } from './mcp-app-grants.ts';
import './mcp-app.css';
import type { McpAppPorts } from './mcp-app-ports.ts';

export interface McpAppMountContext {
  readonly ferretId: string;
  readonly runId: string;
  readonly grants: McpAppGrants;
  readonly ports: McpAppPorts;
  /** Whether any server is enabled, with the server-specific allowlist below. */
  readonly enabled: boolean;
  /** A catalog change retires the current frame before its exact bytes are checked again. */
  readonly screenRevisions?: ReadonlyMap<string, string>;
  readonly enabledServers: ReadonlySet<string>;
  readonly unreviewedServers: ReadonlySet<string>;
  readonly reviewHref?: string;
  /** The ferret is running (false once it stopped: its run's "Allow this tool" answers end). */
  readonly ferretActive: boolean;
  readonly scheme: 'dark' | 'light';
}

/** The host's props, read off the module without a static import of it (that would put the host in the first screen). */
type McpAppHostProps = ComponentProps<typeof import('./mcp-app-host.tsx')['McpAppHost']>;

export const McpAppMountScope = createContext<McpAppMountContext | undefined>(undefined);

/**
 * The host (frame, bridge, consent sheet) is ~8 KB gz and only a chat that shows an app needs it, so it loads on the first
 * app that mounts, not with the first screen. A failed fetch of it draws one inline "could not load" line with a Reload in
 * place of the app (`lazyPiece`), and the chat stays.
 */
export const McpAppHostPiece = lazyPiece<McpAppHostProps>(
  () => import('./mcp-app-host.tsx').then(module => ({ default: module.McpAppHost })),
  { fallback: <McpAppPlaceholder />, what: 'the app' },
);

/**
 * What stands where the host will be until it loads: the host's own loading box (`.fy-mcp-app` with its one-line marker), so
 * the row does not move when the host arrives and no wrong words flash. The marker line holds a non-breaking space; the host
 * writes the app's name into it.
 */
export function McpAppPlaceholder() {
  return (
    <div className="fy-mcp-app" data-mcp-app="frame" data-mcp-app-loading="">
      <p aria-hidden="true" className="fy-mcp-app__marker">
        {'\u00a0'}
      </p>
    </div>
  );
}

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
  const reviewHref =
    scope.reviewHref === undefined
      ? undefined
      : `${scope.reviewHref}${scope.reviewHref.includes('?') ? '&' : '?'}server=${encodeURIComponent(app.server)}`;
  if (!scope.enabled || !scope.enabledServers.has(app.server)) {
    if (reviewHref === undefined || !scope.unreviewedServers.has(app.server)) return null;
    return (
      <p className="m-0 text-meta text-muted" data-mcp-screen-hint="">
        This tool has a screen.{' '}
        <a className="text-accent underline underline-offset-2" href={reviewHref} data-mcp-screen-review-link="">
          Review
        </a>
      </p>
    );
  }
  const text = call.result === undefined ? null : (resultText(call.result) ?? '');
  return (
    <McpAppHostPiece
      key={scope.screenRevisions?.get(app.server) ?? ''}
      app={app}
      appName={app.server}
      enabled
      ferretActive={scope.ferretActive}
      ferretId={scope.ferretId}
      grants={scope.grants}
      ports={scope.ports}
      reviewHref={reviewHref}
      resultIsError={call.result?.isError === true}
      resultText={text}
      runId={scope.runId}
      scheme={scope.scheme}
      toolInput={toolInput}
    />
  );
}

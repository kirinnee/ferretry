/**
 * An MCP App in the chat: decides whether to run it, fetches it, frames it, and draws everything the person must
 * answer. The parts that matter for safety are elsewhere — the frame is `mcp-app-frame.tsx`, every message is
 * `mcp-app-bridge.ts` — and this file is the glue that keeps them honest:
 *
 *  - NOT RUN, with the text result shown instead, when the person turned apps off (`enabled`), or the app DECLARES
 *    network domains (v1 honours only the default `connect-src 'none'`, so running it would silently break it), or
 *    the bytes the daemon returned do not hash to the reference, or they are larger than the cap, or the frame fails.
 *  - THE PARENT DRAWS THE SHEETS. A tool call or a link is asked in `McpAppSheetLayer`, a fixed overlay on the document
 *    body (the app's height cannot move it), from the bridge's parsed facts. The app never supplies markup for them.
 *  - GRANTS ARE SCOPED TO A RUN AND A SERVER: `runId` + `app.serverDigest` (see `McpAppGrants`). The mounter (`mcp-app-mount.tsx`)
 *    clears them on the ferret's stopped event (`mcp-app-runs.ts`, from the chat page's own store); `ferretActive` going
 *    false is a second, best-effort clear.
 *
 * MOUNTING IS `mcp-app-mount.tsx`'s: the tool row, the composer's draft box (`composer/mcp-app-draft.ts`) and the Settings › MCP
 * per-server screen switches pass this component its ports and `enabled`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { MCP_SCREEN_CHANGED } from '@ferretry/plugin-mcp/contract';
import {
  createMcpAppBridge,
  type McpAppBridge,
  type McpAppConsent,
  type McpAppGrants,
  type McpAppToolRequest,
} from './mcp-app-bridge.ts';
import { McpAppSheetLayer, type McpAppSheet } from './mcp-app-consent.tsx';
import { McpAppFrame, type McpAppFailure } from './mcp-app-frame.tsx';
import type { McpAppPorts } from './mcp-app-ports.ts';
import { escapeUnsafe, MCP_APP_LIMITS, type AppRef, networkDomainsWanted } from './mcp-app-wire.ts';
import './mcp-app.css';

export interface McpAppHostProps {
  readonly reviewHref?: string;
  readonly ferretId: string;
  /**
   * The ferret's RUN id (the ACP session id / launch stamp of its record): changes on every start or resume. Grants
   * are scoped to it. Absent = nothing is remembered, every call asks.
   */
  readonly runId?: string;
  readonly app: AppRef;
  /** What a draft is labelled with; the server's name when the transcript has nothing better. */
  readonly appName?: string;
  /** The tool call's final arguments — sent to the app once, before the result. */
  readonly toolInput: Readonly<Record<string, unknown>>;
  /** Arguments still streaming, best-effort; ignored once `toolInput` is final. */
  readonly toolInputPartial?: Readonly<Record<string, unknown>>;
  /** The masked text the chat shows for this result; `null` while the call is still running. */
  readonly resultText: string | null;
  readonly resultIsError?: boolean;
  readonly ports: McpAppPorts;
  readonly grants: McpAppGrants;
  /** Settings › MCP › "Show interactive apps". Off shows the text only. Default on. */
  readonly enabled?: boolean;
  /** False once the ferret has stopped: its run's "Allow this tool" answers end. Default true. */
  readonly ferretActive?: boolean;
  readonly scheme: 'dark' | 'light';
  readonly locale?: string;
  /** Shortened deadlines for tests; the product passes nothing. */
  readonly deadlines?: React.ComponentProps<typeof McpAppFrame>['deadlines'];
}

type Phase =
  | { readonly kind: 'loading' }
  | { readonly kind: 'running'; readonly html: string }
  | { readonly kind: 'text'; readonly note: string; readonly review?: true };

const hex = (bytes: ArrayBuffer): string =>
  [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');

/** The one place the parent proves the bytes are the ones the transcript named. */
export async function verifiedHtml(app: AppRef, html: string): Promise<string | null> {
  const bytes = new TextEncoder().encode(html);
  if (bytes.byteLength > MCP_APP_LIMITS.htmlBytes) return null;
  const digest = hex(await crypto.subtle.digest('SHA-256', bytes));
  return digest === app.sha256.toLowerCase() ? html : null;
}

const FAILURE_NOTES: Record<McpAppFailure['kind'], string> = {
  lifetime: 'The app ran for as long as apps may and was stopped.',
  navigation: 'The app tried to navigate away and was stopped.',
  render: 'The app could not be shown.',
  startup: 'The app did not start in time and was stopped.',
  unresponsive: 'The app stopped responding and was stopped.',
};

export function McpAppHost(props: McpAppHostProps) {
  const { app, ferretId, runId, ports, grants, enabled = true, ferretActive = true, scheme } = props;
  const wanted = networkDomainsWanted(app);
  const blocked: string | null = !enabled
    ? 'Interactive apps are turned off for this server.'
    : wanted.length > 0
      ? `This app wants network access to ${wanted.join(', ')} — not supported yet.`
      : null;

  const [phase, setPhase] = useState<Phase>(blocked === null ? { kind: 'loading' } : { kind: 'text', note: blocked });
  const [sheet, setSheet] = useState<McpAppSheet | null>(null);
  const [height, setHeight] = useState<number>(MCP_APP_LIMITS.defaultHeightPx);
  const [ready, setReady] = useState(false);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  /** Resolvers of sheets still open, so leaving the row refuses them instead of leaving a call hanging. */
  const open = useRef(new Set<() => void>());

  useEffect(() => {
    if (ferretActive) return;
    if (runId === undefined) grants.clearFerret(ferretId);
    else grants.clearRun(runId);
  }, [ferretActive, ferretId, runId, grants]);

  // Fetch and verify. A fresh reference or a changed setting starts over.
  useEffect(() => {
    if (blocked !== null) {
      setPhase({ kind: 'text', note: blocked });
      return;
    }
    let live = true;
    setPhase({ kind: 'loading' });
    void (async () => {
      try {
        const html = await ports.fetchHtml(app);
        const checked = await verifiedHtml(app, html);
        if (!live) return;
        setPhase(
          checked === null
            ? { kind: 'text', note: 'The app’s bytes did not match what the tool returned, so it was not run.' }
            : { html: checked, kind: 'running' },
        );
      } catch (error) {
        if (!live) return;
        const refusal = error as { readonly code?: unknown; readonly message?: unknown };
        if (refusal?.code === 'mcp_screen_refused' || refusal?.code === 'app_hash_mismatch') {
          const message = typeof refusal.message === 'string' ? refusal.message : 'This screen needs a review.';
          setPhase({
            kind: 'text',
            note: message.includes(MCP_SCREEN_CHANGED) ? MCP_SCREEN_CHANGED : message,
            review: true,
          });
        } else setPhase({ kind: 'text', note: 'The app could not be loaded.' });
      }
    })();
    return () => {
      live = false;
    };
  }, [app, blocked, ports]);

  const ask = <T,>(make: (answer: (value: T) => void) => McpAppSheet, refusal: T): Promise<T> =>
    new Promise<T>(resolve => {
      const refuse = (): void => resolve(refusal);
      open.current.add(refuse);
      setSheet(
        make(value => {
          open.current.delete(refuse);
          setSheet(null);
          resolve(value);
        }),
      );
    });

  useEffect(
    () => () => {
      for (const refuse of [...open.current]) refuse();
      open.current.clear();
    },
    [],
  );

  const html = phase.kind === 'running' ? phase.html : null;
  // `ask` closes over state setters only; the bridge is rebuilt only for a different app or different bytes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const bridge: McpAppBridge | null = useMemo(() => {
    if (html === null) return null;
    return createMcpAppBridge({
      app,
      appName: latest.current.appName ?? app.server,
      askConsent: (request: McpAppToolRequest, options: { readonly canRemember: boolean }) =>
        ask<McpAppConsent>(answer => ({ answer, canRemember: options.canRemember, kind: 'call', request }), 'deny'),
      call: request => latest.current.ports.call(app, request),
      confirmLink: (url: string) => ask<boolean>(answer => ({ answer, kind: 'link', url }), false),
      context: () => ({
        locale: latest.current.locale ?? (typeof navigator === 'undefined' ? 'en' : navigator.language),
        theme: latest.current.scheme,
        width: 0,
      }),
      draft: draft => latest.current.ports.draft(draft),
      ferretActive: () => latest.current.ferretActive !== false,
      ferretId,
      grants,
      openLink: url => latest.current.ports.openLink(url),
      resize: setHeight,
      runId: () => latest.current.runId,
    });
  }, [html, app, ferretId, grants]);

  // The bridge ends with the row. (A remount of the frame resets it instead; see `McpAppFrame`.)
  useEffect(() => () => bridge?.close(), [bridge]);

  // The tool's own story, in the spec's order: arguments (once), then the result.
  useEffect(() => {
    bridge?.setToolInput(props.toolInput);
  }, [bridge, props.toolInput]);
  useEffect(() => {
    if (props.toolInputPartial !== undefined) bridge?.setToolInputPartial(props.toolInputPartial);
  }, [bridge, props.toolInputPartial]);
  useEffect(() => {
    if (props.resultText !== null) bridge?.setToolResult(props.resultText, props.resultIsError === true);
  }, [bridge, props.resultText, props.resultIsError]);

  const text =
    props.resultText === null ? null : (
      <p className="fy-mcp-app__text" data-mcp-app-text="">
        {props.resultText}
      </p>
    );
  // The app's own words, shown OUTSIDE the frame: unsafe characters written out, as on a sheet.
  const name = escapeUnsafe(props.appName ?? app.server);

  if (phase.kind === 'text')
    return (
      <div className="fy-mcp-app" data-mcp-app="text">
        <p className="fy-mcp-app__note" data-mcp-app-note="">
          {phase.note}
        </p>
        {phase.review && props.reviewHref !== undefined ? (
          <a className="kt-btn self-start" data-variant="quiet" href={props.reviewHref} data-mcp-screen-review-link="">
            Review screens
          </a>
        ) : null}
        {text}
      </div>
    );

  return (
    <div
      className="fy-mcp-app"
      data-mcp-app="frame"
      data-prefers-border={app.prefersBorder === true ? 'true' : 'false'}
    >
      <p className="fy-mcp-app__marker">Interactive app from {name}</p>
      {phase.kind === 'running' && bridge !== null ? (
        <McpAppFrame
          bridge={bridge}
          deadlines={props.deadlines}
          height={height}
          html={phase.html}
          onFailed={failure => {
            setSheet(null);
            setPhase({ kind: 'text', note: FAILURE_NOTES[failure.kind] });
          }}
          onRendered={() => setReady(true)}
          ready={ready}
          scheme={scheme}
          title={`Interactive app from ${name}`}
        />
      ) : null}
      {sheet === null ? null : <McpAppSheetLayer appName={name} sheet={sheet} />}
    </div>
  );
}

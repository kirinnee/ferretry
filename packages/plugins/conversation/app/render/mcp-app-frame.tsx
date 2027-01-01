/**
 * The parent half of a running MCP App.
 *
 * THIS IS WHERE THIRD-PARTY CODE RUNS — the HTML of an MCP App, written by an MCP server's author — and the frame is
 * the whole boundary. It is the frame of an interactive part (`running/interactive-frame.tsx`), copied rather than shared so each can be reviewed alone:
 * `<iframe sandbox="allow-scripts">` with NO `allow-same-origin` (an opaque origin: no storage, no cookies, no reach
 * into this document), none of forms, popups, modals, top navigation or downloads, and a static shell
 * (`/mcp-app.html`) whose own policy is `default-src 'none'; connect-src 'none'; script-src 'unsafe-inline'`.
 *
 * WHAT IT CANNOT CLOSE is told in `docs/hypermedia.md` and is not softened here: script in an opaque frame can navigate
 * the frame itself, prerender and open WebRTC. A second `load` on the element is how a navigation shows itself, and it
 * tears the frame down.
 *
 * IT HOLDS NO CREDENTIAL. Its props are a page of HTML (already fetched, already hash-checked), a bridge (which
 * holds the ports) and a paint. No `DaemonConnection`, no session id, no daemon URL, no fetcher.
 *
 * TRUST IS `event.source`, NEVER `event.origin`: one global `shell-ready` from this frame's own window buys a fresh
 * `MessageChannel`, and the app's page is sent as DATA over it. Every later global message is ignored. App code
 * shares the shell's realm, so it could forge anything the SHELL could say; that is why the bridge — not the shell —
 * is the gate for every `rpc`, and why the only shell facts believed are `rendered`, `beat` and a bounded `error`.
 *
 * THE WATCHDOGS ARE WALL-CLOCK LIFE ONLY: a handshake deadline, an initialise deadline, a stall guard fed by the
 * shell's heartbeat, and a hard lifetime. None is a CPU or memory quota; no browser offers one (gap 3). Before a frame
 * is removed for any reason it can still be asked — `ui/resource-teardown` — except when it has navigated away, when
 * there is nothing left to ask.
 */
import { useEffect, useRef } from 'react';
import { FY_RENDER_SANDBOX_LIMITS } from '@ferretry/app/fy-render';
import type { McpAppBridge } from './mcp-app-bridge.ts';
import { MCP_APP_LIMITS, MCP_APP_SHELL_URL, parseMcpAppShellMessage } from './mcp-app-wire.ts';

export type McpAppFailureKind = 'lifetime' | 'navigation' | 'render' | 'startup' | 'unresponsive';

export interface McpAppFailure {
  readonly kind: McpAppFailureKind;
  readonly detail: string | null;
}

export interface McpAppFrameProps {
  /** The app's HTML, fetched by the parent and hash-checked. The frame receives it as data. */
  readonly html: string;
  readonly bridge: McpAppBridge;
  readonly scheme: 'dark' | 'light';
  /** The frame's accessible name. */
  readonly title: string;
  /** The inline height the app last asked for, clamped by the bridge's `resize`. */
  readonly height: number;
  /** The app has drawn once; until then the frame is kept invisible so no unpainted plane flashes. */
  readonly ready: boolean;
  readonly onRendered: () => void;
  readonly onFailed: (failure: McpAppFailure) => void;
  /** Shortened deadlines so the watchdog can be proven; the app never passes this. */
  readonly deadlines?: {
    readonly readyMs: number;
    readonly hardMs: number;
    readonly stallMs?: number;
    readonly initializeMs?: number;
  };
}

export function McpAppFrame({
  html,
  bridge,
  scheme,
  title,
  height,
  ready,
  onRendered,
  onFailed,
  deadlines,
}: McpAppFrameProps) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const done = useRef(false);
  const latest = useRef({ onFailed, onRendered, scheme });
  useEffect(() => {
    latest.current = { onFailed, onRendered, scheme };
  });
  const portRef = useRef<MessagePort | null>(null);

  // A repaint is a message on the live port, never a remount — remounting would rerun the app.
  const paintedScheme = useRef(scheme);
  useEffect(() => {
    if (paintedScheme.current === scheme) return;
    paintedScheme.current = scheme;
    portRef.current?.postMessage({ kind: 'scheme', scheme });
    bridge.setTheme(scheme);
  }, [scheme, bridge]);

  useEffect(() => {
    const frame = frameRef.current;
    if (frame === null) return;
    done.current = false;
    // A new app instance is about to load: the handshake starts over (the arguments and result are kept).
    bridge.reset();
    let port: MessagePort | null = null;

    const settle = async (failure: McpAppFailure): Promise<void> => {
      if (done.current) return;
      done.current = true;
      // A frame that navigated away has nothing left to ask; every other failure gets its teardown first.
      if (failure.kind !== 'navigation') await bridge.teardown(failure.kind);
      bridge.close();
      latest.current.onFailed(failure);
    };
    const fail = (kind: McpAppFailureKind, detail: string | null = null): void => void settle({ detail, kind });

    const hardTimer = window.setTimeout(
      () => fail('lifetime'),
      deadlines?.hardMs ?? FY_RENDER_SANDBOX_LIMITS.htmlLifetimeMs,
    );
    const readyTimer = window.setTimeout(
      () => fail('startup'),
      deadlines?.readyMs ?? FY_RENDER_SANDBOX_LIMITS.readyDeadlineMs,
    );
    let initTimer: number | undefined;

    const stallMs = deadlines?.stallMs ?? FY_RENDER_SANDBOX_LIMITS.htmlStallMs;
    let lastBeat = 0;
    let stallTimer: number | undefined;
    const onVisibility = (): void => {
      lastBeat = Date.now();
    };
    const watch = (): void => {
      if (document.visibilityState === 'visible' && Date.now() - lastBeat > stallMs) fail('unresponsive');
    };

    const onPortMessage = (event: MessageEvent): void => {
      const message = parseMcpAppShellMessage(event.data);
      if (message === null) return;
      // After the frame is judged finished the bridge still hears the app's answer to `ui/resource-teardown` — and
      // nothing else: the bridge itself ignores every other message once a teardown has begun.
      if (message.kind === 'rpc') {
        void bridge.receive(message.message);
        return;
      }
      if (done.current) return;
      if (message.kind === 'beat') {
        lastBeat = Date.now();
        return;
      }
      if (message.kind === 'rendered') {
        lastBeat = Date.now();
        if (stallTimer === undefined) {
          stallTimer = window.setInterval(watch, Math.min(1_000, stallMs));
          document.addEventListener('visibilitychange', onVisibility);
        }
        // The app must say `initialized` in time, or it is a page that only looks alive.
        initTimer = window.setTimeout(() => {
          if (!bridge.ready) fail('startup', 'The app never finished starting.');
        }, deadlines?.initializeMs ?? MCP_APP_LIMITS.initializeMs);
        latest.current.onRendered();
        return;
      }
      if (message.kind === 'error') fail('render', message.message);
    };

    const onGlobalMessage = (event: MessageEvent): void => {
      if (port !== null) return;
      if (event.source === null || event.source !== frame.contentWindow) return;
      if (parseMcpAppShellMessage(event.data)?.kind !== 'shell-ready') return;
      window.clearTimeout(readyTimer);
      window.removeEventListener('message', onGlobalMessage);
      const channel = new MessageChannel();
      channel.port1.onmessage = onPortMessage;
      port = channel.port1;
      portRef.current = port;
      const opened = port;
      bridge.attach(message => opened.postMessage({ kind: 'rpc', message }));
      frame.contentWindow?.postMessage({ kind: 'init' }, '*', [channel.port2]);
      port.postMessage({ kind: 'render-app', scheme: latest.current.scheme, source: html });
    };

    window.addEventListener('message', onGlobalMessage);
    /**
     * THE SECOND `load` AFTER `src` IS A NAVIGATION. The first is the shell arriving; the app's content is moved in by
     * script and fires none. Counted from HERE, not from mount: inserting a src-less iframe fires a synchronous `load`
     * for its initial `about:blank`, measured in Chromium, and counting that one would tear down every healthy app.
     */
    let loads = 0;
    const onLoad = (): void => {
      loads += 1;
      if (loads > 1) fail('navigation');
    };
    frame.addEventListener('load', onLoad);
    // LAST, after the listener — as `running/interactive-frame.tsx` explains.
    frame.src = MCP_APP_SHELL_URL;

    return () => {
      const wasRunning = !done.current;
      done.current = true;
      window.clearTimeout(hardTimer);
      window.clearTimeout(readyTimer);
      window.clearTimeout(initTimer);
      window.clearInterval(stallTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('message', onGlobalMessage);
      frame.removeEventListener('load', onLoad);
      // Best effort: a removal by React cannot wait for the answer, but the app is told before the port goes.
      if (wasRunning) void bridge.teardown('removed');
      const closing = port;
      portRef.current = null;
      // The port outlives the element just long enough for the teardown request to leave. The BRIDGE is closed by
      // whoever owns it (the host, on unmount): a remount of this effect reuses it after `reset()`.
      window.setTimeout(() => closing?.close(), 0);
    };
  }, [html, bridge, deadlines]);

  return (
    <iframe
      className="fy-mcp-app-frame"
      data-mcp-app-frame="true"
      data-mcp-app-ready={ready ? 'true' : 'false'}
      ref={frameRef}
      referrerPolicy="no-referrer"
      /** NO `allow-same-origin`, and nothing else either. See the header. */
      sandbox="allow-scripts"
      style={{ colorScheme: scheme, height: `${height}px`, width: '100%' }}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the framed app is interactive content
      tabIndex={0}
      title={title}
    />
  );
}

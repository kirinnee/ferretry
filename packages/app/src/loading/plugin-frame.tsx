/**
 * The parent half of ONE walled plugin frame: the iframe, the handshake and the watchdogs. THIS IS WHERE A DAEMON'S CODE
 * RUNS — the client half of a plugin that is not part of the signed app — and the frame is the whole boundary. It is the
 * MCP Apps frame kind (`plugins/conversation/app/render/mcp-app-frame.tsx`, docs/mcp-apps-frame.md) copied rather than
 * shared, so each can be reviewed alone: `<iframe sandbox="allow-scripts">` with NO `allow-same-origin` (an opaque origin:
 * no storage, no cookies, no reach into this document), none of forms, popups, modals, top navigation or downloads, and
 * the static shell `/plugin-frame.html` whose own policy admits no network.
 *
 * IT HOLDS NO CREDENTIAL. Its props are the plugin's code (already fetched and hash-checked, sent as DATA), the gate the
 * wall opens for it, and a paint. No `DaemonConnection`, no session id, no daemon address, no device key.
 *
 * TRUST IS `event.source`, NEVER `event.origin`: one `shell-ready` from this frame's own window buys one fresh
 * `MessageChannel`; every later global message is ignored. The plugin shares the shell's realm, so it could forge anything
 * the SHELL could say — which is why the GATE (`wall.ts`), not the shell, decides every request.
 *
 * WHAT IT CANNOT CLOSE is docs/hypermedia.md, "What the frame does not close", not softened here: script in an opaque frame can navigate the frame
 * itself, prerender and open WebRTC. A SECOND `load` on the element is how a navigation shows itself, and it tears the
 * frame down. The watchdogs bound wall-clock life only: a handshake deadline and, for a drawn panel, a stall guard fed by
 * the shell's heartbeat. None is a CPU or memory quota.
 */
import { useEffect, useRef } from 'react';
import type { FrameView } from '../plugin-kit/frame-view.ts';
import type { DaemonWall, FrameHandlers } from './wall.ts';
import {
  type Described,
  type FramePaint,
  PLUGIN_FRAME_SHELL_URL,
  ShellReadySchema,
  type ToFrame,
} from './wall-wire.ts';

export type PluginFrameFailure =
  | { readonly kind: 'startup' | 'navigation' | 'unresponsive' }
  | { readonly kind: 'plugin'; readonly reason: string };

export interface PluginFrameProps {
  readonly wall: DaemonWall;
  readonly pluginId: string;
  /** The half's code: one built file, fetched by the app and checked against the daemon's signed hash. */
  readonly source: string;
  readonly mode: 'describe' | 'mount';
  readonly view?: FrameView;
  readonly paint: FramePaint;
  readonly title: string;
  /** The content height the half last reported, clamped by the owner of the frame. */
  readonly height?: number;
  readonly onDescribed?: (described: Described) => void;
  readonly onRendered?: () => void;
  readonly onResize?: (height: number) => void;
  /** The hook host's answer to a request the app posted through `onPost`. */
  readonly onHookResult?: (id: number, result: unknown) => void;
  /** The way to post to this frame once its port is up (and `undefined` once it is gone). Hooks use it; nothing else. */
  readonly onPost?: (post: ((message: ToFrame) => void) | undefined) => void;
  readonly onFailed: (failure: PluginFrameFailure) => void;
  /** Shortened deadlines so the watchdog can be proven; the app never passes this. */
  readonly deadlines?: { readonly readyMs: number; readonly stallMs: number; readonly describeMs?: number };
}

/** The shell must announce itself within this; a shell that never does is a failed start. */
const READY_MS = 10_000;
/** A describe frame whose shell is up must say what its half offers within this, or it has failed. */
const DESCRIBE_MS = 10_000;
/** A drawn panel that has not beaten in this long, while visible, is not responding. */
const STALL_MS = 30_000;

export function PluginFrame(props: PluginFrameProps) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  const portRef = useRef<MessagePort | null>(null);

  // A repaint and a new subject are messages on the live port, never a remount — remounting would rerun the half.
  const paintKey = JSON.stringify(props.paint);
  const painted = useRef(paintKey);
  useEffect(() => {
    if (painted.current === paintKey) return;
    painted.current = paintKey;
    portRef.current?.postMessage({ kind: 'paint', paint: latest.current.paint } satisfies ToFrame);
  }, [paintKey]);
  const viewKey = props.view === undefined ? '' : JSON.stringify(props.view);
  const sentView = useRef(viewKey);
  useEffect(() => {
    if (sentView.current === viewKey) return;
    sentView.current = viewKey;
    if (latest.current.view !== undefined)
      portRef.current?.postMessage({ kind: 'view', view: latest.current.view } satisfies ToFrame);
  }, [viewKey]);

  const { wall, pluginId, source, mode } = props;
  const section = props.view?.section;
  const id = props.view?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a frame is one half running once; the values read through `latest` repaint over the port.
  useEffect(() => {
    const frame = frameRef.current;
    if (frame === null) return;
    let done = false;
    let port: MessagePort | null = null;
    let gate: ReturnType<DaemonWall['open']> | null = null;
    let lastBeat = Date.now();
    let stallTimer: number | undefined;

    let describeTimer: number | undefined;
    const settle = (failure: PluginFrameFailure): void => {
      if (done) return;
      done = true;
      latest.current.onPost?.(undefined);
      window.clearTimeout(describeTimer);
      // Torn down at once, not left for the owner to unmount: nothing more is heard from, or sent to, a failed half.
      gate?.close();
      port?.close();
      portRef.current = null;
      latest.current.onFailed(failure);
    };
    const readyTimer = window.setTimeout(() => settle({ kind: 'startup' }), props.deadlines?.readyMs ?? READY_MS);
    const stallMs = props.deadlines?.stallMs ?? STALL_MS;
    const onVisibility = (): void => {
      lastBeat = Date.now();
    };
    const watch = (): void => {
      if (document.visibilityState === 'visible' && Date.now() - lastBeat > stallMs) settle({ kind: 'unresponsive' });
    };

    const handlers: FrameHandlers = {
      onDescribed: described => {
        if (done) return;
        window.clearTimeout(describeTimer);
        latest.current.onDescribed?.(described);
      },
      onFailed: reason => settle({ kind: 'plugin', reason }),
      onError: message => settle({ kind: 'plugin', reason: message }),
      onBeat: () => {
        lastBeat = Date.now();
      },
      onRendered: () => {
        if (done) return;
        lastBeat = Date.now();
        if (stallTimer === undefined) {
          stallTimer = window.setInterval(watch, Math.min(1_000, stallMs));
          document.addEventListener('visibilitychange', onVisibility);
        }
        latest.current.onRendered?.();
      },
      onResize: height => {
        if (!done) latest.current.onResize?.(height);
      },
      onHookResult: (id, result) => {
        if (!done) latest.current.onHookResult?.(id, result);
      },
    };

    const onGlobalMessage = (event: MessageEvent): void => {
      if (port !== null) return;
      if (event.source === null || event.source !== frame.contentWindow) return;
      if (!ShellReadySchema.safeParse(event.data).success) return;
      window.clearTimeout(readyTimer);
      window.removeEventListener('message', onGlobalMessage);
      const channel = new MessageChannel();
      port = channel.port1;
      portRef.current = port;
      const opened = port;
      gate = wall.open(pluginId, message => opened.postMessage(message), handlers);
      latest.current.onPost?.(message => opened.postMessage(message));
      opened.onmessage = (message: MessageEvent) => gate?.receive(message.data);
      frame.contentWindow?.postMessage({ kind: 'init' }, '*', [channel.port2]);
      // A DESCRIBE FRAME IS HIDDEN, so nobody would see it hang, and no stall guard watches it (it draws nothing): once its
      // shell is up it has a deadline to say what its half offers, and a half that never does has failed.
      if (mode === 'describe')
        describeTimer = window.setTimeout(
          () => settle({ kind: 'plugin', reason: 'The client half did not say what it offers in time.' }),
          latest.current.deadlines?.describeMs ?? DESCRIBE_MS,
        );
      const now = latest.current;
      opened.postMessage({
        kind: 'load',
        pluginId,
        source,
        paint: now.paint,
        mode,
        compiled: wall.compiled(pluginId),
        ...(now.view === undefined ? {} : { view: now.view }),
      } satisfies ToFrame);
    };
    window.addEventListener('message', onGlobalMessage);

    /** THE SECOND `load` AFTER `src` IS A NAVIGATION; the first is the shell arriving. Counted from HERE, not from mount. */
    let loads = 0;
    const onLoad = (): void => {
      loads += 1;
      if (loads > 1) settle({ kind: 'navigation' });
    };
    frame.addEventListener('load', onLoad);
    // LAST, after the listener.
    frame.src = PLUGIN_FRAME_SHELL_URL;

    return () => {
      done = true;
      latest.current.onPost?.(undefined);
      window.clearTimeout(readyTimer);
      window.clearTimeout(describeTimer);
      window.clearInterval(stallTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('message', onGlobalMessage);
      frame.removeEventListener('load', onLoad);
      gate?.close();
      const closing = port;
      portRef.current = null;
      window.setTimeout(() => closing?.close(), 0);
    };
  }, [wall, pluginId, source, mode, section, id]);

  return (
    <iframe
      className="fy-plugin-frame"
      data-plugin-frame={pluginId}
      data-plugin-frame-mode={mode}
      ref={frameRef}
      referrerPolicy="no-referrer"
      /** NO `allow-same-origin`, and nothing else either. See the header. */
      sandbox="allow-scripts"
      style={{
        border: 0,
        colorScheme: props.paint.scheme,
        display: mode === 'describe' ? 'none' : 'block',
        height: `${props.height ?? 240}px`,
        width: '100%',
      }}
      title={props.title}
    />
  );
}

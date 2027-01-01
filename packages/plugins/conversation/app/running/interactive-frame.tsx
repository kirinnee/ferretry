/**
 * WHERE THE CODE OF A FERRET RUNS, and the frame is the whole border. An interactive part's page runs inside `/fy-render-html.html`, mounted as
 * `<iframe sandbox="allow-scripts">`: with no `allow-same-origin` its origin is opaque (no storage, no cookies, no reach into this document), and it can
 * open no window, dialog, form or download. The shell is a static document with a policy of its own (`default-src 'none'`, `connect-src 'none'`,
 * `script-src 'unsafe-inline'`), since a `blob:` or `srcdoc` frame inherits this page's policy and could run nothing at all.
 *
 * WHAT IT DOES NOT CLOSE is told in `docs/hypermedia.md`: a script in an opaque frame can send the frame itself to another address, prerender one, and
 * open WebRTC. A second `load` is how the first shows itself, and it ends the frame: that bounds what the other page can do, not the request.
 *
 * IT HOLDS NOTHING OF THE APP. It is given a page, its paint and callbacks: no connection, no ferret, no address, and it fetches nothing.
 *
 * TRUST IS `event.source`, never `event.origin`: one `shell-ready` from this frame's own window buys a fresh `MessageChannel`, over which the page is
 * sent as data. What comes back is read by `frame-messages.ts`.
 *
 * TIME IS BOUNDED, WORK IS NOT: a page ends after ten minutes, or when it gives no sign of life for five seconds while the tab is seen. No browser
 * offers a quota of processor or memory for one frame.
 */
import { FY_RENDER_SANDBOX_LIMITS as LIMITS } from '@ferretry/app/fy-render';
import { useEffect, useRef } from 'react';
import { readFrameMessage } from './frame-messages.ts';
import type { PagePaint } from './page-paint.ts';

const SHELL = '/fy-render-html.html';

/** Why a page no longer runs: its time was over, it hung, its shell never came, it opened another address, or it failed. */
export type FrameEnd = 'lifetime' | 'unresponsive' | 'startup' | 'navigation' | 'failed';

export interface InteractiveFrameProps {
  readonly page: string;
  readonly title: string;
  /** Sent with the page, and again at each change, so a new theme paints a running page. */
  readonly paint: PagePaint;
  /** The page has drawn once; until then it is not seen. */
  readonly ready: boolean;
  /** The height it had last, so one that comes back takes its place before it reports. */
  readonly height: number | null;
  readonly onReady: () => void;
  readonly onHeight: (height: number) => void;
  readonly onEnd: (why: FrameEnd) => void;
  /** Shorter times, for a test; the app never gives them. */
  readonly times?: { readonly readyMs: number; readonly lifeMs: number; readonly stallMs: number };
}

const TIMES = { readyMs: LIMITS.readyDeadlineMs, lifeMs: LIMITS.htmlLifetimeMs, stallMs: LIMITS.htmlStallMs };

export function InteractiveFrame(props: InteractiveFrameProps) {
  const { page, title, paint, ready, height, times = TIMES } = props;
  const place = useRef<HTMLIFrameElement | null>(null);
  const port = useRef<MessagePort | null>(null);
  // By reference: a new drawing of the text around it never makes the page run again.
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  });
  useEffect(() => port.current?.postMessage({ kind: 'paint', paint }), [paint]);

  useEffect(() => {
    const frame = place.current;
    if (frame === null) return undefined;
    let over = false;
    const end = (why: FrameEnd): void => {
      if (over) return;
      over = true;
      latest.current.onEnd(why);
    };
    const life = window.setTimeout(end, times.lifeMs, 'lifetime');
    const start = window.setTimeout(end, times.readyMs, 'startup');

    // The shell gives a sign each second once the page has drawn. A hidden tab slows both ends, so coming back begins the count anew.
    let heard = 0;
    let watch: number | undefined;
    const seenAgain = (): void => {
      heard = Date.now();
    };
    const drawn = (): void => {
      heard = Date.now();
      watch ??= window.setInterval(
        () => {
          if (document.visibilityState === 'visible' && Date.now() - heard > times.stallMs) end('unresponsive');
        },
        Math.min(1_000, times.stallMs),
      );
      latest.current.onReady();
    };

    const onPort = (event: MessageEvent): void => {
      const message = readFrameMessage(event.data);
      if (message === null || over) return;
      if (message.kind === 'height') latest.current.onHeight(Math.min(message.height, LIMITS.htmlInlineMaxHeightPx));
      else if (message.kind === 'beat') heard = Date.now();
      else if (message.kind === 'rendered') drawn();
      else if (message.kind === 'error') end('failed');
    };
    const onWindow = (event: MessageEvent): void => {
      if (port.current !== null || event.source === null || event.source !== frame.contentWindow) return;
      if (readFrameMessage(event.data)?.kind !== 'shell-ready') return;
      window.clearTimeout(start);
      const channel = new MessageChannel();
      channel.port1.onmessage = onPort;
      port.current = channel.port1;
      frame.contentWindow?.postMessage({ kind: 'init' }, '*', [channel.port2]);
      const { paint: now } = latest.current;
      channel.port1.postMessage({
        kind: 'render-html',
        layout: { fullscreen: false },
        paint: now,
        source: page,
        theme: now.scheme,
      });
    };
    // The first load after the address is given is the shell; any later one is another page.
    let loads = 0;
    const onLoad = (): void => {
      loads += 1;
      if (loads > 1) end('navigation');
    };
    window.addEventListener('message', onWindow);
    document.addEventListener('visibilitychange', seenAgain);
    frame.addEventListener('load', onLoad);
    // Last: a shell that is there at once would say so before anybody listens.
    frame.src = SHELL;
    return () => {
      over = true;
      window.clearTimeout(life);
      window.clearTimeout(start);
      window.clearInterval(watch);
      window.removeEventListener('message', onWindow);
      document.removeEventListener('visibilitychange', seenAgain);
      frame.removeEventListener('load', onLoad);
      port.current?.close();
      port.current = null;
    };
  }, [page, times]);

  return (
    <iframe
      className="fy-interactive-frame"
      data-ready={ready ? '' : undefined}
      ref={place}
      referrerPolicy="no-referrer"
      sandbox="allow-scripts"
      // A frame whose scheme is not its document's gets an opaque ground from the browser.
      style={{ colorScheme: paint.scheme, height: height ?? 160 }}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: what is in the frame is for the reader's hand
      tabIndex={0}
      title={title}
    />
  );
}

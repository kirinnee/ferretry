import { expect } from 'bun:test';
import { interact, mount, must, pressKey, unregisterDom } from '@ferretry/app/testing';
import { RemoteBrowserViewer } from '../../app/features/browser/remote-browser-viewer.tsx';
import type { BrowserSessionService } from '../../daemon/pages/service.ts';
import { KernelFrameClock } from '../../daemon/stream/frame-clock.ts';
import { heldViewerHost } from '../../daemon/stream/held-host.ts';
import { BrowserViewerStream } from '../../daemon/stream/viewer-stream.ts';
import { browserDaemon, socketClient } from './app/client.ts';
import { daemonSessionScope } from './app/scope.ts';
import { waitFor } from './wait-for.ts';
import { wallClock } from './wall-clock.ts';

/** Bun's own, taken before the walk's page puts its `Response` in the place of it: a server answers with no other. */
const Answer = globalThis.Response;

/** Two pages with a link between them; the second one takes the focus by itself and tells the site what is typed into it. */
export const wholeWaySite = (otherwise: string) => {
  const typed: string[] = [];
  const html = (body: string): Response =>
    new Answer(`<!doctype html><body style="margin:0">${body}</body>`, { headers: { 'content-type': 'text/html' } });
  return {
    typed,
    /** The answer to a request of the walk, and `otherwise` for any other. */
    answer: (request: Request): Response => {
      const { pathname, searchParams } = new URL(request.url);
      if (pathname === '/way') return html('<a href="/way-on" style="display:block;height:200px">on</a>');
      if (pathname === '/way-on')
        return html('<input autofocus oninput="fetch(\'/way-typed?text=\' + encodeURIComponent(this.value))">');
      if (pathname !== '/way-typed') return new Answer(otherwise);
      typed.push(searchParams.get('text') ?? '');
      return new Answer();
    },
  };
};

/**
 * THE NUMBER OF A PAGE'S DOCUMENT GOES THE WHOLE WAY: a person presses an ordinary link in the app, the real page opens in a real Chrome under
 * a real worker, its number comes back through the service, the check every screen passes, the stream and the app's own socket, and the next key
 * names it and arrives. Nothing on that way is a stand-in but the permission to look (always yes) and the wire, which hands over as it is.
 * A walk for a test that runs a browser already: a real Chrome test is the slowest kind.
 */
export async function numberGoesTheWholeWay(
  service: BrowserSessionService,
  origin: string,
  typed: readonly string[],
): Promise<void> {
  const ferret = 'whole-way';
  await service.openPage(ferret, 'way', { url: `${origin}way` });
  const sockets = socketClient();
  const daemon = browserDaemon(sockets.client);
  const status = await service.status(ferret);
  const viewport = must('viewport' in status ? status.viewport : undefined, 'the size of the page');
  const numbers: number[] = [];
  const seen: string[] = [];
  let pictures = 0;
  let shownSince = 0;
  const page = await mount(
    <RemoteBrowserViewer
      daemon={daemon}
      scope={daemonSessionScope(daemon, ferret)}
      status={status}
      interactive
      preloadFrame={async () => undefined}
      measureFrame={() => ({ left: 0, top: 0, width: viewport.width, height: viewport.height })}
      createObjectUrl={() => {
        pictures += 1;
        return `blob:${pictures}`;
      }}
      revokeObjectUrl={() => undefined}
    />,
  );
  /** Everything that touches the page goes one after another, each drawn before the next. */
  let drawn: Promise<void> = Promise.resolve();
  const next = (act: () => Promise<void>): Promise<void> => {
    drawn = drawn.then(act);
    return drawn;
  };
  /** What the daemon sends, and what the person sees after it. */
  const arrives = (frame: string | Uint8Array): void => {
    void next(async () => {
      if (typeof frame === 'string') {
        const { document: number } = JSON.parse(frame) as { document?: number };
        if (number !== undefined) {
          numbers.push(number);
          shownSince = pictures;
        }
      }
      await interact(() => sockets.daemon.frame(frame));
      const image = page.container.querySelector('img');
      if (image !== null) await interact(() => image.dispatchEvent(new Event('load')));
      seen.push(page.container.textContent ?? '');
    });
  };
  await next(() => interact(() => sockets.daemon.open()));
  const permitted = {
    act: async (_page: unknown, _kind: unknown, run: () => Promise<unknown>) => ({ ok: true, value: await run() }),
  };
  const stream = await BrowserViewerStream.connect(
    heldViewerHost(permitted as never, service, { caller: 'admin', mayType: true, isPerson: true }),
    ferret,
    { send: arrives, close: () => undefined },
    new KernelFrameClock(wallClock()),
  );
  let passed = 0;
  const pass = (): void => {
    for (const frame of sockets.sent.slice(passed)) stream.fromClient(frame);
    passed = sockets.sent.length;
  };
  const isShown = (documents: number): boolean =>
    numbers.length === documents && pictures > shownSince && page.container.querySelector('textarea') !== null;
  const shows = async (documents: number): Promise<void> => {
    try {
      await waitFor(() => isShown(documents), `page ${documents} to be shown, after its number`);
      await drawn;
    } catch (caught) {
      const state = { numbers, pictures, shownSince, seen: seen.slice(-4), sent: sockets.sent.length };
      throw new Error(`${String(caught)}; what was there: ${JSON.stringify(state)}`);
    }
  };
  try {
    arrives(JSON.stringify({ viewer: stream.viewerId }));
    await shows(1);

    const picture = must(page.container.querySelector('canvas'), 'the picture');
    picture.setPointerCapture = () => undefined;
    picture.hasPointerCapture = () => false;
    await next(() =>
      interact(() => {
        for (const type of ['pointerdown', 'pointerup'])
          picture.dispatchEvent(
            new PointerEvent(type, { bubbles: true, pointerId: 1, pointerType: 'mouse', clientX: 60, clientY: 60 }),
          );
        picture.focus();
      }),
    );
    pass();
    await shows(2);
    expect(numbers[1]).toBeGreaterThan(numbers[0] ?? 0);
    expect(seen.some(words => words.includes('A new page is opening…'))).toBe(true);
    expect(seen.filter(words => words.includes('The live picture stopped'))).toEqual([]);

    // The person pressed the link, so typing goes on by itself, and into the new page.
    const field = must(page.container.querySelector('textarea'), 'the field for the keys');
    expect(document.activeElement).toBe(field);
    await next(() => interact(() => pressKey(field, 'k', { code: 'KeyK' })));
    pass();
    expect(JSON.parse(String(sockets.sent.at(-1)))).toMatchObject({ type: 'keyDown', key: 'k', document: numbers[1] });
    await waitFor(() => typed.includes('k'), 'the key to arrive in the new page');
  } finally {
    stream.close();
    await drawn.catch(() => undefined);
    await page.unmount();
    await unregisterDom();
    await service.closePage(ferret, 'way');
  }
}

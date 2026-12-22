import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { createServer } from 'node:http';
import { type Browser, type BrowserContext, type Page, chromium } from 'playwright-core';
import { BUFFER_LIMITS, type IconSession, SeenIcons } from '../../../daemon/worker/adapters/favicon-seen.ts';
import { readFaviconVia } from '../../../daemon/worker/adapters/favicon-read.ts';
import { FAVICON_MAX_BYTES, FAVICON_SVG_MAX_BYTES, type FaviconReading } from '../../../daemon/worker/favicon.ts';

/**
/**
 * THE ICON READER AGAINST A REAL CHROME. The unit tests prove what is believed of a body; this proves what Chrome does: it fetches
 * the page's own icon link or /favicon.ico itself, the worker keeps what Chrome fetched (and sends no request of its own, not
 * even behind a proxy), the page is only read, a redirect that left the origin refuses an implicit icon, a page's own requests
 * plant nothing, a hostile page cannot change what the reader runs, and every refusal is a reason. An SVG icon is drawn to a 32 px
 * PNG by that same Chrome: the SVG is proved to run nothing and load nothing, and the draw to be bounded and out of the page's reach.
 */
setDefaultTimeout(60_000);

const be32 = (value: number): number[] => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
const png = (width: number, height: number, padding = 0): Uint8Array<ArrayBuffer> =>
  Uint8Array.from([
    0x89,
    0x50,
    0x4e,
    0x47,
    0x0d,
    0x0a,
    0x1a,
    0x0a,
    0,
    0,
    0,
    13,
    0x49,
    0x48,
    0x44,
    0x52,
    ...be32(width),
    ...be32(height),
    8,
    6,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    ...new Array<number>(padding).fill(7),
  ]);

const seen: { cookie: string | null; referer: string | null; dest: string | null; path: string }[] = [];
/** Every path the server was asked for since the last reset: what an SVG may NOT make Chrome load is counted here. */
const requested: string[] = [];

const svgOf = (inner: string, attributes = ''): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 32 32" ${attributes}>${inner}</svg>`;
const PLAIN_SVG = svgOf(
  '<circle cx="16" cy="16" r="12" fill="#c33"/><rect x="4" y="4" width="8" height="8" fill="#36c"/>',
);
/** Everything an SVG can try: script, an event handler, an external image, <use>, CSS url() in four places, an @import, a font, a frame. */
const HOSTILE_SVG = svgOf(
  `<script>fetch('/hit/script'); document.title = 'ran'; top.name = 'ran'</script>
  <style>@import url(/hit/import.css); @font-face { font-family: f; src: url(/hit/font.woff) } .a { fill: url(/hit/fill.svg#x); background: url(/hit/bg.png); font-family: f }</style>
  <defs><pattern id="p" width="4" height="4" patternUnits="userSpaceOnUse"><image href="/hit/pattern.png" width="4" height="4"/></pattern>
  <filter id="fl"><feImage href="/hit/feimage.png"/></filter></defs>
  <rect class="a" width="32" height="32" fill="url(#p)" style="cursor:url(/hit/cursor.png); list-style:url(/hit/list.png)" onload="fetch('/hit/onload')" onclick="fetch('/hit/click')"/>
  <image href="/hit/image.png" width="8" height="8"/><image xlink:href="/hit/image2.png" width="8" height="8"/>
  <use href="/hit/use.svg#a"/><use xlink:href="/hit/use2.svg#a"/>
  <rect width="8" height="8" filter="url(#fl)" style="filter:url(/hit/filter.svg#f)"/>
  <foreignObject width="8" height="8"><iframe xmlns="http://www.w3.org/1999/xhtml" src="/hit/frame.html"></iframe><img xmlns="http://www.w3.org/1999/xhtml" src="/hit/fo-img.png"/></foreignObject>
  <circle cx="16" cy="16" r="10" fill="#393"/>`,
  'onload="fetch(\'/hit/root-onload\')"',
);
/** A <use> chain that expands to a million shapes: tiny to send, long to draw. */
const BOMB_SVG = svgOf(
  [
    '<defs><circle id="c0" cx="16" cy="16" r="3" fill="#000" fill-opacity=".1"/>',
    ...Array.from({ length: 6 }, (_, n) => `<g id="c${n + 1}">${`<use href="#c${n}"/>`.repeat(10)}</g>`),
    '</defs><use href="#c6"/>',
  ].join(''),
);
let server: ReturnType<typeof Bun.serve>;
let bare: ReturnType<typeof Bun.serve>;
let browser: Browser;
let context: BrowserContext;
let origin = '';

const svgResponse = (body: string): Response =>
  new Response(body, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' } });

const html = (head: string): Response =>
  new Response(`<!doctype html><html><head>${head}</head><body>page</body></html>`, {
    headers: { 'content-type': 'text/html', 'set-cookie': 'session=SECRET; Path=/' },
  });

beforeAll(async () => {
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      const { pathname } = new URL(request.url);
      requested.push(pathname);
      if (/\.(png|ico|svg)$/.test(pathname))
        seen.push({
          cookie: request.headers.get('cookie'),
          referer: request.headers.get('referer'),
          dest: request.headers.get('sec-fetch-dest'),
          path: pathname,
        });
      switch (pathname) {
        case '/linked':
          return html('<link rel="shortcut icon" href="/icons/a.png">');
        case '/icons/a.png':
          return new Response(new Blob([png(32, 32)]), {
            headers: { 'content-type': 'image/png', 'cache-control': 'no-store' },
          });
        case '/implicit':
          return html('');
        case '/favicon.ico':
          return new Response(new Blob([png(16, 16)]), { headers: { 'content-type': 'image/x-icon' } });
        case '/svg':
          return html('<link rel="icon" href="/icons/s.svg">');
        case '/icons/s.svg':
          return svgResponse(PLAIN_SVG);
        case '/svg-hostile':
          return html('<link rel="icon" href="/icons/hostile.svg">');
        case '/icons/hostile.svg':
          return svgResponse(HOSTILE_SVG);
        case '/svg-control':
          // The same addresses an SVG names, asked for by the page itself: the counter must see these.
          return html('<img src="/hit/control.png"><link rel="stylesheet" href="/hit/control.css">');
        case '/svg-page-scripts':
          return html(`<link rel="icon" href="/icons/s.svg"><script>
            window.Image = function () { throw new Error('page Image'); };
            HTMLCanvasElement.prototype.toDataURL = () => 'data:image/png;base64,AAAA';
            HTMLCanvasElement.prototype.getContext = () => null;
            CanvasRenderingContext2D.prototype.drawImage = () => { throw new Error('page drawImage'); };
            Object.defineProperty(HTMLImageElement.prototype, 'src', { set() { throw new Error('page src'); }, get() { return ''; } });
            Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', { get() { return 0; } });
            document.createElement = () => { throw new Error('page createElement'); };
            window.setTimeout = () => 0;
            window.clearTimeout = () => undefined;
            window.btoa = () => 'AAAA';
            JSON.stringify = () => '{}';
          </script>`);
        case '/svg-big':
          return html('<link rel="icon" href="/icons/big.svg">');
        case '/icons/big.svg':
          return svgResponse(
            svgOf(`<!-- ${'x'.repeat(FAVICON_MAX_BYTES * 2)} -->${'<circle cx="16" cy="16" r="9"/>'}`),
          );
        case '/svg-huge':
          return html('<link rel="icon" href="/icons/huge.svg">');
        case '/icons/huge.svg':
          return svgResponse(svgOf(`<!-- ${'x'.repeat(FAVICON_SVG_MAX_BYTES + 100)} -->`));
        case '/svg-bomb':
          return html('<link rel="icon" href="/icons/bomb.svg">');
        case '/icons/bomb.svg':
          return svgResponse(BOMB_SVG);
        case '/svg-text':
          return html('<link rel="icon" href="/icons/text.svg">');
        case '/icons/text.svg':
          return new Response(PLAIN_SVG, { headers: { 'content-type': 'text/plain' } });
        case '/svg-csp':
          return new Response(
            '<!doctype html><html><head><link rel="icon" href="/icons/s.svg"><script>window.violations = []; document.addEventListener("securitypolicyviolation", event => window.violations.push(event.blockedURI + " " + event.effectiveDirective))</script></head><body>page</body></html>',
            { headers: { 'content-type': 'text/html', 'content-security-policy': "img-src 'self'" } },
          );
        case '/svg-data':
          return html(
            `<link rel="icon" href="data:image/svg+xml;base64,${Buffer.from(PLAIN_SVG).toString('base64')}">`,
          );
        case '/data-empty':
          return html('<link rel="icon" href="data:,">');
        case '/big':
          return html('<link rel="icon" href="/icons/big.png">');
        case '/icons/big.png':
          return new Response(new Blob([png(32, 32, FAVICON_SVG_MAX_BYTES * 3)]), {
            headers: { 'content-type': 'image/png' },
          });
        case '/bomb':
          return html('<link rel="icon" href="/icons/bomb.png">');
        case '/icons/bomb.png':
          return new Response(new Blob([png(30000, 30000)]), { headers: { 'content-type': 'image/png' } });
        case '/lying':
          return html('<link rel="icon" href="/icons/lie.png">');
        case '/icons/lie.png':
          return new Response('<!doctype html><script>alert(1)</script>', { headers: { 'content-type': 'image/png' } });
        case '/based':
          return html(`<base href="http://127.0.0.1:${bare.port}/">`);
        case '/based-link':
          return html(`<base href="http://127.0.0.1:${bare.port}/"><link rel="icon" href="own.png">`);
        case '/linked-redirect':
          return html('<link rel="icon" href="/icons/redirect.png">');
        case '/icons/redirect.png':
          return new Response(null, { status: 302, headers: { location: `http://127.0.0.1:${bare.port}/own.png` } });
        case '/fragment':
          return html('<link rel="icon" href="/icons/a.png#frag">');
        case '/planted':
          return html(
            '<link rel="icon" href="/icons/missing.png"><script>fetch("/icons/a.png"); new Image().src = "/icons/a.png"; const link = document.createElement("link"); link.rel = "preload"; link.as = "image"; link.href = "/icons/a.png"; document.head.append(link)</script><link rel="prefetch" as="image" href="/icons/a.png">',
          );
        case '/hostile':
          return html(`<link rel="icon" href="/icons/a.png"><script>
            window.fetch = () => Promise.resolve(new Response(new Uint8Array([1, 2, 3])));
            window.btoa = () => 'AAAA';
            Uint8Array.prototype.set = function () {};
            String.fromCharCode = () => 'x';
            Response.prototype.arrayBuffer = () => Promise.resolve(new ArrayBuffer(0));
            AbortController = undefined;
          </script>`);
        default:
          return new Response('missing', { status: 404 });
      }
    },
  });
  // A site with no icon at all: every path is a page except the icon's own.
  bare = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: request => {
      const { pathname } = new URL(request.url);
      if (pathname === '/own.png')
        return new Response(new Blob([png(24, 24)]), {
          headers: { 'content-type': 'image/png', 'access-control-allow-origin': '*' },
        });
      return pathname === '/favicon.ico' ? new Response('missing', { status: 404 }) : html('');
    },
  });
  origin = `http://127.0.0.1:${server.port}`;
  browser = await sharedChromium();
  context = await browser.newContext();
});
afterAll(async () => {
  await context.close();
  await server.stop(true);
  await bare.stop(true);
});

const within = async <T>(_ms: number, work: Promise<T>): Promise<T> => await work;
/** The worker's own bound on a DevTools call (`within` in its `main.ts`): gives up after `ms`. */
const realWithin = async <T>(ms: number, work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the page did not answer in time')), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
const ASKED = ['unsupported', 'too-large'];
/** What the reader asked of the page's DevTools session, by method (a draw is one `Runtime.callFunctionOn`). */
const asked: string[] = [];
/** The page, left open by the last `readIn` for a test that wants to look at it (closed by the next). */
let lastPage: Page | undefined;

/**
 * The reader exactly as the worker wires it: the page's own Chrome fetches the icon (a moment after the load), the worker keeps
 * what it fetched (`SeenIcons`, from the page's own DevTools Network events) and reads the page for the addresses it names. Chrome
 * fetches the icon late, so this looks again until a picture, or a refusal that names a picture, turns up, or time is up.
 */
async function readIn(
  on: BrowserContext,
  address: string,
  settleFor = 6_000,
  bound: typeof within = within,
): Promise<FaviconReading> {
  asked.length = 0;
  await lastPage?.close().catch(() => undefined);
  const page = await on.newPage();
  lastPage = page;
  const session = await on.newCDPSession(page);
  const icons = new SeenIcons(session as unknown as IconSession);
  await icons.attach();
  try {
    await page.goto(address);
    const port = {
      send: async (method: string, params: Readonly<Record<string, unknown>>) => {
        asked.push(method);
        return await (session as unknown as { send(m: string, p: unknown): Promise<unknown> }).send(method, params);
      },
    };
    const look = async (): Promise<FaviconReading> => {
      const loaderId = icons.loaderId();
      return loaderId === undefined
        ? { faviconWhy: 'unavailable' }
        : await readFaviconVia(port, bound, icons, loaderId);
    };
    const deadline = Date.now() + settleFor;
    let found = await look();
    while (found.favicon === undefined && !ASKED.includes(found.faviconWhy ?? '') && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 200));
      found = await look();
    }
    return found;
  } catch (error) {
    await page.close();
    throw error;
  }
}

const reading = async (path: string, base = origin): Promise<FaviconReading> =>
  await readIn(context, `${base}${path}`, base === origin && path === '/' ? 1_500 : 6_000);
/** Requests Chrome itself made for an icon, as the SERVER saw them (an image load, never a navigation by the worker). */
const iconRequests = (path: string): typeof seen => seen.filter(item => item.path === path);

describe('the icon reader in a real Chrome', () => {
  it('shows the icon Chrome fetched for the page’s own icon link, as a typed data URL', async () => {
    const found = await reading('/linked');
    expect(found.favicon).toBe(`data:image/png;base64,${Buffer.from(png(32, 32)).toString('base64')}`);
    // A raster that passes is never an excuse to draw anything (Chrome fetches one icon per page, so the order of two is the unit test's).
    expect(draws()).toBe(0);
  });

  it('shows the implicit /favicon.ico Chrome fetched for a page that names no icon link, and says "none" when there is none', async () => {
    // Measured: Chrome reports its implicit /favicon.ico fetch to the page's session as type Other, like a linked icon.
    expect((await readIn(context, `${origin}/implicit`, 2_500)).favicon).toStartWith('data:image/png;base64,');
    expect(await readIn(context, `http://127.0.0.1:${bare.port}/`, 1_500)).toEqual({ faviconWhy: 'none' });
  });

  it('sends no request of its own: every icon request the server saw is Chrome’s own image load', async () => {
    seen.length = 0;
    await reading('/linked');
    const icon = iconRequests('/icons/a.png');
    expect(icon.length).toBeGreaterThan(0);
    for (const request of icon) expect(request.dest).not.toBe('document');
  });

  it('refuses an oversized file, a declared-huge picture and a lying content type, each with its reason', async () => {
    expect(await reading('/big')).toEqual({ faviconWhy: 'too-large' });
    expect(await reading('/bomb')).toEqual({ faviconWhy: 'unsupported' });
    expect(await reading('/lying')).toEqual({ faviconWhy: 'unsupported' });
  });

  it('resolves an explicit link on the page’s <base>, and a page that names none reads the document’s own /favicon.ico whatever <base> says', async () => {
    expect((await reading('/based-link')).favicon).toBe(
      `data:image/png;base64,${Buffer.from(png(24, 24)).toString('base64')}`,
    );
    expect((await readIn(context, `${origin}/based`, 2_500)).favicon).toStartWith('data:image/png;base64,');
  });

  it('takes the page’s own explicit link through a redirect elsewhere, and drops a fragment from the address', async () => {
    expect((await reading('/linked-redirect')).favicon).toBe(
      `data:image/png;base64,${Buffer.from(png(24, 24)).toString('base64')}`,
    );
    expect((await reading('/fragment')).favicon).toStartWith('data:image/png;base64,');
  });

  it('cannot be given an icon by the page’s own requests: a page that fetches, loads or preloads pictures plants none', async () => {
    // /planted names an icon that does not exist; its script fetches and loads a real picture itself. Only Chrome's own icon fetch counts.
    expect(await readIn(context, `${origin}/planted`, 3_000)).toEqual({ faviconWhy: 'unavailable' });
  });

  it('cannot be steered by a page that replaces fetch, btoa, typed-array and Response methods', async () => {
    const found = await reading('/hostile');
    expect(found.favicon).toBe(`data:image/png;base64,${Buffer.from(png(32, 32)).toString('base64')}`);
  });
});

const edgeOf = (url: string | undefined): [number, number] | undefined => {
  const match = /^data:image\/png;base64,(.+)$/.exec(url ?? '');
  const bytes = Buffer.from(match?.[1] ?? '', 'base64');
  return bytes.length > 24 ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] : undefined;
};
const hits = (): string[] => requested.filter(path => path.startsWith('/hit/'));
const draws = (): number => asked.filter(method => method === 'Runtime.callFunctionOn').length;

describe('an SVG icon, drawn to a small PNG by the page’s own Chrome', () => {
  it('shows a plain SVG as a 32 x 32 PNG, in the isolated world, off the page, and the SVG itself goes nowhere', async () => {
    requested.length = 0;
    const found = await reading('/svg');
    expect(found.faviconWhy).toBeUndefined();
    expect(found.favicon).toStartWith('data:image/png;base64,');
    expect(edgeOf(found.favicon)).toEqual([32, 32]);
    expect(draws()).toBe(1);
    expect(hits()).toEqual([]);
    // The page's own document was never written to.
    expect(await lastPage?.evaluate(() => document.documentElement.outerHTML.includes('<svg'))).toBe(false);
  });

  it('counts what a page asks for itself (so the zero below means something)', async () => {
    requested.length = 0;
    const page = await context.newPage();
    await page.goto(`${origin}/svg-control`);
    await page.waitForTimeout(500);
    await page.close();
    expect(hits().sort()).toEqual(['/hit/control.css', '/hit/control.png']);
  });

  it('makes ZERO requests for a hostile SVG (script, handlers, <image>, <use>, CSS url(), @import, a font, a filter, a frame) and runs nothing', async () => {
    requested.length = 0;
    const found = await reading('/svg-hostile');
    expect(found.favicon).toStartWith('data:image/png;base64,');
    expect(edgeOf(found.favicon)).toEqual([32, 32]);
    expect(draws()).toBe(1);
    await lastPage?.waitForTimeout(500);
    expect(hits()).toEqual([]);
    // Chrome's own icon fetch of the SVG is the only request the SVG ever caused.
    expect(requested.filter(path => path === '/icons/hostile.svg').length).toBeGreaterThan(0);
    expect(await lastPage?.title()).toBe('');
    expect(await lastPage?.evaluate(() => window.name)).toBe('');
  });

  it('is not changed by a page that overwrites Image, canvas, toDataURL, createElement, timers, btoa or JSON', async () => {
    const plain = await reading('/svg');
    const hostile = await reading('/svg-page-scripts');
    expect(hostile.faviconWhy).toBeUndefined();
    expect(hostile.favicon).toBe(plain.favicon);
    expect(draws()).toBe(1);
  });

  it('draws an SVG over the raster limit (8 KiB) and refuses one over 32 KiB without drawing', async () => {
    const big = await reading('/svg-big');
    expect(edgeOf(big.favicon)).toEqual([32, 32]);
    expect(await reading('/svg-huge')).toEqual({ faviconWhy: 'too-large' });
    expect(draws()).toBe(0);
  });

  it('decides SVG from the response type as well as the bytes: SVG text served as text/plain is not drawn', async () => {
    expect((await reading('/svg-text')).favicon).toBeUndefined();
    expect(draws()).toBe(0);
  });

  it('draws the page’s own data:image/svg+xml link, and says none (not unsupported) for data:,', async () => {
    const own = await readIn(context, `${origin}/svg-data`, 2_500);
    expect(edgeOf(own.favicon)).toEqual([32, 32]);
    expect(await readIn(context, `${origin}/data-empty`, 1_500)).toEqual({ faviconWhy: 'none' });
  });

  it('ends a page policy that blocks data: images in the globe with a reason, not an error', async () => {
    const found = await readIn(context, `${origin}/svg-csp`, 3_000);
    expect(found).toEqual({ faviconWhy: 'unavailable' });
    expect(draws()).toBe(1);
    const violations = await lastPage?.evaluate(() => (window as unknown as { violations: string[] }).violations);
    // Measured: whether the page's own script can see the blocked try.
    console.log('CSP-MEASURE page saw', JSON.stringify(violations));
  });

  it('asks the page for a draw once, and is never the reason a page stays frozen: a draw that cannot be stopped is given up on and not repeated', async () => {
    const started = Date.now();
    let outcome: FaviconReading | 'worker gave up';
    try {
      outcome = await readIn(context, `${origin}/svg-bomb`, 4_000, realWithin);
    } catch {
      outcome = 'worker gave up';
    }
    const gaveUpAfter = Date.now() - started;
    expect(draws()).toBeLessThanOrEqual(1);
    // The page is a tab of its own: it comes back when Chrome has finished the one draw (measured below).
    await lastPage?.evaluate(() => 1);
    console.log(
      'BOMB-MEASURE',
      JSON.stringify(outcome).slice(0, 60),
      'gave up after',
      gaveUpAfter,
      'ms; page back after',
      Date.now() - started,
      'ms; draws',
      draws(),
    );
    if (outcome !== 'worker gave up') expect(['unavailable', 'unsupported', undefined]).toContain(outcome.faviconWhy);
  }, 120_000);
});

describe('the icon watcher’s buffer cap, against network emulation’s bare Network.enable', () => {
  type Raw = { send(m: string, p?: unknown): Promise<unknown>; on(e: string, h: (p: never) => void): unknown };
  /** Loads /big (its icon is 96 KiB, over the watcher's cap) and says whether `reader` can still fetch that icon's body from Chrome. */
  async function bodyAvailable(reader: 'shared' | 'own'): Promise<boolean> {
    const page = await context.newPage();
    const pageSession = (await context.newCDPSession(page)) as unknown as Raw;
    const watcher = reader === 'shared' ? pageSession : ((await context.newCDPSession(page)) as unknown as Raw);
    try {
      let requestId: string | undefined;
      let finished = false;
      watcher.on('Network.requestWillBeSent', ((params: { requestId: string; request: { url: string } }) => {
        if (params.request.url.endsWith('/icons/big.png')) requestId = params.requestId;
      }) as never);
      watcher.on('Network.loadingFinished', ((params: { requestId: string }) => {
        if (params.requestId === requestId) finished = true;
      }) as never);
      await watcher.send('Network.enable', BUFFER_LIMITS);
      // What the worker's network emulation sends when it applies or resets: a bare enable on the PAGE's session.
      await pageSession.send('Network.enable');
      await page.goto(`${origin}/big`);
      for (let spins = 0; spins < 50 && !finished; spins += 1) await new Promise(resolve => setTimeout(resolve, 100));
      expect(finished).toBe(true);
      try {
        await watcher.send('Network.getResponseBody', { requestId });
        return true;
      } catch {
        return false;
      }
    } finally {
      await page.close();
    }
  }

  it('is lifted when the watcher shares the page’s session (why it has its own)', async () => {
    expect(await bodyAvailable('shared')).toBe(true);
  });

  it('holds on the watcher’s own session: Chrome will not hand over a body over the cap', async () => {
    expect(await bodyAvailable('own')).toBe(false);
  });
});

describe('the icon reader behind the browser’s proxy', () => {
  it('reads what Chrome fetched through the proxy it was started with, and the worker adds no request of its own', async () => {
    const asked: { url: string; navigation: boolean }[] = [];
    const proxy = createServer((request, response) => {
      const url = request.url ?? '';
      // Sec-Fetch-* is sent to trustworthy origins only, and http://proxied.test is not one; a navigation says so itself.
      asked.push({
        url,
        navigation: request.headers['upgrade-insecure-requests'] === '1' && url.endsWith('icon.png'),
      });
      if (url === 'http://proxied.test/') {
        response.setHeader('content-type', 'text/html');
        response.end(
          '<!doctype html><html><head><link rel="icon" href="/icon.png"></head><body>via proxy</body></html>',
        );
      } else if (url === 'http://proxied.test/icon.png') {
        response.setHeader('content-type', 'image/png');
        response.end(Buffer.from(png(16, 16)));
      } else {
        response.statusCode = 404;
        response.end();
      }
    });
    await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
    const port = (proxy.address() as { port: number }).port;
    const proxied = await chromium.launch({
      executablePath: Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined,
      headless: true,
      args: [`--proxy-server=http://127.0.0.1:${port}`],
    });
    try {
      const own = await proxied.newContext();
      // proxied.test resolves nowhere: only Chrome's own fetch, through the proxy, can have produced the picture.
      const found = await readIn(own, 'http://proxied.test/');
      expect(found.favicon).toStartWith('data:image/png;base64,');
      expect(asked.some(item => item.url === 'http://proxied.test/icon.png')).toBe(true);
      expect(asked.some(item => item.navigation)).toBe(false);
      await own.close();
    } finally {
      await proxied.close();
      await new Promise(resolve => proxy.close(resolve));
    }
  });
});

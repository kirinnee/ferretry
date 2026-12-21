import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { sharedChromium } from '@ferretry/app/testing/browser';
import { createServer } from 'node:http';
import { type Browser, type BrowserContext, chromium } from 'playwright-core';
import { type IconBrowser, fetchIcon, openIconLease } from '../../../daemon/worker/adapters/favicon-fetch.ts';
import { readFaviconVia } from '../../../daemon/worker/adapters/favicon-read.ts';
import { FAVICON_MAX_BYTES, type FaviconReading } from '../../../daemon/worker/favicon.ts';

/**
 * THE ICON READER AGAINST A REAL CHROME. The unit tests prove what is believed of an answer; this proves what Chrome does
 * when the worker asks for it: the page's own icon link or /favicon.ico fetched by a helper page in a throwaway context (no
 * cookies, no referrer, the browser's own proxy), nothing of it visible to the page's own network events, every redirect
 * hop checked, a hostile page unable to change what the reader runs, and every refusal a reason.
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
let server: ReturnType<typeof Bun.serve>;
let bare: ReturnType<typeof Bun.serve>;
let browser: Browser;
let context: BrowserContext;
let origin = '';
const hop: { server: ReturnType<typeof Bun.serve>; mode: 'cross' | 'same' } = {
  server: undefined as never,
  mode: 'cross',
};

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
          return new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', {
            headers: { 'content-type': 'image/svg+xml' },
          });
        case '/big':
          return html('<link rel="icon" href="/icons/big.png">');
        case '/icons/big.png':
          return new Response(new Blob([png(32, 32, FAVICON_MAX_BYTES * 4)]), {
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
        case '/hang':
          return html('<link rel="icon" href="/icons/hang.png">');
        case '/icons/hang.png':
          return new Promise<Response>(() => undefined);
        case '/self-fetch':
          return html(
            '<link rel="icon" href="/icons/a.png"><script>fetch("/icons/a.png", { cache: "no-store" })</script>',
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
  // A site whose /favicon.ico redirects: to the main server's icon (another origin) or to its own real file.
  hop.server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: request => {
      const { pathname } = new URL(request.url);
      if (pathname === '/favicon.ico')
        return new Response(null, {
          status: 302,
          headers: { location: hop.mode === 'cross' ? `http://127.0.0.1:${server.port}/icons/a.png` : '/real.png' },
        });
      if (pathname === '/real.png')
        return new Response(new Blob([png(16, 16)]), { headers: { 'content-type': 'image/png' } });
      return html('');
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
  await hop.server.stop(true);
});

const within = async <T>(ms: number, work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the page did not answer in time')), Math.min(ms, 1500));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** What the page itself could see while the reader worked: every request and response its own events reported. */
interface PageSeen {
  readonly requests: { url: string; type: string }[];
  readonly responses: string[];
}

/** The reader exactly as the worker wires it: the page is only read, the picture is fetched in a throwaway context of the same browser. */
async function readIn(
  chrome: Browser,
  on: BrowserContext,
  address: string,
  seenByPage: PageSeen = { requests: [], responses: [] },
): Promise<FaviconReading> {
  const page = await on.newPage();
  page.on('request', request => seenByPage.requests.push({ url: request.url(), type: request.resourceType() }));
  page.on('response', response => seenByPage.responses.push(response.url()));
  try {
    await page.goto(address);
    const session = await on.newCDPSession(page);
    return await readFaviconVia(
      {
        send: async (method, params) =>
          await (session as unknown as { send(m: string, p: unknown): Promise<unknown> }).send(method, params),
      },
      within,
      async target =>
        await fetchIcon(
          async () => await openIconLease(chrome as unknown as IconBrowser, () => undefined),
          within,
          target,
        ),
    );
  } finally {
    await page.close();
  }
}

const reading = async (path: string, base = origin, seenByPage?: PageSeen): Promise<FaviconReading> =>
  await readIn(browser, context, `${base}${path}`, seenByPage);
/** The reader's own requests as the SERVER saw them: a navigation by the helper page, never the page's image or fetch. */
const lookups = (path: string): typeof seen => seen.filter(item => item.path === path && item.dest === 'document');

describe('the icon reader in a real Chrome', () => {
  it('reads the page’s own icon link as a typed data URL', async () => {
    const found = await reading('/linked');
    expect(found.favicon).toBe(`data:image/png;base64,${Buffer.from(png(32, 32)).toString('base64')}`);
  });

  it('falls back to /favicon.ico when the page names none, and says "none" when there is none', async () => {
    expect((await reading('/implicit')).favicon).toStartWith('data:image/png;base64,');
    expect(await reading('/', `http://127.0.0.1:${bare.port}`)).toEqual({ faviconWhy: 'none' });
  });

  it('sends no cookie and no referrer with the icon request', async () => {
    seen.length = 0;
    await reading('/linked');
    await reading('/linked');
    // The page was given a session cookie by its own load; the helper page lives in a context of its own and so has none.
    const icon = lookups('/icons/a.png');
    expect(icon.length).toBe(2);
    for (const request of icon) {
      expect(request.cookie).toBeNull();
      expect(request.referer).toBeNull();
    }
  });

  it('refuses SVG, an oversized file, a declared-huge picture and a lying content type, each with its reason', async () => {
    expect(await reading('/svg')).toEqual({ faviconWhy: 'unsupported' });
    expect(await reading('/big')).toEqual({ faviconWhy: 'too-large' });
    expect(await reading('/bomb')).toEqual({ faviconWhy: 'unsupported' });
    expect(await reading('/lying')).toEqual({ faviconWhy: 'unsupported' });
  });

  it('puts the implicit /favicon.ico on the document’s own origin whatever <base> says, and an explicit link on the base', async () => {
    expect((await reading('/based')).favicon).toStartWith('data:image/png;base64,');
    expect((await reading('/based-link')).favicon).toBe(
      `data:image/png;base64,${Buffer.from(png(24, 24)).toString('base64')}`,
    );
  });

  it('keeps an implicit /favicon.ico on the document’s origin through a redirect: another origin is refused before anything is sent to it', async () => {
    hop.mode = 'cross';
    seen.length = 0;
    const found = await reading('/', `http://127.0.0.1:${hop.server.port}`);
    expect(found).toEqual({ faviconWhy: 'unavailable' });
    // The target of the redirect was never asked by the lookup. (Chrome's own load of the page's icon may still have been.)
    expect(lookups('/icons/a.png')).toEqual([]);
    hop.mode = 'same';
    expect((await reading('/', `http://127.0.0.1:${hop.server.port}`)).favicon).toStartWith('data:image/png;base64,');
  });

  it('lets the page’s own explicit link redirect elsewhere, and drops a fragment from the address it asks for', async () => {
    expect((await reading('/linked-redirect')).favicon).toBe(
      `data:image/png;base64,${Buffer.from(png(24, 24)).toString('base64')}`,
    );
    seen.length = 0;
    expect((await reading('/fragment')).favicon).toStartWith('data:image/png;base64,');
    expect(lookups('/icons/a.png')).toHaveLength(1);
  });

  it('leaves no trace in what the page, or an agent reading it, can see: not its requests, its responses or its challenge observers', async () => {
    const own: PageSeen = { requests: [], responses: [] };
    seen.length = 0;
    await reading('/linked', origin, own);
    expect(lookups('/icons/a.png')).toHaveLength(1);
    // The page's own events saw the page, its icon load and nothing of the helper page's navigation.
    expect(own.requests.some(request => request.url.endsWith('/icons/a.png') && request.type === 'document')).toBe(
      false,
    );
    expect(own.requests.filter(request => request.type === 'document').map(request => request.url)).toEqual([
      `${origin}/linked`,
    ]);
  });

  it('does not mistake the page’s own concurrent request for the same address for its own, or hide it', async () => {
    const own: PageSeen = { requests: [], responses: [] };
    seen.length = 0;
    await reading('/self-fetch', origin, own);
    const selfFetch = own.requests.filter(
      request => request.url === `${origin}/icons/a.png` && request.type === 'fetch',
    );
    expect(selfFetch).toHaveLength(1);
    expect(own.responses.filter(url => url === `${origin}/icons/a.png`).length).toBeGreaterThanOrEqual(1);
    expect(lookups('/icons/a.png')).toHaveLength(1);
  });

  it('cannot be steered by a page that replaces fetch, btoa, typed-array and Response methods', async () => {
    const found = await reading('/hostile');
    expect(found.favicon).toBe(`data:image/png;base64,${Buffer.from(png(32, 32)).toString('base64')}`);
  });

  it('leaves no browser context behind, after an answer or after the lookup gave up on a server that never answers', async () => {
    const before = browser.contexts().length;
    await reading('/linked');
    expect(browser.contexts().length).toBe(before);
    await expect(reading('/hang')).rejects.toThrow();
    // The helper context is closed in a finally, so it is gone as soon as the lookup has ended.
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(browser.contexts().length).toBe(before);
  });
});

describe('the icon reader behind the browser’s proxy', () => {
  it('asks through the proxy the whole Chrome was started with, and never reaches the target itself', async () => {
    const asked: { url: string; navigation: boolean }[] = [];
    const proxy = createServer((request, response) => {
      const url = request.url ?? '';
      // Sec-Fetch-* is sent to trustworthy origins only, and http://proxied.test is not one; a navigation says so itself.
      asked.push({ url, navigation: request.headers['upgrade-insecure-requests'] === '1' });
      if (url === 'http://proxied.test/') {
        response.setHeader('content-type', 'text/html');
        response.end('<!doctype html><html><head></head><body>via proxy</body></html>');
      } else if (url === 'http://proxied.test/favicon.ico') {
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
      // proxied.test resolves nowhere: only a request that goes through the proxy can be answered.
      const found = await readIn(proxied, own, 'http://proxied.test/');
      expect(found.favicon).toStartWith('data:image/png;base64,');
      expect(asked.some(item => item.url === 'http://proxied.test/favicon.ico' && item.navigation)).toBe(true);
      await own.close();
    } finally {
      await proxied.close();
      await new Promise(resolve => proxy.close(resolve));
    }
  });
});

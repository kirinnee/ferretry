import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser, BrowserContext } from 'playwright-core';
import { readFaviconVia } from '../../../daemon/worker/adapters/favicon-read.ts';
import { LookupRequests } from '../../../daemon/worker/adapters/lookup-requests.ts';
import { FAVICON_MAX_BYTES, type FaviconReading } from '../../../daemon/worker/favicon.ts';

/**
 * THE ICON READER AGAINST A REAL CHROME. The unit tests prove what is believed of an answer; this proves what Chrome does
 * when the worker asks for it: the page's own icon link or /favicon.ico, no cookies and no referrer on the request, a
 * hostile page unable to change what the reader runs, and every refusal a reason.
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
  origin = `http://127.0.0.1:${server.port}`;
  browser = await sharedChromium();
  context = await browser.newContext();
});
afterAll(async () => {
  await context.close();
  await server.stop(true);
  await bare.stop(true);
});

async function reading(path: string, base = origin, claimed: string[] = []): Promise<FaviconReading> {
  const page = await context.newPage();
  const lookups = new LookupRequests();
  page.on('request', request => {
    if (lookups.claims(page, request)) claimed.push(request.url());
  });
  try {
    await page.goto(`${base}${path}`);
    const session = await context.newCDPSession(page);
    return await readFaviconVia(
      {
        send: async (method, params) =>
          await (session as unknown as { send(m: string, p: unknown): Promise<unknown> }).send(method, params),
      },
      async (_ms, work) => await work,
      { expect: url => lookups.expect(page, url), done: () => lookups.done(page) },
    );
  } finally {
    await page.close();
  }
}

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
    // Chrome fetches a page's icon link itself (with the page's cookies); the reader's own request is the one with no
    // image destination, and that is the one that must carry nothing. The icon is served no-store, so the reader must ask.
    const icon = seen.filter(item => item.path === '/icons/a.png' && item.dest === 'empty');
    expect(icon.length).toBeGreaterThan(0);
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
    // /based declares another site's origin as its base and names no icon: the lookup stays on the document's own origin, where
    // /favicon.ico is a PNG. (The other site has no /favicon.ico, so a lookup that followed the base would answer "none".)
    expect((await reading('/based')).favicon).toStartWith('data:image/png;base64,');
    // An explicit relative link is the page's own rule: it resolves on the base, where own.png is served with CORS.
    expect((await reading('/based-link')).favicon).toBe(
      `data:image/png;base64,${Buffer.from(png(24, 24)).toString('base64')}`,
    );
  });

  it('names the reader’s own request, and only that one, for the worker to keep out of the page’s network record', async () => {
    const claimed: string[] = [];
    await reading('/linked', origin, claimed);
    // Chrome loads the icon link itself and the page may load it too: those are the page's. The reader's is claimed once.
    expect(claimed).toEqual([`${origin}/icons/a.png`]);
    const own: string[] = [];
    await reading('/self-fetch', origin, own);
    expect(own).toEqual([`${origin}/icons/a.png`]);
  });

  it('cannot be steered by a page that replaces fetch, btoa, typed-array and Response methods', async () => {
    const found = await reading('/hostile');
    expect(found.favicon).toBe(`data:image/png;base64,${Buffer.from(png(32, 32)).toString('base64')}`);
  });
});

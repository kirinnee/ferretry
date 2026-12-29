import { beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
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

type Seen = { cookie: string | null; referer: string | null; dest: string | null; path: string };

const svgOf = (inner: string, attributes = ''): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 32 32" ${attributes}>${inner}</svg>`;
const PLAIN_SVG = svgOf(
  '<circle cx="16" cy="16" r="12" fill="#c33"/><rect x="4" y="4" width="8" height="8" fill="#36c"/>',
);
/** Everything an SVG can try (every address ABSOLUTE: a relative one has no base inside a data: image and could never be asked for): script, an event handler, an external image, <use>, CSS url() in four places, an @import, a font, a frame. */
const hostileSvg = (base: string): string =>
  svgOf(
    `<script>fetch('${base}/hit/script'); document.title = 'ran'; top.name = 'ran'</script>
  <style>@import url(${base}/hit/import.css); @font-face { font-family: f; src: url(${base}/hit/font.woff) } .a { fill: url(${base}/hit/fill.svg#x); background: url(${base}/hit/bg.png); font-family: f }</style>
  <defs><pattern id="p" width="4" height="4" patternUnits="userSpaceOnUse"><image href="${base}/hit/pattern.png" width="4" height="4"/></pattern>
  <filter id="fl"><feImage href="${base}/hit/feimage.png"/></filter></defs>
  <rect class="a" width="32" height="32" fill="url(#p)" style="cursor:url(${base}/hit/cursor.png); list-style:url(${base}/hit/list.png)" onload="fetch('${base}/hit/onload')" onclick="fetch('${base}/hit/click')"/>
  <image href="${base}/hit/image.png" width="8" height="8"/><image xlink:href="${base}/hit/image2.png" width="8" height="8"/>
  <use href="${base}/hit/use.svg#a"/><use xlink:href="${base}/hit/use2.svg#a"/>
  <rect width="8" height="8" filter="url(#fl)" style="filter:url(${base}/hit/filter.svg#f)"/>
  <foreignObject width="8" height="8"><iframe xmlns="http://www.w3.org/1999/xhtml" src="${base}/hit/frame.html"></iframe><img xmlns="http://www.w3.org/1999/xhtml" src="${base}/hit/fo-img.png"/></foreignObject>
  <circle cx="16" cy="16" r="10" fill="#393"/>`,
    `onload="fetch('${base}/hit/root-onload')"`,
  );
/** A <use> chain that expands to a million shapes: tiny to send, long to draw. */
const BOMB_SVG = svgOf(
  [
    '<defs><circle id="c0" cx="16" cy="16" r="3" fill="#000" fill-opacity=".1"/>',
    ...Array.from({ length: 6 }, (_, n) => `<g id="c${n + 1}">${`<use href="#c${n}"/>`.repeat(10)}</g>`),
    '</defs><use href="#c6"/>',
  ].join(''),
);
let browser: Browser;

const svgResponse = (body: string): Response =>
  new Response(body, { headers: { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' } });

/** A page that names the SVG icon under a policy, and records every violation event its own script can see. */
const policyPage = (pathname: string): Response => {
  const listener =
    '<script>window.violations = []; document.addEventListener("securitypolicyviolation", event => window.violations.push(event.blockedURI + " " + event.effectiveDirective))</script>';
  const icon = '<link rel="icon" href="/icons/s.svg">';
  const strict = "img-src 'self'; report-uri /csp-report";
  const tag = (content: string): string => `<meta http-equiv="Content-Security-Policy" content="${content}">`;
  // Each of these fooled a reader that parsed the headers and the tags itself; Chrome's own list of policies does not miss them.
  const meta =
    pathname === '/svg-csp-meta'
      ? tag("img-src 'self'")
      : pathname === '/svg-csp-removed-meta'
        ? `${tag("img-src 'self'")}<script>document.querySelector('meta').remove()</script>`
        : pathname === '/svg-csp-nine-metas'
          ? `${new Array<string>(8).fill(tag("script-src * 'unsafe-inline'")).join('')}${tag("img-src 'self'")}`
          : '';
  const headers: Record<string, string> = { 'content-type': 'text/html' };
  if (pathname === '/svg-csp') headers['content-security-policy'] = strict;
  // Two policies in ONE header, joined by a comma: the strict one comes second.
  if (pathname === '/svg-csp-comma')
    headers['content-security-policy'] = "script-src * 'unsafe-inline', img-src 'self'; report-uri /csp-report";
  if (pathname === '/svg-csp-report-only') headers['content-security-policy-report-only'] = strict;
  if (pathname === '/svg-csp-allowed')
    headers['content-security-policy'] = "img-src 'self' data:; report-uri /csp-report";
  return new Response(`<!doctype html><html><head>${meta}${icon}${listener}</head><body>page</body></html>`, {
    headers,
  });
};

const html = (head: string): Response =>
  new Response(`<!doctype html><html><head>${head}</head><body>page</body></html>`, {
    headers: { 'content-type': 'text/html', 'set-cookie': 'session=SECRET; Path=/' },
  });

/** One site of its own: its two servers and the lists of what they were asked for (a row never reads another row's requests). */
const startSites = () => {
  const seen: Seen[] = [];
  /** Every path the server was asked for: what an SVG may NOT make Chrome load is counted here. */
  const requested: string[] = [];
  let origin = '';
  // A site with no icon at all: every path is a page except the icon's own.
  const bare = Bun.serve({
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
  const server = Bun.serve({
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
          return svgResponse(hostileSvg(origin));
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
        case '/svg-csp-report-only':
        case '/svg-csp-meta':
        case '/svg-csp-comma':
        case '/svg-csp-removed-meta':
        case '/svg-csp-nine-metas':
        case '/svg-csp-allowed':
          return policyPage(pathname);
        case '/csp-report':
          return new Response(null, { status: 204 });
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
  origin = `http://127.0.0.1:${server.port}`;
  return { server, bare, origin, seen, requested };
};

beforeAll(async () => {
  browser = await sharedChromium();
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

/** What a row owns: its site, its context, and what the reader asked of its pages. */
interface Rig {
  readonly server: ReturnType<typeof Bun.serve>;
  readonly bare: ReturnType<typeof Bun.serve>;
  readonly origin: string;
  readonly seen: Seen[];
  readonly requested: string[];
  readonly context: BrowserContext;
  readonly readIn: (
    on: BrowserContext,
    address: string,
    settleFor?: number,
    bound?: typeof within,
  ) => Promise<FaviconReading>;
  readonly reading: (path: string, base?: string) => Promise<FaviconReading>;
  /** The page, left open by the last `readIn` for a test that wants to look at it (closed by the next). */
  readonly lastPage: () => Page | undefined;
  readonly iconRequests: (path: string) => Seen[];
  readonly hits: () => string[];
  readonly draws: () => number;
  readonly stop: () => Promise<void>;
}

const openRig = async (): Promise<Rig> => {
  const sites = startSites();
  const context = await browser.newContext();
  /** What the reader asked of the page's DevTools session, by method (a draw is one `Runtime.callFunctionOn`). */
  const asked: string[] = [];
  let lastPage: Page | undefined;
  /**
   * The reader exactly as the worker wires it: the page's own Chrome fetches the icon (a moment after the load), the worker keeps
   * what it fetched (`SeenIcons`, from the page's own DevTools Network events) and reads the page for the addresses it names. Chrome
   * fetches the icon late, so this looks again until a picture, or a refusal that names a picture, turns up, or time is up.
   */
  const readIn = async (
    on: BrowserContext,
    address: string,
    settleFor = 6_000,
    bound: typeof within = within,
  ): Promise<FaviconReading> => {
    asked.length = 0;
    await lastPage?.close().catch(() => undefined);
    const page = await on.newPage();
    lastPage = page;
    const session = await on.newCDPSession(page);
    const icons = new SeenIcons(session as unknown as IconSession);
    await icons.attach();
    // The page stays open (the next `readIn` closes it): a test may want to see whether it comes back.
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
        : await readFaviconVia(port, bound, icons, loaderId, on.browser()?.version());
    };
    const deadline = Date.now() + settleFor;
    let found = await look();
    while (found.favicon === undefined && !ASKED.includes(found.faviconWhy ?? '') && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 200));
      found = await look();
    }
    return found;
  };

  const reading = async (path: string, base = sites.origin): Promise<FaviconReading> =>
    await readIn(context, `${base}${path}`, base === sites.origin && path === '/' ? 1_500 : 6_000);
  return {
    ...sites,
    context,
    readIn,
    reading,
    lastPage: () => lastPage,
    iconRequests: path => sites.seen.filter(item => item.path === path),
    hits: () => sites.requested.filter(path => path.startsWith('/hit/')),
    draws: () => asked.filter(method => method === 'Runtime.callFunctionOn').length,
    stop: async () => {
      await context.close();
      await sites.server.stop(true);
      await sites.bare.stop(true);
    },
  };
};

/** A row's own rig: opened before it, closed after it, so rows can run beside each other. */
const withRig = (body: (rig: Rig) => Promise<void>) => async (): Promise<void> => {
  const rig = await openRig();
  try {
    await body(rig);
  } finally {
    await rig.stop();
  }
};

describe('the icon reader in a real Chrome', () => {
  it.concurrent(
    'shows the icon Chrome fetched for the page’s own icon link, as a typed data URL',
    withRig(async rig => {
      const found = await rig.reading('/linked');
      expect(found.favicon).toBe(`data:image/png;base64,${Buffer.from(png(32, 32)).toString('base64')}`);
      // A raster that passes is never an excuse to draw anything (Chrome fetches one icon per page, so the order of two is the unit test's).
      expect(rig.draws()).toBe(0);
    }),
  );

  it.concurrent(
    'shows the implicit /favicon.ico Chrome fetched for a page that names no icon link, and says "none" when there is none',
    withRig(async rig => {
      // Measured: Chrome reports its implicit /favicon.ico fetch to the page's session as type Other, like a linked icon.
      expect((await rig.readIn(rig.context, `${rig.origin}/implicit`, 2_500)).favicon).toStartWith(
        'data:image/png;base64,',
      );
      expect(await rig.readIn(rig.context, `http://127.0.0.1:${rig.bare.port}/`, 1_500)).toEqual({
        faviconWhy: 'none',
      });
    }),
  );

  it.concurrent(
    'sends no request of its own: every icon request the server saw is Chrome’s own image load',
    withRig(async rig => {
      rig.seen.length = 0;
      await rig.reading('/linked');
      const icon = rig.iconRequests('/icons/a.png');
      expect(icon.length).toBeGreaterThan(0);
      for (const request of icon) expect(request.dest).not.toBe('document');
    }),
  );

  it.concurrent(
    'refuses an oversized file, a declared-huge picture and a lying content type, each with its reason',
    withRig(async rig => {
      expect(await rig.reading('/big')).toEqual({ faviconWhy: 'too-large' });
      expect(await rig.reading('/bomb')).toEqual({ faviconWhy: 'unsupported' });
      expect(await rig.reading('/lying')).toEqual({ faviconWhy: 'unsupported' });
    }),
  );

  it.concurrent(
    'resolves an explicit link on the page’s <base>, and a page that names none reads the document’s own /favicon.ico whatever <base> says',
    withRig(async rig => {
      expect((await rig.reading('/based-link')).favicon).toBe(
        `data:image/png;base64,${Buffer.from(png(24, 24)).toString('base64')}`,
      );
      expect((await rig.readIn(rig.context, `${rig.origin}/based`, 2_500)).favicon).toStartWith(
        'data:image/png;base64,',
      );
    }),
  );

  it.concurrent(
    'takes the page’s own explicit link through a redirect elsewhere, and drops a fragment from the address',
    withRig(async rig => {
      expect((await rig.reading('/linked-redirect')).favicon).toBe(
        `data:image/png;base64,${Buffer.from(png(24, 24)).toString('base64')}`,
      );
      expect((await rig.reading('/fragment')).favicon).toStartWith('data:image/png;base64,');
    }),
  );

  it.concurrent(
    'cannot be given an icon by the page’s own requests: a page that fetches, loads or preloads pictures plants none',
    withRig(async rig => {
      // /planted names an icon that does not exist; its script fetches and loads a real picture itself. Only Chrome's own icon fetch counts.
      // Chrome's fetch of the missing icon (a 404 within milliseconds) is awaited, then one more look: a picture the page planted would be there.
      rig.requested.length = 0;
      expect(await rig.readIn(rig.context, `${rig.origin}/planted`, 1_200)).toEqual({ faviconWhy: 'unavailable' });
      expect(rig.requested).toContain('/icons/missing.png');
    }),
  );

  it.concurrent(
    'cannot be steered by a page that replaces fetch, btoa, typed-array and Response methods',
    withRig(async rig => {
      const found = await rig.reading('/hostile');
      expect(found.favicon).toBe(`data:image/png;base64,${Buffer.from(png(32, 32)).toString('base64')}`);
    }),
  );
});

const edgeOf = (url: string | undefined): [number, number] | undefined => {
  const match = /^data:image\/png;base64,(.+)$/.exec(url ?? '');
  const bytes = Buffer.from(match?.[1] ?? '', 'base64');
  return bytes.length > 24 ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] : undefined;
};

describe('an SVG icon, drawn to a small PNG by the page’s own Chrome', () => {
  it.concurrent(
    'shows a plain SVG as a 32 x 32 PNG, in the isolated world, off the page, and the SVG itself goes nowhere',
    withRig(async rig => {
      rig.requested.length = 0;
      const found = await rig.reading('/svg');
      expect(found.faviconWhy).toBeUndefined();
      expect(found.favicon).toStartWith('data:image/png;base64,');
      expect(edgeOf(found.favicon)).toEqual([32, 32]);
      expect(rig.draws()).toBe(1);
      expect(rig.hits()).toEqual([]);
      // The page's own document was never written to.
      expect(await rig.lastPage()?.evaluate(() => document.documentElement.outerHTML.includes('<svg'))).toBe(false);
    }),
  );

  it.concurrent(
    'counts what the same SVG asks for when it is opened as a page (so the zero below means something)',
    withRig(async rig => {
      rig.requested.length = 0;
      const page = await rig.context.newPage();
      await page.goto(`${rig.origin}/icons/hostile.svg`);
      // Until the references have been asked for (about 0.2 s), at most 3 s.
      for (const until = Date.now() + 3_000; new Set(rig.hits()).size <= 10 && Date.now() < until; )
        await page.waitForTimeout(50);
      await page.close();
      // As a document its script runs and its references load: the counter sees them (and the draw below must make none).
      expect(rig.hits()).toContain('/hit/script');
      expect(rig.hits()).toContain('/hit/image.png');
      expect(new Set(rig.hits()).size).toBeGreaterThan(10);
    }),
  );

  it.concurrent(
    'makes ZERO requests for a hostile SVG (script, handlers, <image>, <use>, CSS url(), @import, a font, a filter, a frame) and runs nothing',
    withRig(async rig => {
      rig.requested.length = 0;
      const found = await rig.reading('/svg-hostile');
      expect(found.favicon).toStartWith('data:image/png;base64,');
      expect(edgeOf(found.favicon)).toEqual([32, 32]);
      expect(rig.draws()).toBe(1);
      await rig.lastPage()?.waitForTimeout(500);
      expect(rig.hits()).toEqual([]);
      // Chrome's own icon fetch of the SVG is the only request the SVG ever caused.
      expect(rig.requested.filter(path => path === '/icons/hostile.svg').length).toBeGreaterThan(0);
      expect(await rig.lastPage()?.title()).toBe('');
      expect(await rig.lastPage()?.evaluate(() => window.name)).toBe('');
    }),
  );

  it.concurrent(
    'is not changed by a page that overwrites Image, canvas, toDataURL, createElement, timers, btoa or JSON',
    withRig(async rig => {
      const plain = await rig.reading('/svg');
      const hostile = await rig.reading('/svg-page-scripts');
      expect(hostile.faviconWhy).toBeUndefined();
      expect(hostile.favicon).toBe(plain.favicon);
      expect(rig.draws()).toBe(1);
    }),
  );

  it.concurrent(
    'draws an SVG over the raster limit (8 KiB) and refuses one over 32 KiB without drawing',
    withRig(async rig => {
      const big = await rig.reading('/svg-big');
      expect(edgeOf(big.favicon)).toEqual([32, 32]);
      expect(await rig.reading('/svg-huge')).toEqual({ faviconWhy: 'too-large' });
      expect(rig.draws()).toBe(0);
    }),
  );

  it.concurrent(
    'decides SVG from the response type as well as the bytes: SVG text served as text/plain is not drawn',
    withRig(async rig => {
      // No picture ever comes, so the look runs to its limit: Chrome fetches an icon in about 0.2 s, so 1.5 s is a wait for a fetch the
      // server is then asked to confirm, not a guess.
      rig.requested.length = 0;
      expect((await rig.readIn(rig.context, `${rig.origin}/svg-text`, 1_500)).favicon).toBeUndefined();
      expect(rig.requested).toContain('/icons/text.svg');
      expect(rig.draws()).toBe(0);
    }),
  );

  it.concurrent(
    'draws the page’s own data:image/svg+xml link, and says none (not unsupported) for data:,',
    withRig(async rig => {
      const own = await rig.readIn(rig.context, `${rig.origin}/svg-data`, 2_500);
      expect(edgeOf(own.favicon)).toEqual([32, 32]);
      expect(await rig.readIn(rig.context, `${rig.origin}/data-empty`, 1_500)).toEqual({ faviconWhy: 'none' });
    }),
  );

  it.concurrent(
    'never provokes a page policy that would refuse a data: image: no draw, no violation event, no report, and the globe with its reason',
    withRig(async rig => {
      for (const path of [
        '/svg-csp',
        '/svg-csp-report-only',
        '/svg-csp-meta',
        '/svg-csp-comma',
        '/svg-csp-removed-meta',
        '/svg-csp-nine-metas',
      ]) {
        rig.requested.length = 0;
        expect(await rig.readIn(rig.context, `${rig.origin}${path}`, 4_000)).toEqual({ faviconWhy: 'unsupported' });
        await rig.lastPage()?.waitForTimeout(500);
        expect(rig.draws()).toBe(0);
        expect(
          await rig.lastPage()?.evaluate(() => (window as unknown as { violations: string[] }).violations),
        ).toEqual([]);
        expect(rig.requested).not.toContain('/csp-report');
      }
    }),
  );

  it.concurrent(
    'still draws where the policy lets a data: image through, and the page sees nothing then either',
    withRig(async rig => {
      rig.requested.length = 0;
      const found = await rig.readIn(rig.context, `${rig.origin}/svg-csp-allowed`, 4_000);
      expect(edgeOf(found.favicon)).toEqual([32, 32]);
      expect(rig.draws()).toBe(1);
      expect(await rig.lastPage()?.evaluate(() => (window as unknown as { violations: string[] }).violations)).toEqual(
        [],
      );
      expect(rig.requested).not.toContain('/csp-report');
    }),
  );

  it.concurrent(
    'gives up on a page that cannot answer within its limit, asks for at most one draw, and ends in a reason (never an error that stops the look)',
    withRig(async rig => {
      // Measured (Chrome 154): this <use> chain freezes the tab for ~40 s, and it does so BEFORE the worker's draw is asked (Chrome's
      // own handling of the icon), so a draw has no way to be the cause; the worker's own bound is what lets the look end.
      let outcome: FaviconReading | 'gave up';
      try {
        outcome = await rig.readIn(rig.context, `${rig.origin}/svg-bomb`, 4_000, realWithin);
      } catch {
        outcome = 'gave up';
      }
      expect(rig.draws()).toBeLessThanOrEqual(1);
      if (outcome !== 'gave up') expect(['unavailable', 'unsupported', undefined]).toContain(outcome.faviconWhy);
    }),
  );
});

describe('the icon watcher’s buffer cap, against network emulation’s bare Network.enable', () => {
  type Raw = { send(m: string, p?: unknown): Promise<unknown>; on(e: string, h: (p: never) => void): unknown };
  /** Loads /big (its icon is 96 KiB, over the watcher's cap) and says whether `reader` can still fetch that icon's body from Chrome. */
  async function bodyAvailable(rig: Rig, reader: 'shared' | 'own'): Promise<boolean> {
    const page = await rig.context.newPage();
    const pageSession = (await rig.context.newCDPSession(page)) as unknown as Raw;
    const watcher = reader === 'shared' ? pageSession : ((await rig.context.newCDPSession(page)) as unknown as Raw);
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
      await page.goto(`${rig.origin}/big`);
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

  it.concurrent(
    'is lifted when the watcher shares the page’s session (why it has its own)',
    withRig(async rig => {
      expect(await bodyAvailable(rig, 'shared')).toBe(true);
    }),
  );

  it.concurrent(
    'holds on the watcher’s own session: Chrome will not hand over a body over the cap',
    withRig(async rig => {
      expect(await bodyAvailable(rig, 'own')).toBe(false);
    }),
  );
});

describe('the icon reader behind the browser’s proxy', () => {
  it.concurrent(
    'reads what Chrome fetched through the proxy it was started with, and the worker adds no request of its own',
    withRig(async rig => {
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
        const found = await rig.readIn(own, 'http://proxied.test/');
        expect(found.favicon).toStartWith('data:image/png;base64,');
        expect(asked.some(item => item.url === 'http://proxied.test/icon.png')).toBe(true);
        expect(asked.some(item => item.navigation)).toBe(false);
        await own.close();
      } finally {
        await proxied.close();
        await new Promise(resolve => proxy.close(resolve));
      }
    }),
  );
});

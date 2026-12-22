import { afterAll, beforeAll, describe, it, setDefaultTimeout } from 'bun:test';
import { sharedChromium } from '@ferretry/app/testing/browser';
import type { Browser, BrowserContext } from 'playwright-core';
import { type IconSession, SeenIcons } from '../../../daemon/worker/adapters/favicon-seen.ts';
import { readFaviconVia } from '../../../daemon/worker/adapters/favicon-read.ts';
import { checkFavicon, type FaviconReading } from '../../../daemon/worker/favicon.ts';

/** THROWAWAY (never merged): what the real icon reader says on ~10 real sites, with the bytes behind each answer. */
setDefaultTimeout(180_000);

const SITES = [
  'https://github.com/',
  'https://www.google.com/',
  'https://en.wikipedia.org/wiki/Main_Page',
  'https://news.ycombinator.com/',
  'https://developer.mozilla.org/en-US/',
  'https://stackoverflow.com/questions',
  'https://vercel.com/',
  'https://developers.openai.com/api/docs',
  'https://www.bbc.com/',
  'https://example.com/',
];

let browser: Browser;
let context: BrowserContext;
beforeAll(async () => {
  browser = await sharedChromium();
  context = await browser.newContext();
});
afterAll(async () => {
  await context.close();
});

const within = async <T>(_ms: number, work: Promise<T>): Promise<T> => await work;
type Raw = { send(m: string, p?: unknown): Promise<unknown>; on(e: string, h: (p: never) => void): unknown };

interface Net {
  url: string;
  type?: string;
  frame?: string;
  loader?: string;
  status?: number;
  mime?: string;
  decoded: number;
  finished: boolean;
  failed?: string;
}

async function fetchInfo(url: string): Promise<Record<string, unknown>> {
  try {
    const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130 Safari/537.36' } });
    const bytes = new Uint8Array(await response.arrayBuffer());
    const head = Buffer.from(bytes.slice(0, 6)).toString('hex');
    return {
      url, final: response.url, status: response.status, mime: response.headers.get('content-type'), bytes: bytes.length, head,
      verdict: response.status === 200 ? checkFavicon(bytes) : 'not-200',
    };
  } catch (error) {
    return { url, error: String(error) };
  }
}

async function measure(address: string): Promise<void> {
  const out: Record<string, unknown> = { site: address };
  const page = await context.newPage();
  const session = (await context.newCDPSession(page)) as unknown as Raw;
  const recorder = (await context.newCDPSession(page)) as unknown as Raw;
  const icons = new SeenIcons(session as unknown as IconSession);
  await icons.attach();
  const net = new Map<string, Net>();
  recorder.on('Network.requestWillBeSent', ((p: { requestId: string; type?: string; frameId?: string; loaderId?: string; request: { url: string } }) => {
    if (!net.has(p.requestId)) net.set(p.requestId, { url: p.request.url, type: p.type, frame: p.frameId, loader: p.loaderId, decoded: 0, finished: false });
  }) as never);
  recorder.on('Network.responseReceived', ((p: { requestId: string; response: { status: number; mimeType: string } }) => {
    const n = net.get(p.requestId);
    if (n) { n.status = p.response.status; n.mime = p.response.mimeType; }
  }) as never);
  recorder.on('Network.dataReceived', ((p: { requestId: string; dataLength: number }) => {
    const n = net.get(p.requestId);
    if (n) n.decoded += p.dataLength;
  }) as never);
  recorder.on('Network.loadingFinished', ((p: { requestId: string }) => { const n = net.get(p.requestId); if (n) n.finished = true; }) as never);
  recorder.on('Network.loadingFailed', ((p: { requestId: string; errorText: string }) => { const n = net.get(p.requestId); if (n) n.failed = p.errorText; }) as never);
  await recorder.send('Network.enable');
  try {
    try {
      await page.goto(address, { waitUntil: 'load', timeout: 45_000 });
    } catch (error) {
      out.gotoError = String(error);
    }
    const port = { send: async (m: string, p: Readonly<Record<string, unknown>>) => await session.send(m, p) };
    const look = async (): Promise<FaviconReading> => {
      const loaderId = icons.loaderId();
      return loaderId === undefined ? { faviconWhy: 'unavailable' } : await readFaviconVia(port, within, icons, loaderId);
    };
    const deadline = Date.now() + 10_000;
    let found = await look();
    // the daemon re-reads every 3 s for 30 s, then every 60 s: wait the early window
    const late = Date.now() + 30_000;
    while (found.favicon === undefined && Date.now() < late) {
      await new Promise(r => setTimeout(r, 3_000));
      found = await look();
    }
    void deadline;
    out.picture = found.favicon !== undefined;
    out.faviconWhy = found.faviconWhy ?? null;
    out.faviconHead = found.favicon?.slice(0, 40) ?? null;
    out.finalUrl = page.url();
    out.links = await page.evaluate(() =>
      [...document.querySelectorAll('link[rel~="icon" i]')].map(a => ({
        rel: a.getAttribute('rel'), href: (a as HTMLLinkElement).href, type: a.getAttribute('type'), sizes: a.getAttribute('sizes'),
      })));
    out.network = [...net.values()].filter(n => n.type === 'Other' || /favicon|icon|\.ico(\?|$)|\.svg(\?|$)/i.test(n.url) || /icon|svg/.test(n.mime ?? ''))
      .map(n => ({ ...n }));
    const origin = new URL(page.url()).origin;
    out.seenLoader = icons.loaderId();
    out.probe = [] as unknown[];
    for (const n of [...net.values()].filter(n => n.type === 'Other')) {
      const hit = await icons.read(n.url, icons.loaderId() ?? '').catch(error => ({ error: String(error) }));
      (out.probe as unknown[]).push({ url: n.url.slice(0, 90), loader: n.loader, status: n.status, mime: n.mime, decoded: n.decoded, finished: n.finished, hit: hit === undefined ? 'undefined' : { tooLarge: (hit as { tooLarge?: boolean }).tooLarge, bytes: (hit as { bytes?: Uint8Array }).bytes?.length, error: (hit as { error?: string }).error } });
    }
    const fetches: Record<string, unknown>[] = [];
    for (const link of out.links as { href: string }[]) fetches.push(await fetchInfo(link.href));
    fetches.push(await fetchInfo(`${origin}/favicon.ico`));
    out.directFetch = fetches;
  } catch (error) {
    out.error = String(error);
  } finally {
    console.log(`FAV|${JSON.stringify(out)}`);
    await page.close().catch(() => undefined);
  }
}

describe('favicon measurement (throwaway)', () => {
  for (const site of SITES) it(site, async () => { await measure(site); });
});

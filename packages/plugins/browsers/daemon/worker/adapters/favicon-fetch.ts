import {
  FAVICON_MAX_BYTES,
  type FaviconReading,
  type FaviconWhy,
  type IconTarget,
  iconRequestAllowed,
  readingOfBytes,
} from '../favicon.ts';

/**
 * THE ICON'S OWN REQUEST, MADE OUTSIDE THE PAGE. Worker-only, like its neighbours.
 *
 * The page is only ever READ (`./favicon-locate.ts` names the address). The picture is fetched by Chrome itself, in a
 * THROWAWAY browser context of its own, on one helper page nobody can name: no cookie of the person's page, no referrer, no
 * cache entry shared with it. It is a different page, so the page's own network record, response observers and challenge
 * observer never see the request, and nothing has to tell it apart from a request the page made for the same address.
 * It is Chrome's own network stack, so the browser's proxy (a flag of the whole Chrome, which every context uses) and
 * address rules apply to it exactly as they do to the page; a worker-side client would have gone out around them.
 *
 * Every request the helper page makes, the first included, is paused at the request stage and checked
 * (`iconRequestAllowed`): the address the page named, over http(s), within a few redirects, and an implicit `/favicon.ico`
 * only on the document's own origin through every hop. A response is never let into the helper page: a redirect is followed,
 * anything else is read through DevTools as a stream of at most {@link FAVICON_MAX_BYTES} + 1 bytes (a real cap: the rest is
 * never read) and the request is then failed, so no document, script or subresource of the target ever runs anywhere.
 */

/** What this needs of a DevTools session on the helper page. */
export interface IconSession {
  send(method: string, params: Readonly<Record<string, unknown>>): Promise<unknown>;
  on(event: 'Fetch.requestPaused', listener: (paused: unknown) => void): unknown;
}

/** A helper page's session and the means to discard everything it made. */
export interface IconLease {
  readonly session: IconSession;
  close(): Promise<void>;
}

/** The part of Playwright's `Browser` that makes a throwaway context. */
export interface IconBrowser {
  newContext(options: { viewport: null; serviceWorkers: 'block' }): Promise<{
    newPage(): Promise<unknown>;
    newCDPSession(page: unknown): Promise<IconSession>;
    close(): Promise<unknown>;
  }>;
}

type Wait = <T>(ms: number, work: Promise<T>) => Promise<T>;

const OPEN_WAIT_MS = 2000;
const FETCH_WAIT_MS = 3000;
const CLOSE_WAIT_MS = 2000;
const MAX_READS = 64;
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);
/** What Chrome asks an icon for. */
const ICON_ACCEPT = 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8';

/**
 * A helper page in a context of its own. The context is not the person's page's and is never listed as a page or tool
 * (`adopt` is told of it so the worker's own enumeration skips it); closing it discards its cookies, cache and storage.
 */
export async function openIconLease(browser: IconBrowser, adopt: (context: object) => void): Promise<IconLease> {
  const context = await browser.newContext({ viewport: null, serviceWorkers: 'block' });
  adopt(context);
  try {
    const session = await context.newCDPSession(await context.newPage());
    return { session, close: async () => void (await context.close()) };
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }
}

interface Paused {
  readonly id: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Present only once the response is known (the response stage). */
  readonly status?: number;
  readonly failed: boolean;
  readonly location: boolean;
}

/** A `Fetch.requestPaused` event as Chrome sends it; every field is read as untrusted (a page chooses the addresses and headers). */
interface RawPaused {
  readonly requestId?: unknown;
  readonly request?: { readonly url?: unknown; readonly headers?: unknown } | null;
  readonly responseStatusCode?: unknown;
  readonly responseErrorReason?: unknown;
  readonly responseHeaders?: unknown;
}

/** One `Fetch.requestPaused` event, or `undefined` when it names no request to answer. */
function pausedOf(value: unknown): Paused | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const event = value as RawPaused;
  const url = event.request?.url;
  if (typeof event.requestId !== 'string' || typeof url !== 'string') return undefined;
  const raw = typeof event.request?.headers === 'object' && event.request.headers !== null ? event.request.headers : {};
  const headers = Object.fromEntries(
    Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
  const answered: unknown[] = Array.isArray(event.responseHeaders) ? event.responseHeaders : [];
  return {
    id: event.requestId,
    url,
    headers,
    ...(typeof event.responseStatusCode === 'number' ? { status: event.responseStatusCode } : {}),
    failed: typeof event.responseErrorReason === 'string',
    location: answered.some(
      item =>
        typeof item === 'object' &&
        item !== null &&
        String((item as { name?: unknown }).name).toLowerCase() === 'location',
    ),
  };
}

/** Up to `limit` bytes of the stream, then the stream is closed. Reads stop at the limit: what is past it is never taken. */
async function readStream(session: IconSession, handle: string, limit: number): Promise<Uint8Array> {
  const parts: Buffer[] = [];
  let total = 0;
  try {
    for (let reads = 0; reads < MAX_READS && total < limit; reads += 1) {
      const chunk = (await session.send('IO.read', { handle, size: limit - total })) as {
        data?: unknown;
        base64Encoded?: unknown;
        eof?: unknown;
      };
      const data =
        typeof chunk.data === 'string'
          ? Buffer.from(chunk.data, chunk.base64Encoded === true ? 'base64' : 'utf8')
          : Buffer.alloc(0);
      parts.push(data);
      total += data.length;
      if (chunk.eof === true) break;
    }
  } finally {
    await session.send('IO.close', { handle }).catch(() => undefined);
  }
  return Uint8Array.from(Buffer.concat(parts).subarray(0, limit));
}

/** Asks the helper page for `target` and answers what its response was, or why not. Rejects only when it takes too long. */
export async function fetchIconVia(session: IconSession, wait: Wait, target: IconTarget): Promise<FaviconReading> {
  const missing: FaviconWhy = target.explicit ? 'unavailable' : 'none';
  let settle: (reading: FaviconReading) => void = () => undefined;
  const finished = new Promise<FaviconReading>(resolve => {
    settle = resolve;
  });
  let done = false;
  let requests = 0;
  const finish = (reading: FaviconReading): void => {
    if (done) return;
    done = true;
    settle(reading);
  };
  const fail = async (id: string): Promise<void> => {
    await session.send('Fetch.failRequest', { requestId: id, errorReason: 'Failed' }).catch(() => undefined);
  };

  const handle = async (paused: Paused): Promise<void> => {
    if (done) return await fail(paused.id);
    if (paused.status === undefined && !paused.failed) {
      requests += 1;
      if (!iconRequestAllowed(target, paused.url, requests)) {
        finish({ faviconWhy: 'unavailable' });
        return await fail(paused.id);
      }
      const headers = { ...paused.headers, Accept: ICON_ACCEPT };
      await session.send('Fetch.continueRequest', {
        requestId: paused.id,
        headers: Object.entries(headers).map(([name, value]) => ({ name, value })),
      });
      return;
    }
    const status = paused.status ?? 0;
    if (!paused.failed && REDIRECTS.has(status) && paused.location) {
      await session.send('Fetch.continueRequest', { requestId: paused.id });
      return;
    }
    if (paused.failed || status < 200 || status > 299) {
      finish({ faviconWhy: missing });
      return await fail(paused.id);
    }
    try {
      const taken = (await session.send('Fetch.takeResponseBodyAsStream', { requestId: paused.id })) as {
        stream?: unknown;
      };
      finish(
        typeof taken.stream === 'string'
          ? readingOfBytes(await readStream(session, taken.stream, FAVICON_MAX_BYTES + 1))
          : { faviconWhy: 'unavailable' },
      );
    } finally {
      await fail(paused.id);
    }
  };

  session.on('Fetch.requestPaused', raw => {
    const paused = pausedOf(raw);
    if (paused === undefined) return finish({ faviconWhy: 'unavailable' });
    void handle(paused).catch(() => finish({ faviconWhy: 'unavailable' }));
  });
  await session.send('Fetch.enable', {
    patterns: [
      { urlPattern: '*', requestStage: 'Request' },
      { urlPattern: '*', requestStage: 'Response' },
    ],
  });
  // The navigation only ever ends by our own refusal; if it ends first, nothing was fetched.
  void session.send('Page.navigate', { url: target.href }).then(
    () => finish({ faviconWhy: missing }),
    () => finish({ faviconWhy: missing }),
  );
  return await wait(FETCH_WAIT_MS, finished);
}

/** One lookup in its own throwaway context. The context is closed whatever happens, a late-opened one included. */
export async function fetchIcon(
  open: () => Promise<IconLease>,
  wait: Wait,
  target: IconTarget,
): Promise<FaviconReading> {
  const opening = open();
  let lease: IconLease;
  try {
    lease = await wait(OPEN_WAIT_MS, opening);
  } catch (error) {
    void opening.then(late => late.close()).catch(() => undefined);
    throw error;
  }
  try {
    return await fetchIconVia(lease.session, wait, target);
  } finally {
    await wait(CLOSE_WAIT_MS, lease.close()).catch(() => undefined);
  }
}

/** Runs one piece of work at a time, in the order asked (the worker makes at most one icon request at once). */
export class OneAtATime {
  #tail: Promise<unknown> = Promise.resolve();

  async run<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.#tail.then(work, work);
    this.#tail = turn.catch(() => undefined);
    return await turn;
  }
}

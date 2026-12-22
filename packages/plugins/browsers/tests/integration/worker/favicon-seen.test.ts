import { describe, expect, it } from 'bun:test';
import {
  BUFFER_LIMITS,
  POLICIES_MAX,
  READS_MAX,
  SEEN_ICONS_MAX,
  SeenIcons,
} from '../../../daemon/worker/adapters/favicon-seen.ts';
import { FAVICON_MAX_BYTES, FAVICON_SVG_MAX_BYTES } from '../../../daemon/worker/favicon.ts';

type Handler = (params: never) => void;

/** A page's DevTools session that records every call, and lets a test fire Chrome's own events. */
function fakeSession(
  options: { loader?: string; frame?: string; body?: (requestId: string) => Promise<unknown> } = {},
) {
  const handlers = new Map<string, Handler[]>();
  const sent: { method: string; params: unknown }[] = [];
  const session = {
    on: (event: string, handler: Handler) => {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    send: async (method: string, params?: Readonly<Record<string, unknown>>): Promise<unknown> => {
      sent.push({ method, params });
      if (method === 'Page.getFrameTree')
        return { frameTree: { frame: { id: options.frame ?? 'MAIN', loaderId: options.loader ?? 'L1' } } };
      if (method === 'Network.getResponseBody') {
        return await (
          options.body ?? (async () => ({ body: Buffer.from([1, 2, 3]).toString('base64'), base64Encoded: true }))
        )(String((params as { requestId?: unknown }).requestId));
      }
      return {};
    },
  };
  const fire = (event: string, params: unknown): void => {
    for (const handler of handlers.get(event) ?? []) handler(params as never);
  };
  const bodiesAsked = (): string[] =>
    sent
      .filter(call => call.method === 'Network.getResponseBody')
      .map(call => String((call.params as { requestId: string }).requestId));
  return { session, fire, sent, bodiesAsked };
}

/** One icon request, from request to finish, as Chrome reports it. */
function icon(
  fire: (event: string, params: unknown) => void,
  id: string,
  url: string,
  options: {
    type?: string;
    frameId?: string;
    loaderId?: string;
    status?: number;
    mime?: string;
    chunks?: number[];
    finish?: boolean;
    responseType?: string;
  } = {},
): void {
  fire('Network.requestWillBeSent', {
    requestId: id,
    loaderId: options.loaderId ?? 'L1',
    frameId: options.frameId ?? 'MAIN',
    type: options.type ?? 'Other',
    request: { url },
  });
  fire('Network.responseReceived', {
    requestId: id,
    type: options.responseType ?? options.type ?? 'Other',
    response: { status: options.status ?? 200, mimeType: options.mime ?? 'image/png' },
  });
  for (const dataLength of options.chunks ?? [3]) fire('Network.dataReceived', { requestId: id, dataLength });
  if (options.finish !== false) fire('Network.loadingFinished', { requestId: id });
}

const attached = async (options: Parameters<typeof fakeSession>[0] = {}) => {
  const fake = fakeSession(options);
  const seen = new SeenIcons(fake.session);
  await seen.attach();
  return { ...fake, seen };
};

describe('what Chrome already fetched for a page, from its own DevTools record', () => {
  it('starts listening, tells Chrome to buffer only a little, and learns the current document', async () => {
    const { seen, sent } = await attached({ loader: 'L9' });
    expect(sent.map(call => call.method)).toEqual(['Page.enable', 'Network.enable', 'Page.getFrameTree']);
    expect(sent[1]?.params).toEqual(BUFFER_LIMITS);
    // Room for the biggest SVG that is ever drawn, and not much more.
    expect(BUFFER_LIMITS.maxResourceBufferSize).toBeGreaterThanOrEqual(FAVICON_SVG_MAX_BYTES);
    expect(BUFFER_LIMITS.maxResourceBufferSize).toBeLessThanOrEqual(2 * FAVICON_SVG_MAX_BYTES);
    expect(seen.loaderId()).toBe('L9');
  });

  it('gives the body of an icon request of the main frame and the current document, by the address it was asked for, a fragment aside', async () => {
    const { seen, fire, bodiesAsked } = await attached();
    icon(fire, 'r1', 'https://site.test/a.png');
    const found = await seen.read('https://site.test/a.png#frag', 'L1');
    expect(found).toEqual({ bytes: Uint8Array.from([1, 2, 3]), tooLarge: false, mime: 'image/png' });
    expect(bodiesAsked()).toEqual(['r1']);
    // Kept: asking again does not ask Chrome again.
    await seen.read('https://site.test/a.png', 'L1');
    expect(bodiesAsked()).toEqual(['r1']);
    expect(await seen.read('https://site.test/other.png', 'L1')).toBeUndefined();
  });

  it('asks Chrome for nothing but response bodies, and never reads an address the document did not ask for', async () => {
    const { seen, fire, sent } = await attached();
    icon(fire, 'r1', 'https://site.test/a.png');
    icon(fire, 'r2', 'https://site.test/never-asked.png');
    await seen.read('https://site.test/a.png', 'L1');
    expect(
      sent.map(call => call.method).filter(method => !method.endsWith('enable') && method !== 'Page.getFrameTree'),
    ).toEqual(['Network.getResponseBody']);
    expect(sent.some(call => /loadNetworkResource|Fetch\./.test(call.method))).toBe(false);
  });

  it('ignores a prefetch, a page’s own image, a fetch, and anything that is not type Other', async () => {
    const { seen, fire, bodiesAsked } = await attached();
    for (const [index, type] of ['Prefetch', 'Image', 'Fetch', 'XHR', 'Script', 'Document'].entries())
      icon(fire, `t${index}`, `https://site.test/${type}.png`, { type });
    for (const type of ['Prefetch', 'Image', 'Fetch', 'XHR', 'Script', 'Document'])
      expect(await seen.read(`https://site.test/${type}.png`, 'L1')).toBeUndefined();
    // A request that began as Other but answered as something else is dropped too.
    icon(fire, 'x', 'https://site.test/x.png', { responseType: 'Prefetch' });
    expect(await seen.read('https://site.test/x.png', 'L1')).toBeUndefined();
    expect(bodiesAsked()).toEqual([]);
  });

  it('ignores a response of an iframe or of another document', async () => {
    const { seen, fire, bodiesAsked } = await attached();
    icon(fire, 'f1', 'https://site.test/frame.png', { frameId: 'CHILD' });
    icon(fire, 'o1', 'https://site.test/old.png', { loaderId: 'L0' });
    expect(await seen.read('https://site.test/frame.png', 'L1')).toBeUndefined();
    expect(await seen.read('https://site.test/old.png', 'L1')).toBeUndefined();
    expect(bodiesAsked()).toEqual([]);
  });

  it('answers nothing for a document that is not the current one, and forgets everything when a new document commits', async () => {
    const { seen, fire, bodiesAsked } = await attached();
    icon(fire, 'r1', 'https://site.test/a.png');
    expect(await seen.read('https://site.test/a.png', 'L0')).toBeUndefined();
    fire('Page.frameNavigated', { frame: { id: 'MAIN', loaderId: 'L2' } });
    expect(seen.loaderId()).toBe('L2');
    expect(await seen.read('https://site.test/a.png', 'L1')).toBeUndefined();
    expect(await seen.read('https://site.test/a.png', 'L2')).toBeUndefined();
    // A child frame's navigation is not the page's.
    fire('Page.frameNavigated', { frame: { id: 'CHILD', parentId: 'MAIN', loaderId: 'LX' } });
    expect(seen.loaderId()).toBe('L2');
    expect(bodiesAsked()).toEqual([]);
  });

  it('refuses a response over 32 KiB decoded without ever asking for its body, however small it was on the wire', async () => {
    const { seen, fire, bodiesAsked } = await attached();
    icon(fire, 'big', 'https://site.test/big.png', { chunks: [16_000, 16_000, 800] });
    expect(await seen.read('https://site.test/big.png', 'L1')).toEqual({ bytes: new Uint8Array(), tooLarge: true });
    expect(FAVICON_MAX_BYTES).toBe(8 * 1024);
    expect(FAVICON_SVG_MAX_BYTES).toBe(32 * 1024);
    // Even before it finished: the count alone refuses it.
    icon(fire, 'huge', 'https://site.test/huge.png', { chunks: [FAVICON_SVG_MAX_BYTES + 1], finish: false });
    expect(await seen.read('https://site.test/huge.png', 'L1')).toEqual({ bytes: new Uint8Array(), tooLarge: true });
    expect(bodiesAsked()).toEqual([]);
  });

  it('refuses a body that is over the cap although little was counted for it, before decoding it', async () => {
    const big = Buffer.alloc(FAVICON_SVG_MAX_BYTES + 1, 1);
    const { seen, fire } = await attached({
      body: async () => ({ body: big.toString('base64'), base64Encoded: true }),
    });
    icon(fire, 'r1', 'https://site.test/a.png', { chunks: [3] });
    expect(await seen.read('https://site.test/a.png', 'L1')).toEqual({ bytes: new Uint8Array(), tooLarge: true });
    const text = await attached({
      body: async () => ({ body: 'x'.repeat(FAVICON_SVG_MAX_BYTES + 1), base64Encoded: false }),
    });
    icon(text.fire, 'r2', 'https://site.test/b.svg', { chunks: [3] });
    expect(await text.seen.read('https://site.test/b.svg', 'L1')).toEqual({ bytes: new Uint8Array(), tooLarge: true });
  });

  it('never asks for the body of a response with no decoded bytes counted, or whose completion came before a qualifying answer', async () => {
    const { seen, fire, bodiesAsked } = await attached();
    icon(fire, 'z', 'https://site.test/zero.png', { chunks: [] });
    // Completion first, the answer after: nothing qualifying had been reported when it finished.
    fire('Network.requestWillBeSent', {
      requestId: 'early',
      loaderId: 'L1',
      frameId: 'MAIN',
      type: 'Other',
      request: { url: 'https://site.test/early.png' },
    });
    fire('Network.dataReceived', { requestId: 'early', dataLength: 3 });
    fire('Network.loadingFinished', { requestId: 'early' });
    fire('Network.responseReceived', {
      requestId: 'early',
      type: 'Other',
      response: { status: 200, mimeType: 'image/png' },
    });
    expect(await seen.read('https://site.test/zero.png', 'L1')).toBeUndefined();
    expect(await seen.read('https://site.test/early.png', 'L1')).toBeUndefined();
    expect(bodiesAsked()).toEqual([]);
  });

  it('reads a text body too, with the type Chrome reported (an SVG is told apart by that and its bytes, never drawn here)', async () => {
    const { seen, fire } = await attached({ body: async () => ({ body: '<svg/>', base64Encoded: false }) });
    icon(fire, 'r1', 'https://site.test/a.svg', { mime: 'image/svg+xml' });
    expect(await seen.read('https://site.test/a.svg', 'L1')).toEqual({
      bytes: new TextEncoder().encode('<svg/>'),
      tooLarge: false,
      mime: 'image/svg+xml',
    });
  });

  it('keeps an SVG between 8 and 32 KiB (a raster over 8 KiB is refused later, by the byte checks)', async () => {
    const body = `<svg>${' '.repeat(FAVICON_MAX_BYTES + 100)}</svg>`;
    const { seen, fire } = await attached({ body: async () => ({ body, base64Encoded: false }) });
    icon(fire, 'r1', 'https://site.test/a.svg', {
      mime: 'image/svg+xml; charset=utf-8',
      chunks: [FAVICON_MAX_BYTES + 100],
    });
    const read = await seen.read('https://site.test/a.svg', 'L1');
    expect(read?.tooLarge).toBe(false);
    expect(read?.bytes.length).toBe(body.length);
    expect(read?.mime).toBe('image/svg+xml');
  });

  it('keeps the policy headers of the main document’s response, by its loader, and none of an iframe’s or an older document’s', async () => {
    const { seen, fire } = await attached();
    const document = (loaderId: string, headers: Record<string, string>, frameId = 'MAIN', type = 'Document'): void =>
      fire('Network.responseReceived', {
        requestId: loaderId,
        loaderId,
        frameId,
        type,
        response: { status: 200, headers },
      });
    expect(seen.policy('L1')).toBeUndefined();
    document('L1', { 'Content-Security-Policy': "img-src 'self'", 'Content-Type': 'text/html' });
    expect(seen.policy('L1')).toEqual({ policies: ["img-src 'self'"], unsure: false });
    // A later hop of the same document replaces the earlier one; an iframe's and a non-document response are not the page's.
    document('L1', { 'content-security-policy-report-only': 'default-src *' });
    document('L1', { 'content-security-policy': 'img-src data:' }, 'CHILD');
    document('L1', { 'content-security-policy': 'img-src data:' }, 'MAIN', 'Image');
    expect(seen.policy('L1')).toEqual({ policies: ['default-src *'], unsure: false });
    // Only the current document's policy is answered, and only a few documents' are kept.
    for (let n = 2; n <= POLICIES_MAX + 3; n += 1) document(`L${n}`, {});
    fire('Page.frameNavigated', { frame: { id: 'MAIN', loaderId: 'L2' } });
    expect(seen.policy('L1')).toBeUndefined();
    expect(seen.policy('L2')).toBeUndefined();
    fire('Page.frameNavigated', { frame: { id: 'MAIN', loaderId: `L${POLICIES_MAX + 3}` } });
    expect(seen.policy(`L${POLICIES_MAX + 3}`)).toEqual({ policies: [], unsure: false });
  });

  it('discards a read that a navigation interrupted, and keeps nothing of it', async () => {
    let release: (value: unknown) => void = () => undefined;
    const { seen, fire, bodiesAsked } = await attached({
      body: async () =>
        await new Promise(resolve => {
          release = resolve;
        }),
    });
    icon(fire, 'r1', 'https://site.test/a.png');
    const pending = seen.read('https://site.test/a.png', 'L1');
    await Promise.resolve();
    await Promise.resolve();
    expect(bodiesAsked()).toEqual(['r1']);
    fire('Page.frameNavigated', { frame: { id: 'MAIN', loaderId: 'L2' } });
    release({ body: Buffer.from([1]).toString('base64'), base64Encoded: true });
    expect(await pending).toBeUndefined();
    expect(await seen.read('https://site.test/a.png', 'L1')).toBeUndefined();
    expect(await seen.read('https://site.test/a.png', 'L2')).toBeUndefined();
  });

  it('drops a read that was still waiting its turn when a navigation came', async () => {
    const releases: ((value: unknown) => void)[] = [];
    const { seen, fire, bodiesAsked } = await attached({
      body: async () =>
        await new Promise(resolve => {
          releases.push(resolve);
        }),
    });
    icon(fire, 'r1', 'https://site.test/a.png');
    icon(fire, 'r2', 'https://site.test/b.png');
    const first = seen.read('https://site.test/a.png', 'L1');
    const second = seen.read('https://site.test/b.png', 'L1');
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(bodiesAsked()).toEqual(['r1']);
    fire('Page.frameNavigated', { frame: { id: 'MAIN', loaderId: 'L2' } });
    releases[0]?.({ body: Buffer.from([1]).toString('base64'), base64Encoded: true });
    expect(await first).toBeUndefined();
    expect(await second).toBeUndefined();
    expect(bodiesAsked()).toEqual(['r1']);
  });

  it('does not read a response that has not finished, or one that failed', async () => {
    const { seen, fire, bodiesAsked } = await attached();
    icon(fire, 'r1', 'https://site.test/a.png', { finish: false });
    expect(await seen.read('https://site.test/a.png', 'L1')).toBeUndefined();
    fire('Network.loadingFinished', { requestId: 'r1' });
    expect((await seen.read('https://site.test/a.png', 'L1'))?.tooLarge).toBe(false);
    icon(fire, 'r2', 'https://site.test/b.png', { finish: false });
    fire('Network.loadingFailed', { requestId: 'r2' });
    fire('Network.loadingFinished', { requestId: 'r2' });
    expect(await seen.read('https://site.test/b.png', 'L1')).toBeUndefined();
    expect(bodiesAsked()).toEqual(['r1']);
  });

  it('skips an icon Chrome no longer holds, with no network fallback', async () => {
    const { seen, fire, sent } = await attached({
      body: async () => {
        throw new Error('No resource with given identifier found');
      },
    });
    icon(fire, 'r1', 'https://site.test/a.png');
    expect(await seen.read('https://site.test/a.png', 'L1')).toBeUndefined();
    expect(
      sent.filter(call => call.method !== 'Network.getResponseBody').every(call => !/load|fetch/i.test(call.method)),
    ).toBe(true);
    const empty = await attached({ body: async () => ({}) });
    icon(empty.fire, 'r1', 'https://site.test/a.png');
    expect(await empty.seen.read('https://site.test/a.png', 'L1')).toBeUndefined();
  });

  it('answers only status 200 with an image type', async () => {
    const { seen, fire, bodiesAsked } = await attached();
    icon(fire, 'a', 'https://site.test/404.png', { status: 404 });
    icon(fire, 'b', 'https://site.test/page.png', { mime: 'text/html' });
    expect(await seen.read('https://site.test/404.png', 'L1')).toBeUndefined();
    expect(await seen.read('https://site.test/page.png', 'L1')).toBeUndefined();
    expect(bodiesAsked()).toEqual([]);
  });

  it('keys a redirected request by the address it started at, wherever it ended up', async () => {
    const { seen, fire } = await attached();
    icon(fire, 'r1', 'https://site.test/moved.png');
    fire('Network.requestWillBeSent', {
      requestId: 'r1',
      loaderId: 'L1',
      frameId: 'MAIN',
      type: 'Other',
      request: { url: 'https://cdn.test/final.png' },
      redirectResponse: { status: 302 },
    });
    expect((await seen.read('https://site.test/moved.png', 'L1'))?.tooLarge).toBe(false);
    expect(await seen.read('https://cdn.test/final.png', 'L1')).toBeUndefined();
  });

  it('reads one body at a time and keeps at most a few waiting', async () => {
    const releases: ((value: unknown) => void)[] = [];
    let running = 0;
    let most = 0;
    const { seen, fire } = await attached({
      body: async () => {
        running += 1;
        most = Math.max(most, running);
        return await new Promise(resolve => {
          releases.push(value => {
            running -= 1;
            resolve(value);
          });
        });
      },
    });
    const total = READS_MAX + 3;
    for (let n = 0; n < total; n += 1) icon(fire, `r${n}`, `https://site.test/${n}.png`);
    const reads = Array.from({ length: total }, (_, n) => seen.read(`https://site.test/${n}.png`, 'L1'));
    const ok = { body: Buffer.from([1]).toString('base64'), base64Encoded: true };
    for (let spins = 0; spins < 50 && releases.length < READS_MAX; spins += 1)
      await new Promise(resolve => setTimeout(resolve, 1));
    while (releases.length > 0) {
      releases.shift()?.(ok);
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    const answers = await Promise.all(reads);
    expect(most).toBe(1);
    expect(answers.filter(answer => answer !== undefined)).toHaveLength(READS_MAX);
  });

  it('keeps at most a bounded number of requests for a document, forgetting the oldest', async () => {
    const { seen, fire } = await attached();
    for (let n = 0; n <= SEEN_ICONS_MAX; n += 1) icon(fire, `r${n}`, `https://site.test/${n}.png`);
    expect(await seen.read('https://site.test/0.png', 'L1')).toBeUndefined();
    expect((await seen.read(`https://site.test/${SEEN_ICONS_MAX}.png`, 'L1'))?.tooLarge).toBe(false);
  });

  it('survives broken events and an address it cannot parse', async () => {
    const { seen, fire } = await attached();
    for (const event of [
      'Network.requestWillBeSent',
      'Network.responseReceived',
      'Network.dataReceived',
      'Network.loadingFinished',
      'Network.loadingFailed',
      'Page.frameNavigated',
    ])
      for (const bad of [undefined, null, 'nope', 5, {}, { requestId: 1 }, { frame: 'no' }]) fire(event, bad);
    icon(fire, 'r1', 'not an address');
    fire('Network.dataReceived', { requestId: 'r1', dataLength: -5 });
    expect(await seen.read('not an address', 'L1')).toBeUndefined();
    expect(await seen.read('https://site.test/a.png', 'L1')).toBeUndefined();
  });

  it('lets no event, however broken, throw into the page', async () => {
    const { fire } = await attached();
    const hostile = {
      get requestId(): string {
        throw new Error('boom');
      },
    };
    for (const event of [
      'Network.requestWillBeSent',
      'Network.responseReceived',
      'Network.dataReceived',
      'Page.frameNavigated',
    ])
      expect(() => fire(event, hostile)).not.toThrow();
  });

  it('is simply not watching a page whose session fails, and never throws', async () => {
    const failing = new SeenIcons({
      on: () => undefined,
      send: async () => {
        throw new Error('session closed');
      },
    });
    await failing.attach();
    expect(failing.loaderId()).toBeUndefined();
    expect(await failing.read('https://site.test/a.png', 'L1')).toBeUndefined();
  });
});

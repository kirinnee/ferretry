import { describe, expect, it } from 'bun:test';
import { FAVICON_LOCATE, FAVICON_PROBE } from '../../../daemon/worker/adapters/favicon-probe.ts';
import {
  FAVICON_MAX_BYTES,
  FAVICON_MAX_EDGE,
  FAVICON_MAX_URL_CHARS,
  checkFavicon,
  readingOf,
} from '../../../daemon/worker/favicon.ts';

/** Hand-built headers: what the checker reads is the header, so a test needs the header and nothing else. */
const be32 = (value: number): number[] => [
  (value >>> 24) & 255,
  (value >>> 16) & 255,
  (value >>> 8) & 255,
  value & 255,
];
const png = (width: number, height: number, extra = 0): Uint8Array =>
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
    ...new Array<number>(extra).fill(0),
  ]);
const ico = (edge: number, inner: Uint8Array): Uint8Array => {
  const offset = 6 + 16;
  const head = [
    0,
    0,
    1,
    0,
    1,
    0,
    edge,
    edge,
    0,
    0,
    1,
    0,
    32,
    0,
    inner.length & 255,
    (inner.length >> 8) & 255,
    0,
    0,
    offset,
    0,
    0,
    0,
  ];
  return Uint8Array.from([...head, ...inner]);
};
const jpeg = (width: number, height: number): Uint8Array =>
  Uint8Array.from([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0,
    4,
    0,
    0,
    0xff,
    0xc0,
    0,
    11,
    8,
    height >> 8,
    height & 255,
    width >> 8,
    width & 255,
    1,
    1,
    0x11,
    0,
  ]);
const webpX = (width: number, height: number): Uint8Array => {
  const w = width - 1;
  const h = height - 1;
  return Uint8Array.from([
    0x52,
    0x49,
    0x46,
    0x46,
    30,
    0,
    0,
    0,
    0x57,
    0x45,
    0x42,
    0x50,
    0x56,
    0x50,
    0x38,
    0x58,
    10,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    w & 255,
    (w >> 8) & 255,
    (w >> 16) & 255,
    h & 255,
    (h >> 8) & 255,
    (h >> 16) & 255,
  ]);
};
const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

describe('what the worker lets through as a tab icon', () => {
  it('accepts a small PNG, ICO, JPEG and WebP and names each by its bytes', () => {
    expect(checkFavicon(png(32, 32))).toEqual({ mime: 'image/png' });
    expect(checkFavicon(ico(32, png(32, 32)))).toEqual({ mime: 'image/x-icon' });
    expect(checkFavicon(jpeg(48, 48))).toEqual({ mime: 'image/jpeg' });
    expect(checkFavicon(webpX(64, 64))).toEqual({ mime: 'image/webp' });
  });

  it('refuses SVG, GIF, HTML and anything it does not know, however the page labelled it', () => {
    const text = (value: string): Uint8Array => new TextEncoder().encode(value);
    expect(checkFavicon(text('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>'))).toEqual({
      why: 'unsupported',
    });
    expect(checkFavicon(text('GIF89a\u0001\u0000\u0001\u0000'))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(text('<!doctype html><title>x</title>'))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(new Uint8Array(0))).toEqual({ why: 'unavailable' });
  });

  it('refuses a file over the byte limit, even a real image', () => {
    expect(checkFavicon(png(16, 16, FAVICON_MAX_BYTES))).toEqual({ why: 'too-large' });
    expect(checkFavicon(png(16, 16, FAVICON_MAX_BYTES - 33 - 1))).toEqual({ mime: 'image/png' });
  });

  it('refuses a small file that declares a huge picture (a decode bomb), for every type', () => {
    const big = FAVICON_MAX_EDGE + 1;
    expect(checkFavicon(png(30000, 30000))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(png(big, 16))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(png(0, 16))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(jpeg(30000, 30000))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(webpX(16384, 16384))).toEqual({ why: 'unsupported' });
    // An ICO whose directory says 32 px but whose PNG inside says otherwise is judged by the PNG.
    expect(checkFavicon(ico(32, png(30000, 30000)))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(ico(32, png(32, 32)))).toEqual({ mime: 'image/x-icon' });
  });

  it('refuses an ICO whose picture lies outside the file, or whose directory is empty or absurd', () => {
    const inner = png(16, 16);
    const bad = Uint8Array.from(ico(16, inner));
    bad[18] = 250; // the picture's offset points past the end
    expect(checkFavicon(bad)).toEqual({ why: 'unsupported' });
    expect(checkFavicon(Uint8Array.from([0, 0, 1, 0, 0, 0, 0, 0]))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(Uint8Array.from([0, 0, 1, 0, 200, 0, 0, 0]))).toEqual({ why: 'unsupported' });
  });
});

describe('the other picture layouts', () => {
  const riff = (chunk: string, body: number[]): Uint8Array =>
    Uint8Array.from([
      0x52,
      0x49,
      0x46,
      0x46,
      40,
      0,
      0,
      0,
      0x57,
      0x45,
      0x42,
      0x50,
      ...[...chunk].map(c => c.charCodeAt(0)),
      10,
      0,
      0,
      0,
      ...body,
    ]);

  it('reads a lossless and a lossy WebP’s own size, and refuses one it cannot read or that is too big', () => {
    const lossless = (w: number, h: number): Uint8Array => {
      const bits = (w - 1) | ((h - 1) << 14);
      return riff('VP8L', [0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >>> 24) & 255]);
    };
    const lossy = (w: number, h: number): Uint8Array =>
      riff('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, w & 255, w >> 8, h & 255, h >> 8]);
    expect(checkFavicon(lossless(32, 32))).toEqual({ mime: 'image/webp' });
    expect(checkFavicon(lossless(1000, 1000))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(lossy(48, 48))).toEqual({ mime: 'image/webp' });
    expect(checkFavicon(lossy(5000, 5000))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(riff('ANIM', [0, 0, 0, 0]))).toEqual({ why: 'unsupported' });
    expect(checkFavicon(riff('VP8L', [0x00, 0, 0, 0, 0]))).toEqual({ why: 'unsupported' });
  });

  it('walks a JPEG past filler and other segments to its frame header, and refuses one with none', () => {
    const filler = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 16, 0, 16, 1, 1, 0x11, 0,
    ]);
    expect(checkFavicon(filler)).toEqual({ mime: 'image/jpeg' });
    expect(
      checkFavicon(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xda, 0, 1, 1, 1, 1, 1, 1, 1])),
    ).toEqual({ why: 'unsupported' });
    expect(
      checkFavicon(Uint8Array.from([0xff, 0xd8, 0xff, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88])),
    ).toEqual({ why: 'unsupported' });
    expect(checkFavicon(Uint8Array.from([0xff, 0xd8, 0xff]))).toEqual({ why: 'unsupported' });
  });
});

describe('what the worker believes of the page’s answer', () => {
  it('turns good bytes into a data: URL typed by the bytes, not by anything the page said', () => {
    const reading = readingOf({ ok: true, b64: b64(png(16, 16)), mime: 'image/svg+xml', type: 'text/html' });
    expect(reading.favicon).toStartWith('data:image/png;base64,');
    expect((reading.favicon ?? '').length).toBeLessThanOrEqual(FAVICON_MAX_URL_CHARS);
    expect(reading.faviconWhy).toBeUndefined();
  });

  it('gives a reason, never an icon, for every answer that is not exactly good bytes', () => {
    expect(readingOf(undefined)).toEqual({ faviconWhy: 'unavailable' });
    expect(readingOf('data:image/png;base64,AAAA')).toEqual({ faviconWhy: 'unavailable' });
    expect(readingOf({ ok: false, why: 'none' })).toEqual({ faviconWhy: 'none' });
    expect(readingOf({ ok: false, why: 'too-large' })).toEqual({ faviconWhy: 'too-large' });
    expect(readingOf({ ok: false, why: '<script>' })).toEqual({ faviconWhy: 'unavailable' });
    expect(readingOf({ ok: true })).toEqual({ faviconWhy: 'unavailable' });
    expect(readingOf({ ok: true, b64: 42 })).toEqual({ faviconWhy: 'unavailable' });
    expect(readingOf({ ok: true, b64: '"><script>alert(1)</script>' })).toEqual({ faviconWhy: 'unsupported' });
    expect(readingOf({ ok: true, b64: 'A'.repeat(FAVICON_MAX_URL_CHARS) })).toEqual({ faviconWhy: 'too-large' });
    expect(readingOf({ ok: true, b64: b64(new TextEncoder().encode('<svg/>')) })).toEqual({
      faviconWhy: 'unsupported',
    });
  });
});

describe('the probe the worker runs inside the page', () => {
  it('puts the implicit /favicon.ico on the document’s own address and an explicit link on the document’s base', () => {
    expect(FAVICON_LOCATE).toContain('link === null ? document.URL : document.baseURI');
    expect(FAVICON_LOCATE).not.toContain('fetch(');
    expect(FAVICON_LOCATE).not.toContain('${');
  });

  it('is one fixed expression: no cookies, no referrer, a clock, and a read capped at the byte limit', () => {
    expect(FAVICON_PROBE).toContain("credentials: 'omit'");
    expect(FAVICON_PROBE).toContain("referrerPolicy: 'no-referrer'");
    expect(FAVICON_PROBE).toContain('AbortController');
    expect(FAVICON_PROBE).toContain(`const cap = ${FAVICON_MAX_BYTES}`);
    expect(FAVICON_PROBE).not.toContain('${');
  });
});

describe('the background look at a page’s icon', () => {
  const settle = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  };

  it('answers nothing at first, never waits, and carries the icon on the next status', async () => {
    const { FaviconCache } = await import('../../../daemon/worker/favicon.ts');
    let release: (value: { favicon: string }) => void = () => undefined;
    let looks = 0;
    const cache = new FaviconCache(
      () => 0,
      () => {
        looks += 1;
        return new Promise(resolve => {
          release = resolve;
        });
      },
    );
    expect(cache.of('https://a.test/')).toEqual({});
    expect(cache.of('https://a.test/')).toEqual({});
    expect(looks).toBe(1);
    release({ favicon: 'data:image/png;base64,AAAA' });
    await settle();
    expect(cache.of('https://a.test/')).toEqual({ favicon: 'data:image/png;base64,AAAA' });
    expect(looks).toBe(1);
  });

  it('asks again on a new address, and drops the old page’s icon rather than show it on the new page', async () => {
    const { FaviconCache } = await import('../../../daemon/worker/favicon.ts');
    let next: { favicon: string } = { favicon: 'data:image/png;base64,AAAA' };
    const cache = new FaviconCache(
      () => 0,
      async () => next,
    );
    cache.of('https://a.test/');
    await settle();
    expect(cache.of('https://a.test/').favicon).toBe('data:image/png;base64,AAAA');
    next = { favicon: 'data:image/png;base64,BBBB' };
    expect(cache.of('https://b.test/')).toEqual({});
    await settle();
    expect(cache.of('https://b.test/').favicon).toBe('data:image/png;base64,BBBB');
  });

  it('leaves a missing icon alone for a minute, then looks once more; a throwing look is "unavailable"', async () => {
    const { FaviconCache, FAVICON_RETRY_MS } = await import('../../../daemon/worker/favicon.ts');
    let now = 0;
    let looks = 0;
    const cache = new FaviconCache(
      () => now,
      async () => {
        looks += 1;
        throw new Error('page gone');
      },
    );
    cache.of('https://a.test/');
    await settle();
    expect(cache.of('https://a.test/')).toEqual({ faviconWhy: 'unavailable' });
    now = FAVICON_RETRY_MS - 1;
    cache.of('https://a.test/');
    expect(looks).toBe(1);
    now = FAVICON_RETRY_MS + 1;
    cache.of('https://a.test/');
    expect(looks).toBe(2);
  });
});

describe('reading through DevTools', () => {
  const wait = async <T>(_ms: number, work: Promise<T>): Promise<T> => await work;
  const port = (answers: Record<string, unknown>, calls: string[] = []) => ({
    send: async (method: string, _params: Readonly<Record<string, unknown>>) => {
      calls.push(method);
      const answer = answers[method];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  const PNG16 = Buffer.from(
    Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 16, 0, 0, 0, 16, 8,
      6, 0, 0, 0, 0, 0, 0, 0,
    ]),
  ).toString('base64');

  it('asks the main frame for an isolated world and runs the one fixed probe there', async () => {
    const { readFaviconVia } = await import('../../../daemon/worker/adapters/favicon-read.ts');
    const calls: string[] = [];
    const sent: unknown[] = [];
    const told: string[] = [];
    const reading = await readFaviconVia(
      {
        send: async (method, params) => {
          calls.push(method);
          sent.push(params);
          if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'F1' } } };
          if (method === 'Page.createIsolatedWorld') return { executionContextId: 7 };
          if ((params as { expression?: string }).expression === FAVICON_LOCATE)
            return { result: { value: { href: 'https://site.test/favicon.ico' } } };
          return { result: { value: { ok: true, b64: PNG16 } } };
        },
      },
      wait,
      { expect: url => told.push(`expect ${url}`), done: () => told.push('done') },
    );
    expect(calls).toEqual(['Page.getFrameTree', 'Page.createIsolatedWorld', 'Runtime.evaluate', 'Runtime.evaluate']);
    expect(sent[1]).toMatchObject({ frameId: 'F1', worldName: 'ferretry-favicon' });
    expect(sent[2]).toMatchObject({ contextId: 7, expression: FAVICON_LOCATE, returnByValue: true });
    expect(sent[3]).toMatchObject({ contextId: 7, expression: FAVICON_PROBE, awaitPromise: true, returnByValue: true });
    // The worker is told which address is about to be asked for, before the request, and when it is over.
    expect(told).toEqual(['expect https://site.test/favicon.ico', 'done']);
    expect(reading.favicon).toStartWith('data:image/png;base64,');
  });

  it('says "unavailable" when there is no frame or no world, and the page’s own reason when it names no icon', async () => {
    const { readFaviconVia } = await import('../../../daemon/worker/adapters/favicon-read.ts');
    const told: string[] = [];
    const watch = { expect: (url: string) => told.push(url), done: () => told.push('done') };
    expect(await readFaviconVia(port({ 'Page.getFrameTree': {} }), wait, watch)).toEqual({ faviconWhy: 'unavailable' });
    expect(
      await readFaviconVia(
        port({ 'Page.getFrameTree': { frameTree: { frame: { id: 'F' } } }, 'Page.createIsolatedWorld': {} }),
        wait,
        watch,
      ),
    ).toEqual({ faviconWhy: 'unavailable' });
    const world = {
      'Page.getFrameTree': { frameTree: { frame: { id: 'F' } } },
      'Page.createIsolatedWorld': { executionContextId: 1 },
    };
    const locate = (value: unknown) => port({ ...world, 'Runtime.evaluate': { result: { value } } });
    expect(await readFaviconVia(locate({ why: 'none' }), wait, watch)).toEqual({ faviconWhy: 'none' });
    expect(await readFaviconVia(locate({ why: '<b>' }), wait, watch)).toEqual({ faviconWhy: 'unavailable' });
    expect(await readFaviconVia(locate(undefined), wait, watch)).toEqual({ faviconWhy: 'unavailable' });
    expect(await readFaviconVia(port({ ...world, 'Runtime.evaluate': { exceptionDetails: {} } }), wait, watch)).toEqual(
      {
        faviconWhy: 'unavailable',
      },
    );
    // None of those asked the network for anything, so the worker was told of nothing.
    expect(told).toEqual([]);
  });

  it('tells the worker about the one request around it, even when the probe fails, and about none for a data: icon', async () => {
    const { readFaviconVia } = await import('../../../daemon/worker/adapters/favicon-read.ts');
    const told: string[] = [];
    const watch = { expect: (url: string) => told.push(url), done: () => told.push('done') };
    const world = {
      'Page.getFrameTree': { frameTree: { frame: { id: 'F' } } },
      'Page.createIsolatedWorld': { executionContextId: 1 },
    };
    const answers = (probe: unknown) => {
      let call = 0;
      return {
        send: async (method: string) => {
          if (method in world) return world[method as keyof typeof world];
          call += 1;
          if (call === 1) return { result: { value: { href: 'https://site.test/i.png' } } };
          if (probe instanceof Error) throw probe;
          return probe;
        },
      };
    };
    expect(await readFaviconVia(answers({ result: { value: { ok: true, b64: '<script>' } } }), wait, watch)).toEqual({
      faviconWhy: 'unsupported',
    });
    expect(told).toEqual(['https://site.test/i.png', 'done']);
    told.length = 0;
    await expect(readFaviconVia(answers(new Error('the page did not answer in time')), wait, watch)).rejects.toThrow();
    expect(told).toEqual(['https://site.test/i.png', 'done']);
    told.length = 0;
    expect(
      await readFaviconVia(
        {
          send: async (method: string) =>
            method in world
              ? world[method as keyof typeof world]
              : { result: { value: { href: 'data:image/png;base64,AAAA' } } },
        },
        wait,
        watch,
      ),
    ).toEqual({ faviconWhy: 'unavailable' });
    expect(told).toEqual([]);
  });
});

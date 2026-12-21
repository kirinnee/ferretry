import { describe, expect, it } from 'bun:test';
import {
  SEEN_ICONS_MAX,
  SeenIcons,
  type SeenRequestLike,
  type SeenResponseLike,
} from '../../../daemon/worker/adapters/favicon-seen.ts';
import { FAVICON_MAX_BYTES } from '../../../daemon/worker/favicon.ts';

/** What Chrome already fetched for a page, as the worker keeps it. */
const request = (
  url: string,
  options: { type?: string; from?: SeenRequestLike | null; wire?: number } = {},
): SeenRequestLike => ({
  url: () => url,
  resourceType: () => options.type ?? 'other',
  redirectedFrom: () => options.from ?? null,
  sizes: async () => ({ responseBodySize: options.wire ?? 100 }),
});
const response = (
  from: SeenRequestLike,
  options: { status?: number; mime?: string; body?: Uint8Array | Error; failFinish?: boolean } = {},
): SeenResponseLike => ({
  status: () => options.status ?? 200,
  headers: () => ({ 'content-type': options.mime ?? 'image/png' }),
  request: () => from,
  finished: async () => {
    if (options.failFinish === true) throw new Error('page closed');
  },
  body: async () => {
    if (options.body instanceof Error) throw options.body;
    return options.body ?? Uint8Array.from([1, 2, 3]);
  },
});

describe('what Chrome already fetched for a page', () => {
  it('keeps the body of an icon fetch (type other, image/*), by the address it was asked for, a fragment aside', async () => {
    const seen = new SeenIcons();
    await seen.note(response(request('https://site.test/a.png')));
    expect(seen.get('https://site.test/a.png')).toEqual({
      bytes: Uint8Array.from([1, 2, 3]),
      tooLarge: false,
    });
    expect(seen.get('https://site.test/a.png#frag')?.tooLarge).toBe(false);
    expect(seen.get('https://site.test/b.png')).toBeUndefined();
    expect(seen.get('not an address')).toBeUndefined();
  });

  it('keeps nothing for a response that is not an icon fetch: another status, another resource type, a non-image type', async () => {
    const seen = new SeenIcons();
    await seen.note(response(request('https://site.test/404.png'), { status: 404 }));
    await seen.note(response(request('https://site.test/302.png'), { status: 302 }));
    await seen.note(response(request('https://site.test/page.png', { type: 'image' })));
    await seen.note(response(request('https://site.test/x.png', { type: 'fetch' })));
    await seen.note(response(request('https://site.test/doc'), { mime: 'text/html' }));
    for (const name of ['404.png', '302.png', 'page.png', 'x.png', 'doc'])
      expect(seen.get(`https://site.test/${name}`)).toBeUndefined();
  });

  it('keys a redirected fetch by the address it started at, wherever it ended up', async () => {
    const seen = new SeenIcons();
    const start = request('https://site.test/moved.png');
    const middle = request('https://site.test/again.png', { from: start });
    await seen.note(response(request('https://cdn.test/final.png', { from: middle })));
    expect(seen.get('https://site.test/moved.png')?.tooLarge).toBe(false);
    expect(seen.get('https://cdn.test/final.png')).toBeUndefined();
  });

  it('marks a body larger than the limit "too large" without reading it, whether the wire size or the body says so', async () => {
    const seen = new SeenIcons();
    const unread = response(request('https://site.test/big.png', { wire: FAVICON_MAX_BYTES + 1 }), {
      body: new Error('must not be read'),
    });
    await seen.note(unread);
    expect(seen.get('https://site.test/big.png')).toMatchObject({ tooLarge: true, bytes: new Uint8Array() });
    await seen.note(
      response(request('https://site.test/inflated.png', { wire: 10 }), {
        body: new Uint8Array(FAVICON_MAX_BYTES + 1),
      }),
    );
    expect(seen.get('https://site.test/inflated.png')?.tooLarge).toBe(true);
  });

  it('keeps nothing, and never throws, when the response cannot be read', async () => {
    const seen = new SeenIcons();
    await seen.note(response(request('https://site.test/a.png'), { failFinish: true }));
    await seen.note(response(request('https://site.test/b.png'), { body: new Error('evicted') }));
    await seen.note(response(request('not an address')));
    for (const name of ['a.png', 'b.png']) expect(seen.get(`https://site.test/${name}`)).toBeUndefined();
  });

  it('forgets the oldest past the limit, and a fetch seen again replaces the old one', async () => {
    const seen = new SeenIcons();
    for (let index = 0; index < SEEN_ICONS_MAX + 2; index += 1)
      await seen.note(response(request(`https://site.test/${index}.png`)));
    expect(seen.get('https://site.test/0.png')).toBeUndefined();
    expect(seen.get('https://site.test/1.png')).toBeUndefined();
    expect(seen.get(`https://site.test/${SEEN_ICONS_MAX + 1}.png`)).toBeDefined();
    await seen.note(response(request('https://site.test/5.png'), { body: Uint8Array.from([9]) }));
    expect(seen.get('https://site.test/5.png')?.bytes).toEqual(Uint8Array.from([9]));
  });
});

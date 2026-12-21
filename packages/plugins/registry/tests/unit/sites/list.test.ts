import { describe, expect, test } from 'bun:test';
import { siteAddress } from '../../../daemon/lib/sites/address.ts';
import { SiteList } from '../../../daemon/lib/sites/list.ts';
import { fakeWeb, LIST_URL, page, serverLine } from './support.ts';

const site = await siteAddress('https://market.example.org');
const open = new AbortController().signal;
const NOW = Date.parse('2026-12-20T20:00:00Z');

describe('one site as one Find list', () => {
  test('is named by its host, public, never signed, and says it is reading until it has read', async () => {
    const list = new SiteList(site, fakeWeb({}).web, () => NOW);
    expect(list).toMatchObject({ name: 'market.example.org', type: 'public' });
    expect('read' in list).toBe(false);
    expect(list.status()).toEqual({
      id: site.id,
      name: 'market.example.org',
      address: LIST_URL,
      state: 'reading',
      rows: 0,
    });
  });
  test('a site of one page is on, with its rows and when it was read', async () => {
    const list = new SiteList(
      site,
      fakeWeb({ [LIST_URL]: page([serverLine('io.example/a'), serverLine('io.example/b')]) }).web,
      () => NOW,
    );
    const read = await list.page(undefined, open);
    expect(read.entries.map(entry => entry.key)).toEqual(['io.example/a', 'io.example/b']);
    expect(read.next).toBeUndefined();
    expect(list.status()).toMatchObject({ state: 'on', rows: 2, readAt: '2026-12-20T20:00:00.000Z' });
    expect(list.status().note).toBeUndefined();
  });
  test('a site of several pages hands Find one page at a time and counts what it read', async () => {
    const second = new URL(LIST_URL);
    second.searchParams.set('cursor', 'a b:c');
    const { web } = fakeWeb({
      [LIST_URL]: page([serverLine('io.example/a')], 'a b:c'),
      [second.href]: page([serverLine('io.example/b')]),
    });
    const list = new SiteList(site, web, () => NOW);
    const first = await list.page(undefined, open);
    expect(first.next).toBeDefined();
    expect(list.status().state).toBe('reading');
    const last = await list.page(first.next, open);
    expect(last.next).toBeUndefined();
    expect(list.status()).toMatchObject({ state: 'on', rows: 2 });
  });
  test('a site that never ends is read as far as the limits allow, and says so', async () => {
    const answers: Record<string, string> = { [LIST_URL]: page([serverLine('io.example/a')], 'c0') };
    for (let at = 0; at < 30; at += 1) answers[`${LIST_URL}?cursor=c${String(at)}`] = page([], `c${String(at + 1)}`);
    const list = new SiteList(site, fakeWeb(answers).web, () => NOW);
    let cursor: string | undefined;
    let pages = 0;
    do {
      const read = await list.page(cursor, open);
      cursor = read.next;
      pages += 1;
    } while (cursor !== undefined);
    expect(pages).toBe(20);
    expect(list.status()).toMatchObject({
      state: 'on',
      note: 'This site lists more than is read here; the first part is shown.',
    });
  });
  test('a row limit ends the read too', async () => {
    const many = Array.from({ length: 4_000 }, (_, at) => serverLine(`io.example/s${String(at)}`));
    const { web } = fakeWeb({ [LIST_URL]: page(many, 'more'), [`${LIST_URL}?cursor=more`]: page(many, 'more2') });
    const list = new SiteList(site, web, () => NOW);
    const first = await list.page(undefined, open);
    const second = await list.page(first.next, open);
    expect(second.next).toBeUndefined();
    expect(list.status().note).toMatch(/more than is read/u);
  });
  test('a failed read says why and throws, so Find keeps its older rows; the next good read clears it', async () => {
    let answer: string | number = 404;
    const web = {
      get: async () => ({
        url: LIST_URL,
        status: typeof answer === 'number' ? answer : 200,
        headers: {},
        body: new TextEncoder().encode(typeof answer === 'string' ? answer : ''),
      }),
    };
    const list = new SiteList(site, web, () => NOW);
    await expect(list.page(undefined, open)).rejects.toThrow('There is no v0.1/servers file');
    expect(list.status()).toMatchObject({ state: 'failed', note: 'There is no v0.1/servers file at this address.' });
    answer = page([serverLine('io.example/a')]);
    await list.page(undefined, open);
    expect(list.status()).toMatchObject({ state: 'on' });
    expect(list.status().note).toBeUndefined();
    answer = 500;
    await expect(list.page(undefined, open)).rejects.toThrow();
    expect(list.status()).toMatchObject({ state: 'failed', rows: 1, readAt: '2026-12-20T20:00:00.000Z' });
  });
  test('a stopped read, a foreign cursor or an unexpected error are refused plainly', async () => {
    const list = new SiteList(site, fakeWeb({ [LIST_URL]: page([]) }).web, () => NOW);
    const stopped = new AbortController();
    stopped.abort();
    await expect(list.page(undefined, stopped.signal)).rejects.toThrow('The read was stopped.');
    await expect(list.page('nope', open)).rejects.toThrow('asked from a place it never gave');
    await expect(list.page('-1:0:', open)).rejects.toThrow('asked from a place it never gave');
    const broken = new SiteList(
      site,
      {
        get: async () => {
          throw new TypeError('x');
        },
      },
      () => NOW,
    );
    await expect(broken.page(undefined, open)).rejects.toThrow();
    expect(broken.status().note).toMatch(/could not be reached safely/u);
    const odd = new SiteList(
      site,
      {
        get: async () => ({
          url: LIST_URL,
          headers: {},
          body: new Uint8Array(),
          get status(): never {
            throw new RangeError('x');
          },
        }),
      },
      () => NOW,
    );
    await expect(odd.page(undefined, open)).rejects.toThrow();
    expect(odd.status().note).toBe('This site could not be read.');
  });
});

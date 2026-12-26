import { describe, expect, it } from 'bun:test';
import {
  AGENDA_QUERY,
  ASK_LIST,
  ASK_ONE,
  ME_QUERY,
  ferretQuery,
  peekAskPage,
  queryKey,
  readAsk,
  readAskPage,
  readAskTabs,
} from '../../../app/lib/ask-find.ts';
import { askWorld, full, page, row, tabsPage } from '../../support/app/ask-world.ts';

describe('the queries', () => {
  it('asks for one page of 25 open items, never for a topic or a request, in a fixed order', () => {
    const type = 'task,yesno,permission,choice,review,notice,reply,form,input,agenda'.split(',');
    expect(AGENDA_QUERY).toEqual({ state: ['open'], type, requests: 'none', sort: '-urgency', limit: 25 });
    expect(ME_QUERY.in).toBe('me');
    expect(ME_QUERY.requests).toBe('none');
    expect(ferretQuery('f1')).toEqual({
      state: ['open'],
      type,
      in: 'ferret:f1',
      requests: 'none',
      sort: '-urgency',
      limit: 25,
    });
  });

  it('names a query the same way whatever order its keys were written in, and never by its cursor', () => {
    expect(queryKey({ sort: '-at', state: ['open'], cursor: 'c1' })).toBe(queryKey({ state: ['open'], sort: '-at' }));
    expect(queryKey({ type: ['task', 'notice'], limit: 5, in: 'me' })).toBe(
      '{"in":"me","limit":"5","type":"task,notice"}',
    );
  });
});

describe('reading a page', () => {
  it('reads the first page with the query as the request’s query string, then a 304 as unchanged', async () => {
    const world = askWorld({ '': page([row(1), row(2)]) });
    const client = world.client();
    const first = await readAskPage(client, AGENDA_QUERY);
    expect(first.page.rows.map(each => String(each.id))).toEqual(['A1', 'A2']);
    expect(first.unchanged).toBe(false);
    expect(world.daemon.asked[0]?.query).toEqual({
      limit: '25',
      requests: 'none',
      sort: '-urgency',
      state: 'open',
      type: 'task,yesno,permission,choice,review,notice,reply,form,input,agenda',
    });
    const again = await readAskPage(world.client(), AGENDA_QUERY);
    expect(again.unchanged).toBe(true);
    expect(again.page.rows).toHaveLength(2);
  });

  it('sends the cursor of a later page', async () => {
    const world = askWorld({ c2: page([row(3)]) });
    await readAskPage(world.client(), { ...AGENDA_QUERY, cursor: 'c2', type: ['task'] });
    expect(world.daemon.asked[0]?.query).toEqual({
      cursor: 'c2',
      limit: '25',
      requests: 'none',
      sort: '-urgency',
      state: 'open',
      type: 'task',
    });
  });

  it('refuses a page that is not a page', async () => {
    const world = askWorld({ '': { nope: true } as never });
    await expect(readAskPage(world.client(), AGENDA_QUERY)).rejects.toThrow();
  });
});

describe('peeking at the held page', () => {
  it('has nothing before a read, then the page that was read, with no request', async () => {
    const world = askWorld({ '': page([row(1)]) });
    expect(await peekAskPage(world.client(), AGENDA_QUERY)).toBeUndefined();
    await readAskPage(world.client(), AGENDA_QUERY);
    const asked = world.daemon.asked.length;
    const held = await peekAskPage(world.client(), AGENDA_QUERY);
    expect(held?.page.rows.map(each => String(each.id))).toEqual(['A1']);
    expect(typeof held?.savedAt).toBe('number');
    expect(world.daemon.asked).toHaveLength(asked);
  });

  it('treats a held page that no longer parses as a miss', async () => {
    const world = askWorld({ '': { junk: 1 } as never });
    // The read fails to parse, but the bytes were held by the route's etag read first.
    await readAskPage(world.client(), AGENDA_QUERY).catch(() => undefined);
    expect(await peekAskPage(world.client(), AGENDA_QUERY)).toBeUndefined();
  });
});

describe('one ask', () => {
  it('reads one whole ask by id', async () => {
    const world = askWorld();
    world.daemon.asks.A4 = full(4);
    const ask = await readAsk(world.client(), 'A4');
    expect(String(ask.id)).toBe('A4');
    expect(world.daemon.asked.at(-1)).toMatchObject({ route: ASK_ONE, params: { ask: 'A4' } });
  });

  it('reads the ferret’s tabs of one ask page by page, and joins a tab that a page cut', async () => {
    const world = askWorld();
    world.daemon.children['A4/tabs'] = tabsPage([{ tab: 'Where we are', body: 'one ', offset: 0 }], 'c2');
    world.daemon.children['A4/tabs/c2'] = tabsPage([
      { tab: 'Where we are', body: 'two', offset: 4 },
      { tab: 'Numbers', body: '3' },
    ]);
    expect(await readAskTabs(world.client(), 'A4')).toEqual([
      { name: 'Where we are', body: 'one two' },
      { name: 'Numbers', body: '3' },
    ]);
  });

  it('names the two routes the app reads', () => {
    expect([ASK_LIST, ASK_ONE]).toEqual(['GET /v1/agenda/asks', 'GET /v1/agenda/asks/:ask']);
  });
});

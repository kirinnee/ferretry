/**
 * Review round 7 of the topics and agendas (PR 3520), over real SQLite. TEXT IS LOSSLESS: the contract refuses a NUL character in any
 * stored text, with a sentence and a 400; and an item that ALREADY holds one (written before the rule) reads back byte for byte on
 * every path (the topic read, a context-only whole write, the tabs of Find, the list heads) because no stored body is read by a SQL
 * text function, which stops at the NUL.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import {
  AskDocumentSchema,
  type AsksApiV2,
  RaiseInputSchema,
  RequestLine,
  TopicBodySchema,
  oneOffKey,
  sweepRequests,
} from '../../../../contract/v2/index.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { readerOf, write } from '../../../support/daemon/find-rig.ts';
import { human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = () => new Date().toISOString();
const WITH_NUL = 'first\u0000remaining';

let rig: AsksRig;
let topics: TopicsService;
let call: ReturnType<typeof routeDispatcher>;

beforeAll(async () => {
  rig = await asksRig({ now: NOW });
  topics = new TopicsService({
    store: rig.store(),
    asks: rig.service(),
    clock: { now: NOW },
    publish: { changed: () => undefined },
    activity: ((key: string) => (key === 'board' ? { runningOn: async () => 0 } : { active: async () => [] })) as never,
  });
  call = routeDispatcher(topicRoutes(topics, undefined, false));
});
afterAll(async () => await rig.dispose());

const send = async (method: string, path: string, body?: unknown) =>
  await call({
    method,
    path,
    query: [],
    headers: human as never,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const storedHex = async (id: string) =>
  await rig
    .db()
    .read<{ readonly bytes: string }>('SELECT hex(CAST(body AS BLOB)) AS bytes FROM ask_tabs WHERE ask_id = ?', [
      Number(id.slice(1)),
    ]);

/** An old item whose first tab holds a NUL: stored as an earlier build stored it (the rule did not exist). */
const oldItemWithNul = async (name: string, body = WITH_NUL) => {
  const id = await rig
    .service()
    .view('old-plugin')
    .raise(
      {
        kind: 'notice',
        title: 'Old',
        why: 'Previously stored',
        tabs: [{ name: 'Samples', body: 'x' }],
        raisedBy: 'daemon',
      },
      { requestId: `r7-${name}` },
    );
  await write(rig, [{ sql: 'UPDATE ask_tabs SET body = ? WHERE ask_id = ?', params: [body, Number(id.slice(1))] }]);
  return id;
};
const hexOf = (text: string) => Buffer.from(text, 'utf8').toString('hex').toUpperCase();

test('an old topic whose tab holds a NUL reads back every byte; a context-only whole write is refused with the sentence and keeps every byte', async () => {
  const id = await oldItemWithNul('read');
  const before = jsonBody(await send('GET', `/v1/topics/${id}`)) as {
    etag: string;
    topic: { tabs: { id: string; title: string; type: string; body: string }[] };
  };
  expect(before.topic.tabs[0]?.body).toBe(WITH_NUL);
  // The whole document goes back as it was read: the rule says a NUL is not stored, so the write is refused (and says where), and not one
  // stored byte is lost, which is what the old read-then-write did silently.
  const whole = { ...before.topic, context: 'New context only.' };
  const refused = await send('PUT', `/v1/topics/${id}`, { etag: before.etag, topic: whole });
  expect(refused.status).toBe(400);
  expect(JSON.stringify(jsonBody(refused))).toContain('NUL character (U+0000)');
  expect(await storedHex(id)).toMatchObject({ ok: true, value: [{ bytes: hexOf(WITH_NUL) }] });
  expect(
    (jsonBody(await send('GET', `/v1/topics/${id}`)) as { topic: { tabs: { body: string }[] } }).topic.tabs[0]?.body,
  ).toBe(WITH_NUL);
  // The owner takes the NUL out by hand, which is a change they made and see: that write is kept exactly.
  const cleaned = { ...whole, tabs: [{ ...before.topic.tabs[0], body: 'firstremaining' }] };
  expect((await send('PUT', `/v1/topics/${id}`, { etag: before.etag, topic: cleaned })).status).toBe(200);
  expect(await storedHex(id)).toMatchObject({ ok: true, value: [{ bytes: hexOf('firstremaining') }] });
});

test('a tab body past one chunk, cut inside a character and holding a NUL, comes back whole through the topic and through Find', async () => {
  const long = `a\u0000${'世'.repeat(180_000)}`;
  const id = await oldItemWithNul('long', long);
  const read = jsonBody(await send('GET', `/v1/topics/${id}`)) as { topic: { tabs: { body: string }[] } };
  expect(read.topic.tabs[0]?.body).toBe(long);
  let body = '';
  let cursor: string | undefined;
  do {
    const page = await readerOf(rig).child(id as never, 'tabs', cursor === undefined ? {} : { cursor });
    for (const row of page.rows as readonly { body: string }[]) body += row.body;
    cursor = page.next ?? undefined;
  } while (cursor !== undefined);
  expect(body).toBe(long);
});

test('an old ask whose why holds a NUL lists with its whole head', async () => {
  const id = await rig
    .service()
    .view('old-plugin')
    .raise({ kind: 'notice', title: 'Old why', why: 'placeholder', raisedBy: 'daemon' }, { requestId: 'r7-why' });
  await write(rig, [{ sql: 'UPDATE asks SET why = ? WHERE id = ?', params: [WITH_NUL, Number(id.slice(1))] }]);
  const found = await readerOf(rig).find('old-plugin', { state: ['open'], limit: 200 } as never);
  const row = (found.rows as readonly { id: string; summary?: string }[]).find(each => each.id === id);
  expect(row?.summary).toBe(WITH_NUL);
});

test('a NUL in any stored text is refused with a sentence, by the contract and by the route (400)', async () => {
  const sentence = 'NUL character (U+0000)';
  const topic = { title: 'T', premise: 'p', context: '', tabs: [] as unknown[] };
  const each = (field: string, change: object) => ({ field, change });
  const cases = [
    each('title', { title: `a${'\u0000'}b` }),
    each('premise', { premise: 'a\u0000b' }),
    each('context', { context: 'a\u0000b' }),
    each('tab title', { tabs: [{ id: 'one', title: 'a\u0000b', type: 'summary', body: 'x' }] }),
    each('tab type', { tabs: [{ id: 'one', title: 'One', type: 'a\u0000b', body: 'x' }] }),
    each('tab body', { tabs: [{ id: 'one', title: 'One', type: 'summary', body: 'a\u0000b' }] }),
  ];
  for (const { field, change } of cases) {
    const parsed = TopicBodySchema.safeParse({ ...topic, ...change });
    expect([field, parsed.success, JSON.stringify(parsed.error?.issues)]).toEqual([
      field,
      false,
      expect.stringContaining(sentence),
    ]);
  }
  const created = await send('POST', '/v1/topics', {
    topic: { ...topic, tabs: [{ id: 'one', title: 'One', type: 'summary', body: 'a\u0000b' }] },
  });
  expect(created.status).toBe(400);
  expect(JSON.stringify(jsonBody(created))).toContain(sentence);
  const id = await oldItemWithNul('refuse', 'plain');
  const etag = (jsonBody(await send('GET', `/v1/topics/${id}`)) as { etag: string }).etag;
  const put = await send('PUT', `/v1/topics/${id}`, {
    etag,
    topic: { ...topic, tabs: [{ id: 'one', title: 'One', type: 'summary', body: WITH_NUL }] },
  });
  expect(put.status).toBe(400);
  expect(await storedHex(id)).toMatchObject({ ok: true, value: [{ bytes: hexOf('plain') }] });
  // the old ask's own words too
  const raise = (change: object) =>
    RaiseInputSchema.safeParse({ kind: 'notice', title: 'T', why: 'w', raisedBy: 'daemon', ...change }).success;
  expect([
    raise({ title: 'a\u0000b' }),
    raise({ why: 'a\u0000b' }),
    raise({ context: 'a\u0000b' }),
    raise({ tabs: [{ name: 'a\u0000b', body: 'x' }] }),
    raise({ tabs: [{ name: 'ok', body: 'a\u0000b' }] }),
    raise({}),
  ]).toEqual([false, false, false, false, false, true]);
  expect(
    AskDocumentSchema.safeParse({ etag: 'A1.v1', kind: 'notice', title: 'a\u0000b', why: 'w', tabs: [] }).success,
  ).toBe(false);
});

test('a restart sweep over real SQLite never closes a request raised while it lists, in either order of the listing', async () => {
  // A producer built the way every one is: its raise (ask, then its one-off agenda) and its end run in the line of the key, and its
  // restart sweep lists the open requests and decides each in the same line. The listing is held AFTER its read and BEFORE it.
  const open = async (view: AsksApiV2, key: string) =>
    (await view.find({ key, state: ['open'], limit: 1 })).rows.length;
  for (const holdAfterRead of [true, false]) {
    const line = new RequestLine({ holdsRaises: true });
    const view = rig.service().view('probe') as unknown as AsksApiV2;
    const asks = {
      ...view,
      raise: view.raise.bind(view),
      show: view.show.bind(view),
      close: view.close.bind(view),
      find: view.find.bind(view),
    };
    const key = (name: string) => `probe.sign-in:${name}-${String(holdAfterRead)}`;
    const raise = async (name: string, producer: RequestLine) =>
      await producer.raise(key(name), async () => {
        const id = await asks.raise(
          { kind: 'notice', title: name, why: 'a probe request', raisedBy: 'daemon' },
          { requestId: `probe-${name}-${String(holdAfterRead)}`, raiseKey: key(name) as never },
        );
        await topics.oneOff('probe', {
          key: key(name),
          title: name,
          premise: 'a probe request',
          after: 'Nothing happens.',
        });
        return id;
      });
    // the request of the daemon that stopped: raised by a line of the earlier process
    await raise('gone', new RequestLine({ holdsRaises: true }));

    let release = (): void => undefined;
    const hold = new Promise<void>(resolve => {
      release = resolve;
    });
    let first = true;
    const listing = {
      ...asks,
      find: async (query: Parameters<AsksApiV2['find']>[0]) => {
        if (query.keyPrefix === undefined || !first) return await asks.find(query);
        first = false;
        if (!holdAfterRead) await hold;
        const page = await asks.find(query);
        if (holdAfterRead) await hold;
        return page;
      },
    };
    // the producer holds nothing in memory yet (the window between its request being raised and its holding it)
    const sweeping = sweepRequests(
      listing,
      line,
      `probe.sign-in:`,
      ['notice'],
      () => false,
      { reason: 'withdrawn' },
      request => `probe-sweep-${request.id}`,
    );
    // let the sweep take its listing before the new request comes, as a ferret proposing during a restart does
    await Promise.resolve();
    await raise('live', line);
    release();
    await sweeping;

    expect([
      await open(asks, key('live')),
      await open(asks, oneOffKey(key('live'))),
      await open(asks, key('gone')),
      await open(asks, oneOffKey(key('gone'))),
    ]).toEqual([1, 1, 0, 0]);
  }
});

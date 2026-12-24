/**
 * Review round 8 of the topics and agendas (PR 3520), over real SQLite. TEXT IS LOSSLESS, COMPLETED: every stored text is refused a NUL
 * and an ill-formed string (a lone surrogate, which SQLite would store as the replacement character) with a sentence, nested legacy
 * form labels and options included, at the boundary that would store it; and an old item still reads byte for byte.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import {
  AgendaBodySchema,
  type AsksApiV2,
  AskDocumentReadSchema,
  AskDocumentSchema,
  RaiseInputSchema,
  RequestLine,
  TopicBodySchema,
  oneOffKey,
  sweepRequests,
} from '../../../../contract/v2/index.ts';
import { storableText, unstorablePath } from '../../../../contract/v2/text.ts';
import { topicRoutes } from '../../../../daemon/lib/routes/topic-routes.ts';
import { TopicsService } from '../../../../daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { write } from '../../../support/daemon/find-rig.ts';
import { human, jsonBody, routeDispatcher } from '../routes/support.ts';

const NOW = () => new Date().toISOString();
const SENTENCE = 'NUL character (U+0000) or a lone surrogate';
const LONE = 'First\ud800last';
const WITH_NUL = 'eu\u0000west';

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
const field = (labels: readonly string[]) => ({
  id: 'region',
  type: 'one' as const,
  label: 'Which region?',
  options: labels.map(label => ({ label })),
});
const oldItem = async (name: string, body = 'x') => {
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
      { requestId: `r8-${name}` },
    );
  await write(rig, [{ sql: 'UPDATE ask_tabs SET body = ? WHERE ask_id = ?', params: [body, Number(id.slice(1))] }]);
  return id;
};
const storedBody = async (id: string) =>
  await rig.db().read<{ readonly body: string }>('SELECT body FROM ask_tabs WHERE ask_id = ?', [Number(id.slice(1))]);

test('the text rule names a NUL and a lone surrogate, anywhere in a nested value, and nothing else', () => {
  expect([storableText('plain 世界 😀'), storableText('a\u0000b'), storableText(LONE), storableText('\ude00')]).toEqual(
    [true, false, false, false],
  );
  expect(unstorablePath({ a: [{ b: 'ok' }, { b: LONE }] })).toEqual(['a', 1, 'b']);
  expect(unstorablePath({ [LONE]: 'x' })).toEqual([LONE]);
  expect(unstorablePath({ a: ['ok', 3, null, { b: true }] })).toBeUndefined();
});

test('a legacy form raised with a NUL in an option label is refused with the sentence and stores nothing', async () => {
  const input = { kind: 'form', title: 'Pick', why: 'Pick one', raisedBy: 'daemon', fields: [field([WITH_NUL, 'us'])] };
  const parsed = RaiseInputSchema.safeParse(input);
  expect(parsed.success).toBe(false);
  expect(JSON.stringify(parsed.error?.issues)).toContain(SENTENCE);
  expect(parsed.error?.issues[0]?.path).toEqual(['fields', 0, 'options', 0, 'label']);
  await expect(
    rig
      .service()
      .view('old-plugin')
      .raise(input as never, { requestId: 'r8-form-nul' }),
  ).rejects.toThrow('NUL character');
  const stored = await rig
    .db()
    .read<{ readonly n: number }>('SELECT count(*) AS n FROM asks WHERE title = ?', ['Pick']);
  expect(stored).toMatchObject({ ok: true, value: [{ n: 0 }] });
});

test('every nested string of a form field is checked: its label, its option details and its recommendation, by NUL and by lone surrogate', () => {
  const raise = (fields: unknown) =>
    RaiseInputSchema.safeParse({ kind: 'form', title: 'T', why: 'w', raisedBy: 'daemon', fields }).success;
  const withOptions = (change: object) => [{ ...field(['eu', 'us']), ...change }];
  expect([
    raise(withOptions({ label: 'a\u0000b' })),
    raise(withOptions({ label: LONE })),
    raise(withOptions({ options: [{ label: 'eu', description: 'a\u0000b' }, { label: 'us' }] })),
    raise(withOptions({ options: [{ label: 'eu', description: LONE }, { label: 'us' }] })),
    raise(withOptions({ recommended: ['a\u0000b'] })),
    raise(withOptions({ name: LONE })),
    raise(withOptions({})),
  ]).toEqual([false, false, false, false, false, false, true]);
  // the same fields in a patched document, and as the action of an agenda round
  const document = { etag: 'A1.v1', kind: 'form', title: 'T', why: 'w', tabs: [] };
  expect([
    AskDocumentSchema.safeParse({ ...document, fields: [field([WITH_NUL, 'us'])] }).success,
    AskDocumentSchema.safeParse({ ...document, fields: [field(['eu', 'us'])] }).success,
  ]).toEqual([false, true]);
  const agenda = (fields: unknown[]) =>
    AgendaBodySchema.safeParse({
      title: 'T',
      topic: 'A1',
      premise: 'p',
      whereWeAre: 'w',
      rounds: [{ action: { type: 'form', fields }, after: 'a' }],
    }).success;
  expect([
    agenda([{ ...field([WITH_NUL, 'us']), id: 'region' }]),
    agenda([{ ...field(['eu', 'us']), id: 'region' }]),
  ]).toEqual([false, true]);
});

test('a lone surrogate is refused in every text a topic, an agenda or an ask stores, with the sentence', async () => {
  const topic = { title: 'T', premise: 'p', context: '', tabs: [] as unknown[] };
  const cases = [
    { title: LONE },
    { premise: LONE },
    { context: LONE },
    { tabs: [{ id: 'one', title: LONE, type: 'summary', body: 'x' }] },
    { tabs: [{ id: 'one', title: 'One', type: LONE, body: 'x' }] },
    { tabs: [{ id: 'one', title: 'One', type: 'summary', body: LONE }] },
  ];
  for (const change of cases) {
    const parsed = TopicBodySchema.safeParse({ ...topic, ...change });
    expect([parsed.success, JSON.stringify(parsed.error?.issues)]).toEqual([false, expect.stringContaining(SENTENCE)]);
  }
  const raise = (change: object) =>
    RaiseInputSchema.safeParse({ kind: 'notice', title: 'T', why: 'w', raisedBy: 'daemon', ...change }).success;
  expect([
    raise({ title: LONE }),
    raise({ why: LONE }),
    raise({ tabs: [{ name: 'ok', body: LONE }] }),
    raise({ from: LONE }),
    raise({ about: { kind: 'ferret', ref: LONE } }),
    raise({}),
  ]).toEqual([false, false, false, false, false, true]);
});

test('a legacy topic written whole with a lone surrogate in a tab body is refused (400) and the stored bytes stay', async () => {
  const id = await oldItem('surrogate', 'plain');
  const before = jsonBody(await send('GET', `/v1/topics/${id}`)) as { etag: string; topic: { tabs: unknown[] } };
  const put = await send('PUT', `/v1/topics/${id}`, {
    etag: before.etag,
    topic: {
      title: 'Old',
      premise: 'Previously stored',
      context: '',
      tabs: [{ id: 'one', title: 'One', type: 'summary', body: LONE }],
    },
  });
  expect(put.status).toBe(400);
  expect(JSON.stringify(jsonBody(put))).toContain(SENTENCE);
  expect(await storedBody(id)).toMatchObject({ ok: true, value: [{ body: 'plain' }] });
  // the refusal is the same for the item's own patch document: a legacy tab body comes back out as a lone surrogate only through a write
  const patch = AskDocumentSchema.safeParse({
    etag: before.etag,
    kind: 'notice',
    title: 'Old',
    why: 'Previously stored',
    tabs: [{ name: 'Samples', body: LONE }],
  });
  expect(patch.success).toBe(false);
});

test('an old item that holds a NUL still reads whole, by the topic read and by the CLI’s read shape', async () => {
  const id = await oldItem('read', 'first\u0000rest');
  const read = jsonBody(await send('GET', `/v1/topics/${id}`)) as { topic: { tabs: { body: string }[] } };
  expect(read.topic.tabs[0]?.body).toBe('first\u0000rest');
  const document = {
    etag: 'A1.v1',
    kind: 'notice',
    title: 'Old',
    why: 'w',
    fields: [field([WITH_NUL, 'us'])],
    options: [{ label: 'a\u0000b', description: 'c' }],
    tabs: [{ name: 'Samples', body: 'first\u0000rest' }],
  };
  expect(AskDocumentSchema.safeParse(document).success).toBe(false);
  const parsed = AskDocumentReadSchema.safeParse(document);
  expect(parsed.success).toBe(true);
  expect(parsed.data?.tabs[0]?.body).toBe('first\u0000rest');
  expect(AskDocumentReadSchema.safeParse({ ...document, extra: 1 }).success).toBe(false);
});

test('a request raised while the restart sweep awaits the producer’s liveness read keeps its card and its agenda open, over real SQLite', async () => {
  // A producer built the way every one is (and the Vault adapter): its raise (ask, then its one-off agenda) runs in its key's line, and the
  // restart sweep's liveness read is paused until the same key is raised again; the read then answers "not live".
  const view = rig.service().view('probe') as unknown as AsksApiV2;
  const asks = {
    ...view,
    raise: view.raise.bind(view),
    show: view.show.bind(view),
    close: view.close.bind(view),
    find: view.find.bind(view),
  };
  const key = 'probe.sign-in:paused-read';
  const open = async (raiseKey: string) => (await asks.find({ key: raiseKey, state: ['open'], limit: 1 })).rows.length;
  const raise = async (producer: RequestLine) =>
    await producer.raise(key, async () => {
      const id = await asks.raise(
        { kind: 'notice', title: 'paused', why: 'a probe request', raisedBy: 'daemon' },
        { requestId: 'probe-paused-read', raiseKey: key as never },
      );
      await topics.oneOff('probe', { key, title: 'paused', premise: 'a probe request', after: 'Nothing happens.' });
      return id;
    });
  const first = await raise(new RequestLine({ holdsRaises: true }));
  const line = new RequestLine({ holdsRaises: true });
  let release = (): void => undefined;
  const paused = new Promise<void>(resolve => {
    release = resolve;
  });
  let reading = (): void => undefined;
  const started = new Promise<void>(resolve => {
    reading = resolve;
  });

  const sweeping = sweepRequests(
    asks,
    line,
    'probe.sign-in:',
    ['notice'],
    async () => {
      reading();
      await paused;
      return false;
    },
    { reason: 'withdrawn' },
    request => `probe-sweep-${request.id}`,
  );
  await started;
  const raising = raise(line);
  release();
  await sweeping;

  expect(await raising).toBe(first);
  expect([await open(key), await open(oneOffKey(key))]).toEqual([1, 1]);
});

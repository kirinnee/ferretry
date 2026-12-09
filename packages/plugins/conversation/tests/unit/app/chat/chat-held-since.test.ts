import { describe, expect, test } from 'bun:test';
import { memoryHeldStore, type PluginClient } from '@ferretry/kernel/manifest';
import type { LogPage } from '../../../../contract/index.ts';
import { chatReadApi, readHeldChat } from '../../../../app/chat/chat-reads.ts';
import { type ChatRefreshEnvironment, startChatRefresh } from '../../../../app/chat/chat-refresh.ts';
import { fakeClient, type RecordedCall } from '../../../support/app/fake-client.ts';
import { ferretSummary } from '../../../support/app/ferret-view.ts';

/**
 * TAIL SINCE (perf): a reopened chat holds the tail from its last visit, so the first live read asks only for what
 * was appended after the held `end` (`from=<end>&file=<token>`, the daemon's own earlier answer) instead of reading
 * the whole tail again. A refusal, a gap or a stale file falls back to the full tail; the merged tail is written back
 * to the same held key so the NEXT return starts from where this one got to.
 */

const LOG_PAGE = 'GET /v1/ferrets/:ferretId/log-page';
const SENDS = 'GET /v1/ferrets/:ferretId/sends';
const QUEUE = 'GET /v1/ferrets/:ferretId/queue';
const SUMMARY = 'GET /v1/ferrets/:ferretId';
const PROMPT = 'GET /v1/ferrets/:ferretId/prompt';
const TAIL_KEY = JSON.stringify([LOG_PAGE, [['ferretId', 'f']], [], []]);

const environment = (): ChatRefreshEnvironment => ({
  visible: () => true,
  setInterval: () => 'timer',
  clearInterval: () => undefined,
  onVisibility: () => () => undefined,
});

/** One transcript of lines, `\n`-joined; a line's offset is its byte position, so `end` is the log's length. */
const lines = (all: readonly string[], from = 0): LogPage => {
  const kept = all.slice(from);
  const offsets: number[] = [];
  let at = 0;
  all.forEach((line, index) => {
    if (index >= from) offsets.push(at);
    at += line.length + 1;
  });
  const start = offsets[0] ?? at;
  return { v: 2, ferret: 'f', log: kept.join('\n'), start, end: at, file: 'f1', offsets } as unknown as LogPage;
};

const stale = () => Object.assign(new Error('stale'), { status: 409, code: 'log_cursor_stale' });

/** A daemon whose transcript is `transcript()`; a tail read answers the newest lines, a forward read what follows `from`. */
const daemon = (transcript: () => string[], options: { readonly file?: () => string } = {}) => {
  const store = memoryHeldStore({ now: () => 1_000 });
  const tails: RecordedCall[] = [];
  const forwards: RecordedCall[] = [];
  const conditional: NonNullable<PluginClient['conditional']> = async (route, _params, init) => {
    const body =
      route === LOG_PAGE
        ? { ...lines(transcript()), file: options.file?.() ?? 'f1' }
        : route === SENDS
          ? { sends: [] }
          : { messages: [], nextCursor: null };
    if (route === LOG_PAGE)
      tails.push({ route, params: {}, query: {}, body: undefined, headers: {}, ...(init ?? {}) } as RecordedCall);
    const etag = `"${route}:${JSON.stringify(body)}"`;
    return init?.ifNoneMatch === etag ? { status: 304, etag } : { status: 200, etag, body };
  };
  const client = fakeClient(
    {
      [SUMMARY]: () => ferretSummary('f') as unknown as Record<string, unknown>,
      [PROMPT]: () => ({ turnState: 'your-turn' }),
      [LOG_PAGE]: call => {
        forwards.push(call);
        const file = options.file?.() ?? 'f1';
        const from = Number(call.query['from']);
        if (call.query['file'] !== undefined && call.query['file'] !== file) throw stale();
        const all = transcript();
        const size = all.join('\n').length + 1;
        if (from > size) throw stale();
        const index = all.findIndex((_line, at) => lines(all, at).start >= from);
        return { ...lines(all, index < 0 ? all.length : index), file };
      },
    },
    {
      more: {
        conditional,
        heldStore: store,
        keeps: route => route === LOG_PAGE || route === SENDS || route === QUEUE,
      },
    },
  );
  return { client, store, tails, forwards };
};

const visit = async (world: ReturnType<typeof daemon>) => {
  const rows: string[][] = [];
  const control = startChatRefresh({
    api: chatReadApi(world.client),
    ferretId: 'f',
    environment: environment(),
    onTranscript: entries => rows.push(entries.map(entry => entry.text)),
    onSession: () => undefined,
    onError: () => undefined,
  });
  await control.initial;
  control.stop();
  return rows;
};

const A = '[10:00:00] assistant/message: one';
const B = '[10:00:01] assistant/message: two';
const C = '[10:00:02] assistant/message: three';

describe('a return asks only for what is new since the held tail', () => {
  test('one new message: the first read is a forward read from the held end, never the tail', async () => {
    const all = [A, B];
    const world = daemon(() => all);
    await visit(world);
    all.push(C);
    world.tails.length = 0;
    world.forwards.length = 0;

    const rows = await visit(world);

    expect(world.tails).toEqual([]);
    expect(world.forwards.map(call => call.query)).toEqual([{ from: String(lines([A, B]).end), file: 'f1' }]);
    expect(rows.at(-1)).toEqual(['one', 'two', 'three']);
  });

  test('nothing new: a forward read that appends nothing, rows unchanged, still no tail', async () => {
    const all = [A, B];
    const world = daemon(() => all);
    await visit(world);
    world.tails.length = 0;

    const rows = await visit(world);

    expect(world.tails).toEqual([]);
    expect(rows.at(-1)).toEqual(['one', 'two']);
  });

  test('exactly once: the held rows and the appended row are each shown one time, in order', async () => {
    const all = [A, B];
    const world = daemon(() => all);
    await visit(world);
    all.push(C);
    const rows = await visit(world);
    expect(rows.at(-1)?.filter(text => text === 'three')).toHaveLength(1);
    expect(rows.at(-1)?.filter(text => text === 'one')).toHaveLength(1);
  });

  test('the merged tail is written back: the next return asks from the NEW end', async () => {
    const all = [A, B];
    const world = daemon(() => all);
    await visit(world);
    all.push(C);
    await visit(world);
    world.forwards.length = 0;
    world.tails.length = 0;

    const rows = await visit(world);

    expect(world.tails).toEqual([]);
    expect(world.forwards.map(call => call.query['from'])).toEqual([String(lines([A, B, C]).end)]);
    expect(rows.at(-1)).toEqual(['one', 'two', 'three']);
    const held = await readHeldChat(world.client, 'f');
    expect(held?.tail.end).toBe(lines([A, B, C]).end);
    expect(held?.tail.start).toBe(0);
  });

  test('the write-back goes to the one sealed tail key, never another', async () => {
    const all = [A, B];
    const world = daemon(() => all);
    await visit(world);
    all.push(C);
    await visit(world);
    const stored = await world.store.get(TAIL_KEY);
    expect((stored?.body as LogPage | undefined)?.log).toBe([A, B, C].join('\n'));
  });
});

describe('a held position the daemon no longer has falls back to the whole tail', () => {
  test('409 log_cursor_stale: the tail is read in full and replaces what was held', async () => {
    let file = 'f1';
    const all = [A, B];
    const world = daemon(() => all, { file: () => file });
    await visit(world);
    file = 'f2';
    all.splice(0, all.length, C);
    world.tails.length = 0;

    const rows = await visit(world);

    expect(world.tails).toHaveLength(1);
    expect(rows.at(-1)).toEqual(['three']);
  });

  test('a forward page that skips bytes (a gap) is not appended: the tail is read in full', async () => {
    const all = [A, B];
    const world = daemon(() => all);
    await visit(world);
    all.push(C);
    // The daemon answers a page that begins past the held end and cannot fill the gap.
    world.client.on(LOG_PAGE, call => {
      if (call.query['from'] === undefined) return lines([A, B, C]);
      if (call.query['before'] !== undefined) throw new Error('gap unreadable');
      return { ...lines([A, B, C], 2) };
    });
    world.tails.length = 0;

    const rows = await visit(world);

    expect(rows.at(-1)).toEqual(['one', 'two', 'three']);
    expect(rows.at(-1)?.filter(text => text === 'three')).toHaveLength(1);
  });

  test('nothing held: unchanged — the tail is asked for at once', async () => {
    const all = [A, B];
    const world = daemon(() => all);
    const rows = await visit(world);
    expect(world.forwards.filter(call => call.query['from'] !== undefined)).toEqual([]);
    expect(world.tails).toHaveLength(1);
    expect(rows.at(-1)).toEqual(['one', 'two']);
  });

  test('a grant refusal on the forward read drops the held tail through the same refusal path', async () => {
    const all = [A, B];
    const world = daemon(() => all);
    await visit(world);
    const refusal = Object.assign(new Error('no'), { status: 403, code: 'grant_not_granted' });
    world.client.on(LOG_PAGE, () => {
      throw refusal;
    });
    const refused = async () => {
      // The tail read goes through the conditional read, which drops the key on a grant refusal.
      const conditional: NonNullable<PluginClient['conditional']> = async () => {
        throw refusal;
      };
      const client = Object.assign(Object.create(world.client), { conditional }) as PluginClient;
      Object.defineProperty(client, 'heldStore', { value: world.store });
      Object.defineProperty(client, 'keeps', { value: world.client.keeps });
      const control = startChatRefresh({
        api: chatReadApi(client),
        ferretId: 'f',
        environment: environment(),
        onTranscript: () => undefined,
        onSession: () => undefined,
        onError: () => undefined,
      });
      await control.initial;
      control.stop();
    };
    await refused();
    expect(await world.store.get(TAIL_KEY)).toBeUndefined();
  });
});

describe('the fallback keeps the etag path', () => {
  test('a stale position falls back to a whole tail that still sends the held etag', async () => {
    let file = 'f1';
    const all = [A, B];
    const world = daemon(() => all, { file: () => file });
    await visit(world);
    file = 'f2';
    world.tails.length = 0;
    await visit(world);
    expect(world.tails).toHaveLength(1);
    expect((world.tails[0] as { ifNoneMatch?: string }).ifNoneMatch).toBeDefined();
  });
});

import { describe, expect, test } from 'bun:test';
import { memoryHeldStore, type PluginClient } from '@ferretry/kernel/manifest';
import { type LogPage } from '../../../../contract/index.ts';
import { chatReadApi, readHeldChat } from '../../../../app/chat/chat-reads.ts';
import { type ChatRefreshEnvironment, type HeldPaint, startChatRefresh } from '../../../../app/chat/chat-refresh.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';
import { ferretSummary } from '../../../support/app/ferret-view.ts';

/**
 * PERF PR 5 — the chat paints the tail this device HELD before any read answers, then the first live read of the tail
 * confirms it (a `304`) or replaces it. What is held is display only: nothing painted from it is ever sent again.
 */

const LOG_PAGE = 'GET /v1/ferrets/:ferretId/log-page';
const SENDS = 'GET /v1/ferrets/:ferretId/sends';
const QUEUE = 'GET /v1/ferrets/:ferretId/queue';
const SUMMARY = 'GET /v1/ferrets/:ferretId';
const PROMPT = 'GET /v1/ferrets/:ferretId/prompt';

const environment = (): ChatRefreshEnvironment => ({
  visible: () => true,
  setInterval: () => 'timer',
  clearInterval: () => undefined,
  onVisibility: () => () => undefined,
});

const page = (log: string): LogPage => ({ v: 2, ferret: 'f', log, start: 0, end: log.length, file: 'f1' }) as LogPage;

const queued = {
  v: 1,
  id: 'm1',
  sender: 'human',
  text: 'queued words',
  attachmentIds: [],
  enqueuedAt: '2026-12-01T10:00:00.000Z',
  state: 'queued',
  stateAt: '2026-12-01T10:00:00.000Z',
  revision: 1,
} as const;

/** A daemon whose `log-page` tail has an etag, so the client's held read can send it back. */
const daemon = (log: () => string, options: { readonly down?: () => boolean } = {}) => {
  const asked: Array<{ readonly route: string; readonly ifNoneMatch?: string }> = [];
  const store = memoryHeldStore({ now: () => 1_000 });
  const conditional: NonNullable<PluginClient['conditional']> = async (route, _params, init) => {
    asked.push({ route, ...(init?.ifNoneMatch === undefined ? {} : { ifNoneMatch: init.ifNoneMatch }) });
    if (options.down?.() === true) throw new Error('no signal');
    const body =
      route === LOG_PAGE ? page(log()) : route === SENDS ? { sends: [] } : { messages: [queued], nextCursor: null };
    const etag = `"${route}:${JSON.stringify(body)}"`;
    return init?.ifNoneMatch === etag ? { status: 304, etag } : { status: 200, etag, body };
  };
  const client = fakeClient(
    {
      [SUMMARY]: () => ferretSummary('f') as unknown as Record<string, unknown>,
      [PROMPT]: () => ({ turnState: 'your-turn' }),
    },
    {
      more: {
        conditional,
        heldStore: store,
        keeps: route => route === LOG_PAGE || route === SENDS || route === QUEUE,
      },
    },
  );
  return { client, asked, store };
};

describe('a reopened chat shows the held tail before any read answers', () => {
  test('the held tail, ledger and queue are painted while every live read is still unanswered', async () => {
    const world = daemon(() => '[10:11:12] assistant/message: from the last visit');
    // The last visit: one live read fills the device store.
    const first = startChatRefresh({
      api: chatReadApi(world.client),
      ferretId: 'f',
      environment: environment(),
      onTranscript: () => undefined,
      onSession: () => undefined,
      onError: () => undefined,
    });
    await first.initial;
    first.stop();

    // This visit: the live tail read never answers.
    const never = new Promise<LogPage>(() => undefined);
    const live = chatReadApi(world.client);
    const held: HeldPaint[] = [];
    const transcripts: number[] = [];
    const control = startChatRefresh({
      api: { ...live, logPage: () => never },
      ferretId: 'f',
      environment: environment(),
      onTranscript: rows => transcripts.push(rows.length),
      onHeld: copy => held.push(copy),
      onSession: () => undefined,
      onError: () => undefined,
    });
    await new Promise(resolve => setTimeout(resolve, 20));
    control.stop();

    expect(transcripts).toEqual([]);
    expect(held).toHaveLength(1);
    expect(held[0]?.entries.map(entry => entry.text)).toEqual(['from the last visit']);
    expect(held[0]?.savedAt).toBe(1_000);
    expect(held[0]?.queue?.map(message => message.id)).toEqual(['m1']);
    expect(held[0]?.sends).toEqual([]);
  });

  test('the first live read of the tail sends the held etag: an unchanged chat costs a 304, not the tail', async () => {
    const world = daemon(() => '[10:11:12] assistant/message: same');
    const open = async () => {
      const control = startChatRefresh({
        api: chatReadApi(world.client),
        ferretId: 'f',
        environment: environment(),
        onTranscript: () => undefined,
        onSession: () => undefined,
        onError: () => undefined,
      });
      await control.initial;
      control.stop();
    };
    await open();
    world.asked.length = 0;
    await open();

    const tail = world.asked.filter(read => read.route === LOG_PAGE);
    expect(tail).toHaveLength(1);
    expect(tail[0]?.ifNoneMatch).toBeDefined();
  });

  test('a live read that landed first is never painted over by the held copy', async () => {
    const world = daemon(() => '[10:11:12] assistant/message: live');
    const seed = startChatRefresh({
      api: chatReadApi(world.client),
      ferretId: 'f',
      environment: environment(),
      onTranscript: () => undefined,
      onSession: () => undefined,
      onError: () => undefined,
    });
    await seed.initial;
    seed.stop();

    const held: HeldPaint[] = [];
    const api = chatReadApi(world.client);
    const control = startChatRefresh({
      api: {
        ...api,
        // The held read is slow; the live one is not.
        held: async id => {
          await new Promise(resolve => setTimeout(resolve, 30));
          return api.held?.(id);
        },
      },
      ferretId: 'f',
      environment: environment(),
      onTranscript: () => undefined,
      onHeld: copy => held.push(copy),
      onSession: () => undefined,
      onError: () => undefined,
    });
    await control.initial;
    await new Promise(resolve => setTimeout(resolve, 60));
    control.stop();

    expect(held).toEqual([]);
  });

  test('a body that will not parse is absent: nothing is painted, nothing throws', async () => {
    const world = daemon(() => 'x');
    await world.store.put(JSON.stringify([LOG_PAGE, [['ferretId', 'f']], [], []]), {
      etag: '"x"',
      body: { not: 'a log page' },
    });
    expect(await readHeldChat(world.client, 'f')).toBeUndefined();
  });

  test('no held tail, no paint', async () => {
    const world = daemon(() => 'x');
    expect(await readHeldChat(world.client, 'f')).toBeUndefined();
  });
});

describe('held rows are display only: nothing painted from the store is sent again', () => {
  test('a held queued row and a reconnect make zero writes — every call the chat makes is a read', async () => {
    let down = false;
    const world = daemon(() => '[10:11:12] assistant/message: hi', { down: () => down });
    const read = () =>
      startChatRefresh({
        api: chatReadApi(world.client),
        ferretId: 'f',
        environment: environment(),
        onTranscript: () => undefined,
        onHeld: () => undefined,
        onSession: () => undefined,
        onError: () => undefined,
      });
    const visit = read();
    await visit.initial;
    visit.stop();

    // The next visit opens while the daemon is unreachable, then the carrier comes back and the chat reads again.
    down = true;
    const reopened = read();
    await reopened.initial;
    down = false;
    await reopened.refresh(true);
    await reopened.refresh(true);
    reopened.stop();

    const writes = world.client.calls.filter(call => !call.route.startsWith('GET '));
    expect(writes).toEqual([]);
    expect(world.asked.every(read => read.route.startsWith('GET '))).toBe(true);
  });
});

describe('a grant refusal stops the chat drawing what this device held', () => {
  /** The last visit fills the store; this visit's daemon then refuses the transcript, or the whole chat, with a 403. */
  const refusedWorld = async (code: string) => {
    const world = daemon(() => '[10:11:12] assistant/message: from the last visit');
    const seed = startChatRefresh({
      api: chatReadApi(world.client),
      ferretId: 'f',
      environment: environment(),
      onTranscript: () => undefined,
      onSession: () => undefined,
      onError: () => undefined,
    });
    await seed.initial;
    seed.stop();
    const refusal = Object.assign(new Error('this device may not read this ferret'), { status: 403, code });
    return { world, refusal };
  };

  test('the held tail is painted, then a 403 grant_not_granted drops it: the chat is told to stop drawing it', async () => {
    const { world, refusal } = await refusedWorld('grant_not_granted');
    const api = chatReadApi(world.client);
    const held: HeldPaint[] = [];
    const dropped: Array<{ readonly sends: boolean; readonly queue: boolean }> = [];
    const control = startChatRefresh({
      api: {
        ...api,
        // The held peek answers first; the live read of the tail is refused afterwards.
        logPage: async () => {
          await new Promise(resolve => setTimeout(resolve, 20));
          throw refusal;
        },
        sends: async () => {
          throw refusal;
        },
        queue: async () => {
          throw refusal;
        },
      },
      ferretId: 'f',
      environment: environment(),
      onTranscript: () => undefined,
      onHeld: copy => held.push(copy),
      onHeldDropped: what => dropped.push(what),
      onSession: () => undefined,
      onError: () => undefined,
    });
    await control.initial;
    control.stop();

    expect(held).toHaveLength(1);
    expect(dropped).toEqual([{ sends: true, queue: true }]);
  });

  test('a 403 that beats the held peek: nothing held is painted afterwards', async () => {
    const { world, refusal } = await refusedWorld('grant_not_granted');
    const api = chatReadApi(world.client);
    const held: HeldPaint[] = [];
    const control = startChatRefresh({
      api: {
        ...api,
        held: async id => {
          await new Promise(resolve => setTimeout(resolve, 40));
          return api.held?.(id);
        },
        logPage: async () => {
          throw refusal;
        },
      },
      ferretId: 'f',
      environment: environment(),
      onTranscript: () => undefined,
      onHeld: copy => held.push(copy),
      onHeldDropped: () => undefined,
      onSession: () => undefined,
      onError: () => undefined,
    });
    await control.initial;
    await new Promise(resolve => setTimeout(resolve, 80));
    control.stop();

    expect(held).toEqual([]);
  });

  test('a step-up request is not a refusal of the grant: the held copy stays', async () => {
    const { world, refusal } = await refusedWorld('grant_step_up_required');
    const api = chatReadApi(world.client);
    const dropped: unknown[] = [];
    const control = startChatRefresh({
      api: {
        ...api,
        logPage: async () => {
          await new Promise(resolve => setTimeout(resolve, 20));
          throw refusal;
        },
      },
      ferretId: 'f',
      environment: environment(),
      onTranscript: () => undefined,
      onHeld: () => undefined,
      onHeldDropped: what => dropped.push(what),
      onSession: () => undefined,
      onError: () => undefined,
    });
    await control.initial;
    control.stop();

    expect(dropped).toEqual([]);
  });
});

import { expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { CodexProtocolThread } from '../../contract/protocol-route.ts';
import type { CodexRequestResult } from '../../contract/link.ts';
import type { HarnessContext } from '../../daemon/harness/parts/context.ts';
import { injectPart, sendProtocol } from '../../daemon/harness/parts/inject.ts';
import type { CodexEvent } from '../../daemon/lib/app-server/events.ts';
import { emptyView, reduce, type CodexView } from '../../daemon/lib/app-server/view.ts';
import { resolveChannel } from '../../../runtimes/contract/channel.ts';
import { CODEX_FACTS } from '../../daemon/lib/facts.ts';
import { createCodexTranslator } from '../../tail/lib/translator.ts';

const FERRET = ferretId('tail-demo');

function world(
  busy = false,
  launched: 'typed' | 'protocol' = 'protocol',
  sleep?: (signal?: AbortSignal) => Promise<void>,
) {
  const calls: { method: string; params: unknown }[] = [];
  const cli: string[] = [];
  let channel = launched;
  let setting = launched;
  let cancelled = 0;
  let failure: 'read' | 'connect' | 'view' | 'request' | 'ack' | 'timeout' | 'refused' | undefined;
  const view = reduce(emptyView, {
    type: 'thread-status',
    threadId: 'thread-demo',
    status: busy ? 'active' : 'idle',
    flags: [],
  });
  const thread: CodexProtocolThread<CodexEvent, CodexView> = {
    threadId: 'thread-demo',
    view: () => {
      if (failure === 'view') throw new Error('invented view failure');
      return view;
    },
    link: {
      state: 'ready',
      events: async function* () {},
      stop: async () => {},
      request: async (method, params): Promise<CodexRequestResult> => {
        calls.push({ method, params });
        if (failure === 'request') throw new Error('invented lost reply');
        if (failure === 'ack') return { ok: true, result: {} };
        if (failure === 'timeout') return { ok: false, reason: 'timeout', method };
        if (failure === 'refused') return { ok: false, reason: 'refused', method, message: 'invented refusal' };
        if (method === 'thread/queue/add')
          return {
            ok: true,
            result: {
              queuedSubmission: {
                id: 'queue-demo',
                clientUserMessageId: (params as { clientUserMessageId: string }).clientUserMessageId,
              },
            },
          };
        return busy
          ? {
              ok: false,
              reason: 'refused',
              method,
              code: -32600,
              message: 'thread already has an active or pending turn',
            }
          : { ok: true, result: { turn: { id: 'turn-demo', status: 'inProgress' } } };
      },
    },
  };
  const part = injectPart({
    options: {
      channel: async () => setting,
      protocol: {
        threads: {
          thread: async () => {
            if (failure === 'connect') throw new Error('invented connection failure');
            return thread;
          },
        },
      },
    },
    kernel: {
      state: {
        read: async () => {
          if (failure === 'read') throw new Error('invented state failure');
          return { ok: true, value: { channel } };
        },
      },
      clock: {
        after: () => () => {
          cancelled += 1;
        },
        sleep: async (_delay: unknown, signal?: AbortSignal) => await (sleep ?? (async () => {}))(signal),
      },
      log: { warn: () => {} },
      spawn: {
        run: async () => {
          cli.push('queue');
          throw new Error('unexpected CLI queue');
        },
      },
    },
  } as unknown as HarnessContext);
  return {
    part,
    thread,
    calls,
    cli,
    cancelled: () => cancelled,
    typed: () => {
      channel = 'typed';
    },
    setting: (value: 'typed' | 'protocol') => {
      setting = value;
    },
    fail: (kind: typeof failure) => {
      failure = kind;
    },
  };
}

for (const busy of [false, true])
  test(`a ${busy ? 'busy' : 'idle'} protocol send returns exactly the client id sent on the shared link`, async () => {
    const w = world(busy);
    const result = await w.part.sendProtocol!(FERRET, 'Invented note.');
    expect(result.outcome).toBe('handed');
    if (result.outcome !== 'handed') throw new Error('send was not handed');
    expect(result.key).toMatch(/^[0-9a-f-]{36}$/u);
    expect(w.calls[0]).toEqual({
      method: 'thread/queue/add',
      params: {
        threadId: 'thread-demo',
        input: [{ type: 'text', text: 'Invented note.', text_elements: [] }],
        clientUserMessageId: result.key,
      },
    });
    expect(w.calls.map(call => call.method)).toEqual(['thread/queue/add', 'thread/queue/start']);
    expect(w.cli).toEqual([]);
    expect(w.cancelled()).toBe(1);
  });

test('inject uses the same queue path and maps its result to the existing outcome word', async () => {
  const w = world(true);
  expect(await w.part.inject!(FERRET, 'Invented injection.')).toBe('handed');
  expect(w.calls.map(call => call.method)).toEqual(['thread/queue/add', 'thread/queue/start']);
  expect(w.cli).toEqual([]);
});

test('a typed launch refuses protocol delivery without entering its CLI queue', async () => {
  const w = world();
  w.typed();
  expect(await w.part.sendProtocol!(FERRET, 'Invented note.')).toMatchObject({ outcome: 'unavailable' });
  expect(w.calls).toEqual([]);
  expect(w.cli).toEqual([]);
});

for (const failure of ['read', 'connect', 'view'] as const)
  test(`${failure} fails before dispatch: unavailable and no message sent`, async () => {
    const w = world();
    w.fail(failure);
    expect(await w.part.sendProtocol!(FERRET, 'Invented note.')).toMatchObject({ outcome: 'unavailable' });
    expect(w.calls).toEqual([]);
    expect(w.cli).toEqual([]);
  });

for (const failure of ['request', 'ack', 'timeout'] as const)
  test(`${failure} after dispatch is uncertain and never retries or enters the CLI queue`, async () => {
    const w = world();
    w.fail(failure);
    const result = await w.part.sendProtocol!(FERRET, 'Invented note.');
    expect(result).toMatchObject({ outcome: 'uncertain' });
    if (result.outcome !== 'uncertain') throw new Error('the send was not uncertain');
    expect(result.key).toMatch(/^[0-9a-f-]{36}$/u);
    expect(w.calls[0]?.params).toMatchObject({ clientUserMessageId: result.key });
    expect(w.calls.map(call => call.method)).toEqual(['thread/queue/add']);
    expect(w.cli).toEqual([]);
  });

test('a server refusal proves the send unavailable', async () => {
  const w = world();
  w.fail('refused');
  expect(await w.part.sendProtocol!(FERRET, 'Invented note.')).toMatchObject({ outcome: 'unavailable' });
  expect(w.calls).toHaveLength(1);
});

test('an oversized protocol message is refused before dispatch', async () => {
  const w = world();
  expect(await w.part.sendProtocol!(FERRET, 'x'.repeat(64 * 1024 + 1))).toMatchObject({ outcome: 'unavailable' });
  expect(w.calls).toEqual([]);
});

test('the optional client id is retained by the existing low-level send', async () => {
  const w = world();
  const key = '00000000-0000-4000-8000-000000000001';
  expect(await sendProtocol(w.thread, { text: 'Invented note.' }, key)).toEqual({
    kind: 'started',
    turnId: 'turn-demo',
  });
  expect(w.calls[0]?.params).toMatchObject({ clientUserMessageId: key });
});

const transcriptProof = (key?: string) =>
  createCodexTranslator().translate({
    input: {
      source: 'transcript',
      file: 'runtime-demo',
      from: 0,
      bytes: new TextEncoder().encode(
        `${JSON.stringify({
          type: 'event_msg',
          payload: {
            type: 'item_completed',
            turn_id: 'turn-demo',
            item: {
              type: 'UserMessage',
              id: 'user-demo',
              client_id: key ?? null,
              content: [{ type: 'text', text: 'Invented runtime note.' }],
            },
          },
        })}\n`,
      ),
    },
  });

test('FT-20 forced typed records typed: the protocol attempt leaves nothing and one typed message gives one proof', async () => {
  const resolved = resolveChannel('typed', CODEX_FACTS.protocol, true).channel;
  expect(resolved).toBe('typed');
  const w = world(false, resolved);
  expect(await w.part.sendProtocol!(FERRET, 'Invented runtime note.')).toMatchObject({ outcome: 'unavailable' });
  expect(w.calls).toEqual([]);
  expect(w.cli).toEqual([]);
  const typed = transcriptProof();
  expect(typed.records.filter(record => record.kind === 'user')).toHaveLength(1);
  expect(typed.proofs).toEqual([{ key: 'turn-demo', recordId: 'user-demo', via: 'transcript' }]);
});

test('FT-20 forced protocol uses app-server; only a refusal before dispatch permits the typed path', async () => {
  const resolved = resolveChannel('protocol', CODEX_FACTS.protocol, false).channel;
  expect(resolved).toBe('protocol');
  const w = world(false, resolved);
  const result = await w.part.sendProtocol!(FERRET, 'Invented runtime note.');
  if (result.outcome !== 'handed' || result.key === undefined) throw new Error('protocol send had no proof key');
  expect(w.calls.map(call => call.method)).toEqual(['thread/queue/add', 'thread/queue/start']);
  expect(transcriptProof(result.key).proofs).toEqual([{ key: result.key, recordId: 'user-demo', via: 'transcript' }]);
  const refused = world(false, resolved);
  refused.fail('view');
  expect(await refused.part.sendProtocol!(FERRET, 'Invented runtime note.')).toMatchObject({ outcome: 'unavailable' });
  expect(refused.calls).toEqual([]);
  const uncertain = world(false, resolved);
  uncertain.fail('timeout');
  expect(await uncertain.part.sendProtocol!(FERRET, 'Invented runtime note.')).toMatchObject({ outcome: 'uncertain' });
  expect(uncertain.calls).toHaveLength(1);
  expect(uncertain.cli).toEqual([]);
});

test('FT-20 changing the runtime setting after launch never changes the running launch channel', async () => {
  for (const launched of ['typed', 'protocol'] as const) {
    const w = world(false, launched);
    w.setting(launched === 'typed' ? 'protocol' : 'typed');
    expect(await w.part.sendProtocol!(FERRET, 'Invented runtime note.')).toMatchObject({
      outcome: launched === 'typed' ? 'unavailable' : 'handed',
    });
    expect(w.calls).toHaveLength(launched === 'typed' ? 0 : 2);
  }
});

test('admission reads the running launch channel, never the setting changed since launch', async () => {
  const w = world();
  w.setting('typed');
  expect(await w.part.deliveryChannel!(FERRET)).toBe('app-server');
  w.typed();
  w.setting('protocol');
  expect(await w.part.deliveryChannel!(FERRET)).toBe('typed');
  expect(w.calls).toEqual([]);
  expect(w.cli).toEqual([]);
});

test('an unreadable launch channel is unknown and dispatches nothing', async () => {
  const w = world();
  w.fail('read');
  expect(await w.part.deliveryChannel!(FERRET)).toBeUndefined();
  expect(w.calls).toEqual([]);
  expect(w.cli).toEqual([]);
});

// The server started the queued item itself: start says "not found", delete says deleted:false, and the history has no turn of ours yet.
const consumed = (w: ReturnType<typeof world>) => {
  const link = w.thread.link as { request: (method: string, params: unknown) => Promise<CodexRequestResult> };
  link.request = async (method, params) => {
    w.calls.push({ method, params });
    switch (method) {
      case 'thread/queue/add':
        return {
          ok: true,
          result: {
            queuedSubmission: {
              id: 'queue-demo',
              clientUserMessageId: (params as { clientUserMessageId: string }).clientUserMessageId,
            },
          },
        };
      case 'thread/queue/start':
        return {
          ok: false,
          reason: 'refused',
          method,
          code: -32600,
          message: 'queued submission not found: queue-demo',
        };
      case 'thread/queue/delete':
        return { ok: true, result: { deleted: false } };
      case 'thread/queue/list':
        return { ok: true, result: { data: [], nextCursor: null } };
      default:
        return { ok: true, result: { thread: { id: 'thread-demo', turns: [{ id: 'turn-open', items: [] }] } } };
    }
  };
};

test('an item the server started itself and whose turn never records our message is uncertain WITH its key, never unavailable, and is added once', async () => {
  const w = world(false, 'protocol', async () => {});
  consumed(w);
  const result = await w.part.sendProtocol!(FERRET, 'Invented note.');
  expect(result).toMatchObject({ outcome: 'uncertain', key: expect.stringMatching(/^[0-9a-f-]{36}$/u) });
  expect(w.calls.filter(call => call.method === 'thread/queue/add')).toHaveLength(1);
  expect(w.calls.filter(call => call.method === 'thread/read')).toHaveLength(25);
});

test('an abort while it waits for the turn to appear stays uncertain with the key, and nothing is added again', async () => {
  const w = world(false, 'protocol', async () => {
    throw new Error('aborted');
  });
  consumed(w);
  const result = await w.part.sendProtocol!(FERRET, 'Invented note.');
  expect(result).toMatchObject({ outcome: 'uncertain', key: expect.stringMatching(/^[0-9a-f-]{36}$/u) });
  expect(w.calls.filter(call => call.method === 'thread/queue/add')).toHaveLength(1);
  expect(w.calls.filter(call => call.method === 'thread/read')).toHaveLength(1);
});

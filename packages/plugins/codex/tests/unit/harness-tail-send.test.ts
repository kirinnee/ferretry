import { expect, test } from 'bun:test';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { CodexProtocolThread } from '../../contract/protocol-route.ts';
import type { CodexRequestResult } from '../../contract/link.ts';
import type { HarnessContext } from '../../daemon/harness/parts/context.ts';
import { injectPart, sendProtocol } from '../../daemon/harness/parts/inject.ts';
import type { CodexEvent } from '../../daemon/lib/app-server/events.ts';
import { emptyView, reduce, type CodexView } from '../../daemon/lib/app-server/view.ts';

const FERRET = ferretId('tail-demo');

function world(busy = false) {
  const calls: { method: string; params: unknown }[] = [];
  const cli: string[] = [];
  let channel = 'protocol';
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
    expect(await w.part.sendProtocol!(FERRET, 'Invented note.')).toMatchObject({ outcome: 'uncertain' });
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

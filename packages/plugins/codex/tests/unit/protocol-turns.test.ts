import { describe, expect, test } from 'bun:test';
import type { CodexProtocolThread } from '../../contract/protocol-route.ts';
import type { CodexRequestResult } from '../../contract/link.ts';
import type { CodexEvent } from '../../daemon/lib/app-server/events.ts';
import { emptyView, reduce, type CodexView } from '../../daemon/lib/app-server/view.ts';
import { protocolTurns, sendProtocol } from '../../daemon/harness/parts/inject.ts';
import { injectPart } from '../../daemon/harness/parts/inject.ts';
import type { HarnessContext } from '../../daemon/harness/parts/context.ts';
import type { FerretId } from '@ferretry/kernel/contract';
import { stopProtocol } from '../../daemon/harness/parts/stop.ts';

function world(status: 'idle' | 'active' | 'unknown' = 'idle', turnId?: string) {
  let view: CodexView =
    status === 'unknown'
      ? emptyView
      : reduce(emptyView, {
          type: 'thread-status',
          threadId: 'thread-main',
          status,
          flags: [],
        });
  if (turnId !== undefined) view = reduce(view, { type: 'turn-started', threadId: 'thread-main', turnId });
  const calls: { method: string; params: unknown }[] = [];
  const answers = new Map<string, CodexRequestResult | CodexRequestResult[]>([
    [
      'thread/queue/add',
      { ok: true, result: { queuedSubmission: { id: 'queued-1', clientUserMessageId: 'user-msg-1' } } },
    ],
    [
      'thread/queue/start',
      {
        ok: false,
        reason: 'refused',
        method: 'thread/queue/start',
        code: -32600,
        message: 'thread already has an active or pending turn',
      },
    ],
    ['thread/queue/delete', { ok: true, result: { deleted: true } }],
    ['turn/interrupt', { ok: true, result: {} }],
  ]);
  let ready = true;
  const thread: CodexProtocolThread<CodexEvent, CodexView> = {
    threadId: 'thread-main',
    view: () => view,
    link: {
      get state() {
        return ready ? 'ready' : 'down';
      },
      request: async (method, params) => {
        calls.push({ method, params });
        const answer = answers.get(method);
        return (
          (Array.isArray(answer) ? answer.shift() : answer) ?? {
            ok: false,
            reason: 'refused',
            method,
            message: 'unexpected method',
          }
        );
      },
      events: async function* () {},
      stop: async () => {},
    },
  };
  return {
    thread,
    calls,
    answer: (value: CodexRequestResult, method = value.ok ? 'thread/queue/add' : value.method) => {
      answers.set(method, value);
    },
    sequence: (method: string, ...values: CodexRequestResult[]) => answers.set(method, values),
    down: () => {
      ready = false;
    },
    gap: () => {
      view = reduce(view, { type: 'reconnected', threadId: 'thread-main' });
    },
  };
}

describe('Codex protocol turns', () => {
  test('idle queues the exact text because another writer can start before dispatch', async () => {
    const w = world();
    expect(await sendProtocol(w.thread, { text: '--hello\n[agent banner]' })).toEqual({
      kind: 'queued',
      submissionId: 'queued-1',
    });
    expect(w.calls).toEqual([
      {
        method: 'thread/queue/add',
        params: {
          threadId: 'thread-main',
          input: [{ type: 'text', text: '--hello\n[agent banner]', text_elements: [] }],
          clientUserMessageId: expect.any(String),
        },
      },
      { method: 'thread/queue/start', params: { threadId: 'thread-main', queuedSubmissionId: 'queued-1' } },
    ]);
  });

  test('a stale idle view never merges a send into the other writer’s active turn', async () => {
    // Arrange: the server already has a turn, while our view has not seen its notification.
    const w = world('idle');
    const calls: string[] = [];
    const thread = {
      ...w.thread,
      link: {
        ...w.thread.link,
        request: async (method: string) => {
          calls.push(method);
          return method === 'thread/queue/start'
            ? {
                ok: false as const,
                reason: 'refused' as const,
                method,
                code: -32600,
                message: 'thread already has an active or pending turn',
              }
            : method === 'turn/start'
              ? { ok: true as const, result: { turn: { id: 'other-writer-turn', status: 'inProgress' } } }
              : { ok: true as const, result: { queuedSubmission: { id: 'next', clientUserMessageId: 'msg-next' } } };
        },
      },
    };

    // Act + Assert: only the queue can preserve a separate turn at the server.
    expect(await sendProtocol(thread, { text: 'next turn' })).toEqual({ kind: 'queued', submissionId: 'next' });
    expect(calls).toEqual(['thread/queue/add', 'thread/queue/start']);
  });

  for (const status of ['idle', 'active'] as const)
    test(`${status} view starts the exact queued item when the server is idle, including a stale busy view`, async () => {
      // Arrange: the snapshot may still name the turn that just ended.
      const w = world(status, status === 'active' ? 'turn-ended' : undefined);
      w.answer({ ok: true, result: { turn: { id: 'separate-turn', status: 'inProgress' } } }, 'thread/queue/start');
      // Act + Assert
      expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'started', turnId: 'separate-turn' });
      expect(w.calls.map(call => call.method)).toEqual(['thread/queue/add', 'thread/queue/start']);
      expect(w.calls[1]?.params).toEqual({ threadId: 'thread-main', queuedSubmissionId: 'queued-1' });
    });

  test('a refused queue start removes the exact queued item before allowing typed fallback', async () => {
    const w = world();
    w.answer({ ok: false, reason: 'refused', method: 'thread/queue/start', code: -32601, message: 'not supported' });
    expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({
      kind: 'unavailable',
      reason: 'queue-not-started',
    });
    expect(w.calls.map(call => call.method)).toEqual(['thread/queue/add', 'thread/queue/start', 'thread/queue/delete']);
    expect(w.calls[2]?.params).toEqual({ threadId: 'thread-main', queuedSubmissionId: 'queued-1' });
  });

  for (const result of [{ deleted: false }, {}, { deleted: 'true' }])
    test(`without proof of deletion a refused queue start cannot be resent: ${JSON.stringify(result)}`, async () => {
      const w = world();
      w.answer({ ok: false, reason: 'refused', method: 'thread/queue/start', message: 'not supported' });
      w.answer({ ok: true, result }, 'thread/queue/delete');
      expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
    });

  test('a failed deletion is uncertain, never a second send', async () => {
    const w = world();
    w.answer({ ok: false, reason: 'refused', method: 'thread/queue/start', message: 'not supported' });
    w.answer({ ok: false, reason: 'timeout', method: 'thread/queue/delete' });
    expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
    expect(w.calls.map(call => call.method)).toContain('thread/queue/list');
  });

  test('a deletion with a lost reply is unconfirmed even when the history shows no turn of ours: only a confirmed delete proves non-delivery', async () => {
    const w = world();
    w.answer({ ok: false, reason: 'refused', method: 'thread/queue/start', message: 'not supported' });
    w.answer({ ok: false, reason: 'timeout', method: 'thread/queue/delete' });
    w.answer({ ok: true, result: { data: [], nextCursor: null } }, 'thread/queue/list');
    w.answer({ ok: true, result: { thread: { id: 'thread-main', turns: [] } } }, 'thread/read');
    expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({
      kind: 'unavailable',
      reason: 'unconfirmed',
    });
    expect(w.calls.slice(3)).toEqual([
      { method: 'thread/queue/list', params: { threadId: 'thread-main', limit: 100 } },
      { method: 'thread/read', params: { threadId: 'thread-main', includeTurns: true } },
    ]);
  });

  test('a paginated queue cannot prove absence even when the next page is empty', async () => {
    const w = world();
    w.answer({ ok: false, reason: 'refused', method: 'thread/queue/start', message: 'not supported' });
    w.answer({ ok: false, reason: 'timeout', method: 'thread/queue/delete' });
    w.sequence(
      'thread/queue/list',
      { ok: true, result: { data: [{ id: 'unrelated' }], nextCursor: 'page-2' } },
      { ok: true, result: { data: [], nextCursor: null } },
    );
    w.answer({ ok: true, result: { thread: { id: 'thread-main', turns: [] } } }, 'thread/read');
    expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({
      kind: 'unavailable',
      reason: 'unconfirmed',
    });
    expect(w.calls.filter(call => call.method === 'thread/queue/list').map(call => call.params)).toEqual([
      { threadId: 'thread-main', limit: 100 },
    ]);
    expect(w.calls.at(-1)?.method).toBe('thread/queue/list');
  });

  for (const count of [1, 100])
    test(`the exact item in a complete ${count}-item snapshot stays queued`, async () => {
      const w = world();
      w.answer({ ok: false, reason: 'timeout', method: 'thread/queue/start' });
      w.answer(
        {
          ok: true,
          result: {
            data: Array.from({ length: count }, (_, n) => ({ id: n === count - 1 ? 'queued-1' : `other-${n}` })),
            nextCursor: null,
          },
        },
        'thread/queue/list',
      );
      expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'queued', submissionId: 'queued-1' });
      expect(w.calls.at(-1)?.method).toBe('thread/queue/list');
    });

  test('unbounded queue pagination remains uncertain without deleting or sending again', async () => {
    const w = world();
    w.answer({ ok: false, reason: 'timeout', method: 'thread/queue/start' });
    w.sequence(
      'thread/queue/list',
      ...Array.from({ length: 101 }, (_, n) => ({
        ok: true as const,
        result: { data: [], nextCursor: `page-${n}` },
      })),
    );
    expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
    expect(w.calls.filter(call => call.method === 'thread/queue/list')).toHaveLength(1);
    expect(w.calls.some(call => call.method === 'thread/read' || call.method === 'thread/queue/delete')).toBe(false);
  });

  for (const result of [
    { data: [{ id: 'queued-1' }], nextCursor: 'more' },
    { data: Array.from({ length: 101 }, (_, n) => ({ id: `other-${n}` })), nextCursor: null },
    { data: [...Array.from({ length: 100 }, (_, n) => ({ id: `other-${n}` })), { id: 'queued-1' }], nextCursor: null },
  ])
    test(`an incomplete or over-cap snapshot stops reconciliation at one read (${result.data.length}, ${result.nextCursor})`, async () => {
      const w = world();
      w.answer({ ok: false, reason: 'timeout', method: 'thread/queue/start' });
      w.answer({ ok: true, result }, 'thread/queue/list');
      expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
      expect(w.calls.map(call => call.method)).toEqual(['thread/queue/add', 'thread/queue/start', 'thread/queue/list']);
    });

  test('deleting a predecessor between offset pages cannot hide the target and allow a duplicate', async () => {
    // Arrange: the reviewer's position-26 race. Page one is stale as soon as a predecessor is deleted.
    const w = world();
    w.answer({ ok: false, reason: 'timeout', method: 'thread/queue/start' });
    const queue = [...Array.from({ length: 25 }, (_, n) => ({ id: `before-${n}` })), { id: 'queued-1' }];
    const calls: { method: string; params: unknown }[] = [];
    const thread = {
      ...w.thread,
      link: {
        ...w.thread.link,
        request: async (method: string, params: unknown) => {
          calls.push({ method, params });
          if (method !== 'thread/queue/list') return w.thread.link.request(method, params);
          const { limit = 25, cursor = '0' } = params as { limit?: number; cursor?: string };
          const offset = Number(cursor);
          const data = queue.slice(offset, offset + limit);
          const nextCursor = offset + limit < queue.length ? String(offset + limit) : null;
          if (nextCursor !== null) queue.shift();
          return { ok: true as const, result: { data, nextCursor } };
        },
      },
    };
    w.answer({ ok: true, result: { thread: { id: 'thread-main', turns: [] } } }, 'thread/read');
    // Act + Assert: a single snapshot still sees the submission; it is never typed a second time.
    expect(await sendProtocol(thread, { text: 'next' })).toEqual({ kind: 'queued', submissionId: 'queued-1' });
    expect(queue.some(item => item.id === 'queued-1')).toBe(true);
    expect(calls.filter(call => call.method === 'thread/queue/list')).toEqual([
      { method: 'thread/queue/list', params: { threadId: 'thread-main', limit: 100 } },
    ]);
  });

  for (const operation of ['start', 'delete']) {
    test(`a lost ${operation} reply leaves the exact still-queued item to run without another send`, async () => {
      const w = world();
      w.answer({ ok: false, reason: 'refused', method: 'thread/queue/start', message: 'not supported' });
      w.answer({ ok: false, reason: 'timeout', method: `thread/queue/${operation}` });
      w.answer({ ok: true, result: { data: [{ id: 'queued-1' }], nextCursor: null } }, 'thread/queue/list');
      expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'queued', submissionId: 'queued-1' });
      expect(w.calls.filter(call => call.method === 'thread/queue/add')).toHaveLength(1);
      expect(w.calls.at(-1)?.method).toBe('thread/queue/list');
    });

    test(`a lost ${operation} reply finds the exact client message in its delivered turn`, async () => {
      const w = world();
      w.answer({ ok: false, reason: 'refused', method: 'thread/queue/start', message: 'not supported' });
      w.answer({ ok: false, reason: 'timeout', method: `thread/queue/${operation}` });
      w.answer({ ok: true, result: { data: [], nextCursor: null } }, 'thread/queue/list');
      w.answer(
        {
          ok: true,
          result: {
            thread: {
              id: 'thread-main',
              turns: [
                { id: 'other-turn', items: [{ type: 'userMessage', id: 'other-item', clientId: 'other-message' }] },
                {
                  id: 'delivered-turn',
                  items: [
                    { type: 'agentMessage', id: 'agent-item' },
                    { type: 'userMessage', id: 'server-item', clientId: 'user-msg-1' },
                  ],
                },
              ],
            },
          },
        },
        'thread/read',
      );
      expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'started', turnId: 'delivered-turn' });
      expect(w.calls.at(-1)?.method).toBe('thread/read');
    });
  }

  for (const result of [
    { thread: { id: 'wrong-thread', turns: [] } },
    { thread: { id: 'thread-main' } },
    { thread: { id: 'thread-main', turns: [{ id: 'turn', items: null }] } },
    { thread: { id: 'thread-main', turns: [{ id: 'turn', items: [{ type: 'userMessage' }] }] } },
    {},
  ])
    test(`an incomplete thread read never proves absence: ${JSON.stringify(result)}`, async () => {
      const w = world();
      w.answer({ ok: false, reason: 'timeout', method: 'thread/queue/start' });
      w.answer({ ok: true, result: { data: [], nextCursor: null } }, 'thread/queue/list');
      w.answer({ ok: true, result }, 'thread/read');
      expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
      expect(w.calls.at(-1)?.method).toBe('thread/read');
    });

  test('failed thread read after an empty queue suppresses fallback', async () => {
    const w = world();
    w.answer({ ok: false, reason: 'timeout', method: 'thread/queue/start' });
    w.answer({ ok: true, result: { data: [], nextCursor: null } }, 'thread/queue/list');
    w.answer({ ok: false, reason: 'timeout', method: 'thread/read' });
    expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
    expect(w.calls.at(-1)?.method).toBe('thread/read');
    expect(w.calls.some(call => call.method === 'thread/queue/delete')).toBe(false);
  });

  for (const result of [{}, { data: [], nextCursor: 'more' }, { data: [{ id: 1 }], nextCursor: null }])
    test(`unproved or paginated queue absence never permits another send: ${JSON.stringify(result)}`, async () => {
      const w = world();
      w.answer({ ok: false, reason: 'timeout', method: 'thread/queue/start' });
      w.answer({ ok: true, result }, 'thread/queue/list');
      expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
      expect(w.calls.at(-1)?.method).toBe('thread/queue/list');
    });

  for (const result of [{}, { turn: { id: '', status: 'inProgress' } }])
    test(`an unproved queue start is uncertain: ${JSON.stringify(result)}`, async () => {
      const w = world();
      w.answer({ ok: true, result }, 'thread/queue/start');
      expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
      expect(w.calls.map(call => call.method)).toEqual(['thread/queue/add', 'thread/queue/start', 'thread/queue/list']);
    });

  test('a lost queue start acknowledgement is uncertain, since its item may already have started', async () => {
    const w = world();
    w.answer({ ok: false, reason: 'timeout', method: 'thread/queue/start' });
    expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
    expect(w.calls.map(call => call.method)).toEqual(['thread/queue/add', 'thread/queue/start', 'thread/queue/list']);
  });

  test('busy queues for the next turn, never turn/start or steer', async () => {
    const w = world('active', 'turn-busy');
    w.answer({ ok: true, result: { queuedSubmission: { id: 'queued-1', clientUserMessageId: 'user-msg-1' } } });
    expect(await sendProtocol(w.thread, { text: 'next please', expectedTurnId: 'turn-busy' })).toEqual({
      kind: 'queued',
      submissionId: 'queued-1',
    });
    expect(w.calls).toHaveLength(2);
    expect(w.calls[0]?.method).toBe('thread/queue/add');
    expect(w.calls[0]?.params).toMatchObject({
      threadId: 'thread-main',
      input: [{ type: 'text', text: 'next please', text_elements: [] }],
      clientUserMessageId: expect.any(String),
    });
  });

  test('stale expected turn refuses without sending', async () => {
    const w = world('active', 'turn-newer');
    expect(await sendProtocol(w.thread, { text: 'old', expectedTurnId: 'turn-old' })).toMatchObject({
      kind: 'unavailable',
    });
    expect(w.calls).toEqual([]);
  });

  test('expected turn while idle refuses without starting a new turn', async () => {
    const w = world();
    expect(await sendProtocol(w.thread, { text: 'old', expectedTurnId: 'turn-old' })).toMatchObject({
      kind: 'unavailable',
    });
    expect(w.calls).toEqual([]);
  });

  for (const status of ['unknown', 'idle'] as const)
    test(`a down link or unproved ${status} view sends nothing`, async () => {
      const w = world(status);
      if (status === 'idle') w.down();
      expect(await sendProtocol(w.thread, { text: 'hello' })).toMatchObject({ kind: 'unavailable' });
      expect(w.calls).toEqual([]);
    });

  test('a reconnect invalidates the previous view', async () => {
    const w = world('active', 'turn-old');
    w.gap();
    expect(await sendProtocol(w.thread, { text: 'hello' })).toMatchObject({ kind: 'unavailable' });
    expect(w.calls).toEqual([]);
  });

  for (const result of [
    {},
    { turn: { id: 'already-active', status: 'inProgress' } },
    { queuedSubmission: { id: '', clientUserMessageId: 'user-msg-1' } },
    { queuedSubmission: { id: 12, clientUserMessageId: 'user-msg-1' } },
    { queuedSubmission: { id: 'queued-1' } },
  ])
    test(`an unproved successful send is unconfirmed: ${JSON.stringify(result)}`, async () => {
      const w = world();
      w.answer({ ok: true, result });
      expect(await sendProtocol(w.thread, { text: 'hello' })).toMatchObject({
        kind: 'unavailable',
        reason: 'unconfirmed',
      });
    });

  for (const reason of ['timeout', 'link-down', 'stopped'] as const)
    test(`${reason} after dispatch is unconfirmed, never safe to type twice`, async () => {
      const w = world();
      w.answer({ ok: false, reason, method: 'thread/queue/add' });
      expect(await sendProtocol(w.thread, { text: 'hello' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
    });

  test('server refusal is unavailable, without copying its message', async () => {
    const w = world();
    w.answer({ ok: false, reason: 'refused', method: 'thread/queue/add', message: 'PRIVATE_TEXT' });
    expect(await sendProtocol(w.thread, { text: 'hello' })).toEqual({ kind: 'unavailable', reason: 'refused' });
  });

  test('stop interrupts exactly the fresh active turn', async () => {
    const w = world('active', 'turn-busy');
    w.answer({ ok: true, result: {} });
    expect(await stopProtocol(w.thread, 'turn-busy')).toEqual({ kind: 'interrupted', turnId: 'turn-busy' });
    expect(w.calls).toEqual([{ method: 'turn/interrupt', params: { threadId: 'thread-main', turnId: 'turn-busy' } }]);
  });

  test('a turn-started event proves the interrupt before the active status notification arrives', async () => {
    const w = world('idle', 'turn-busy');
    w.answer({ ok: true, result: {} });
    expect(await stopProtocol(w.thread, 'turn-busy')).toEqual({ kind: 'interrupted', turnId: 'turn-busy' });
    expect(w.calls).toEqual([{ method: 'turn/interrupt', params: { threadId: 'thread-main', turnId: 'turn-busy' } }]);
  });

  test('the shared turns port queues and interrupts the current turn, then refuses a reconnect gap', async () => {
    const w = world('active', 'turn-busy');
    const turns = protocolTurns(w.thread);
    w.answer({ ok: true, result: { queuedSubmission: { id: 'next-1', clientUserMessageId: 'user-msg-1' } } });
    expect(await turns.send({ text: 'next', expectedTurnId: 'turn-busy' })).toEqual({
      kind: 'queued',
      submissionId: 'next-1',
    });
    w.answer({ ok: true, result: {} });
    expect(await turns.stop('turn-busy')).toEqual({ kind: 'interrupted', turnId: 'turn-busy' });
    w.gap();
    expect(await turns.stop('turn-busy')).toMatchObject({ kind: 'unavailable' });
    expect(w.calls.map(call => call.method)).toEqual(['thread/queue/add', 'thread/queue/start', 'turn/interrupt']);
  });

  test('an unproved queue acknowledgement is uncertain, so the busy send cannot be typed twice', async () => {
    const w = world('active', 'turn-busy');
    w.answer({ ok: true, result: { queuedSubmission: { id: '' } } });
    expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
    expect(w.calls).toHaveLength(1);
  });

  for (const status of ['idle', 'active', 'unknown'] as const)
    test(`wrong stop id in ${status} is refused without a request`, async () => {
      const w = world(status, status === 'active' ? 'turn-new' : undefined);
      expect(await stopProtocol(w.thread, 'turn-old')).toMatchObject({ kind: 'unavailable' });
      expect(w.calls).toEqual([]);
    });

  test('a down link cannot interrupt', async () => {
    const w = world('active', 'turn-busy');
    w.down();
    expect(await stopProtocol(w.thread, 'turn-busy')).toMatchObject({ kind: 'unavailable' });
    expect(w.calls).toEqual([]);
  });

  test('server rejects a turn that changed after the view was read', async () => {
    const w = world('active', 'turn-busy');
    w.answer({ ok: false, reason: 'refused', method: 'turn/interrupt', message: 'wrong turn' });
    expect(await stopProtocol(w.thread, 'turn-busy')).toEqual({ kind: 'unavailable', reason: 'refused' });
  });

  function injected(thread: CodexProtocolThread<CodexEvent, CodexView> | undefined, available = true, expired = false) {
    let cancelled = false;
    const part = injectPart({
      options: { protocol: available ? { threads: { thread: async () => thread } } : undefined },
      kernel: {
        state: { read: async () => ({ ok: true, value: { channel: 'protocol' } }) },
        clock: {
          after: (_delay: unknown, expire: () => void) => {
            if (expired) expire();
            return () => {
              cancelled = true;
            };
          },
        },
        log: { warn: () => {} },
      },
    } as unknown as HarnessContext);
    return { inject: (text: string) => part.inject!('f1' as FerretId, text), cancelled: () => cancelled };
  }

  test('protocol injection uses the shared link and cancels the connection deadline', async () => {
    const w = world();
    const part = injected(w.thread);
    expect(await part.inject('hello')).toBe('handed');
    expect(part.cancelled()).toBe(true);
    expect(w.calls[0]?.method).toBe('thread/queue/add');
  });

  test('an expired connection deadline cannot dispatch a send', async () => {
    const w = world();
    const part = injected(w.thread, true, true);
    expect(await part.inject('hello')).toBe('unavailable');
    expect(w.calls).toEqual([]);
    expect(part.cancelled()).toBe(true);
  });

  for (const available of [false, true])
    test(`protocol injection with no proved link (${available}) falls back to typing`, async () => {
      expect(await injected(undefined, available).inject('hello')).toBe('unavailable');
    });

  test('unconfirmed protocol injection must not be typed a second time', async () => {
    const w = world();
    w.answer({ ok: false, reason: 'timeout', method: 'thread/queue/add' });
    expect(await injected(w.thread).inject('hello')).toBe('uncertain');
  });

  test('refused protocol injection allows the existing typed fallback', async () => {
    const w = world();
    w.answer({ ok: false, reason: 'refused', method: 'thread/queue/add', message: 'no' });
    expect(await injected(w.thread).inject('hello')).toBe('unavailable');
  });
});

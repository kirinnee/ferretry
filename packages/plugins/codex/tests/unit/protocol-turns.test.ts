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
  let answer: CodexRequestResult = { ok: true, result: { turn: { id: 'turn-new' } } };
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
        return answer;
      },
      events: async function* () {},
      stop: async () => {},
    },
  };
  return {
    thread,
    calls,
    answer: (value: CodexRequestResult) => {
      answer = value;
    },
    down: () => {
      ready = false;
    },
    gap: () => {
      view = reduce(view, { type: 'reconnected', threadId: 'thread-main' });
    },
  };
}

describe('Codex protocol turns', () => {
  test('idle starts with the exact text and proves the returned turn id', async () => {
    const w = world();
    expect(await sendProtocol(w.thread, { text: '--hello\n[agent banner]' })).toEqual({
      kind: 'started',
      turnId: 'turn-new',
    });
    expect(w.calls).toEqual([
      {
        method: 'turn/start',
        params: {
          threadId: 'thread-main',
          input: [{ type: 'text', text: '--hello\n[agent banner]', text_elements: [] }],
        },
      },
    ]);
  });

  test('busy queues for the next turn, never turn/start or steer', async () => {
    const w = world('active', 'turn-busy');
    w.answer({ ok: true, result: { queuedSubmission: { id: 'queued-1' } } });
    expect(await sendProtocol(w.thread, { text: 'next please', expectedTurnId: 'turn-busy' })).toEqual({
      kind: 'queued',
      submissionId: 'queued-1',
    });
    expect(w.calls).toHaveLength(1);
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

  for (const result of [{}, { turn: { id: '' } }, { turn: { id: 12 } }])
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
      w.answer({ ok: false, reason, method: 'turn/start' });
      expect(await sendProtocol(w.thread, { text: 'hello' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
    });

  test('server refusal is unavailable, without copying its message', async () => {
    const w = world();
    w.answer({ ok: false, reason: 'refused', method: 'turn/start', message: 'PRIVATE_TEXT' });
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
    w.answer({ ok: true, result: { queuedSubmission: { id: 'next-1' } } });
    expect(await turns.send({ text: 'next', expectedTurnId: 'turn-busy' })).toEqual({
      kind: 'queued',
      submissionId: 'next-1',
    });
    w.answer({ ok: true, result: {} });
    expect(await turns.stop('turn-busy')).toEqual({ kind: 'interrupted', turnId: 'turn-busy' });
    w.gap();
    expect(await turns.stop('turn-busy')).toMatchObject({ kind: 'unavailable' });
    expect(w.calls.map(call => call.method)).toEqual(['thread/queue/add', 'turn/interrupt']);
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
    expect(w.calls[0]?.method).toBe('turn/start');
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
    w.answer({ ok: false, reason: 'timeout', method: 'turn/start' });
    expect(await injected(w.thread).inject('hello')).toBe('uncertain');
  });

  test('refused protocol injection allows the existing typed fallback', async () => {
    const w = world();
    w.answer({ ok: false, reason: 'refused', method: 'turn/start', message: 'no' });
    expect(await injected(w.thread).inject('hello')).toBe('unavailable');
  });
});

import { describe, expect, test } from 'bun:test';
import type { Duration } from '@ferretry/std';
import type { CodexProtocolThread } from '../../contract/protocol-route.ts';
import type { CodexRequestResult } from '../../contract/link.ts';
import type { CodexEvent } from '../../daemon/lib/app-server/events.ts';
import { emptyView, reduce, type CodexView } from '../../daemon/lib/app-server/view.ts';
import { sendProtocol } from '../../daemon/harness/parts/inject.ts';

// THE RACE (found by the Codex SIT, M15, on a loaded box): on an IDLE thread the pinned server starts a queued item by ITSELF between
// `thread/queue/add` and our `thread/queue/start`, so the start answers "queued submission not found" and the delete says `deleted: false`.
// The history then already holds the new turn but with NO ITEMS YET (its userMessage is not recorded). Reading that as "absent" refused a
// message that was running, and the Mailbox could type it a second time.

const CLIENT = 'user-msg-1';
const ids = { threadId: 'thread-main' };

const userTurn = (id: string, clientId: string) => ({
  id,
  items: [{ type: 'userMessage', clientId }, { type: 'agentMessage' }],
});
const history = (...turns: readonly { id: string; items: readonly unknown[] }[]): CodexRequestResult => ({
  ok: true,
  result: { thread: { id: 'thread-main', turns } },
});

function consumedWorld(reads: readonly CodexRequestResult[]) {
  const view: CodexView = reduce(emptyView, {
    type: 'thread-status',
    threadId: 'thread-main',
    status: 'idle',
    flags: [],
  });
  const calls: string[] = [];
  const left = [...reads];
  const last = reads.at(-1);
  const answers = new Map<string, CodexRequestResult>([
    ['thread/queue/add', { ok: true, result: { queuedSubmission: { id: 'queued-1', clientUserMessageId: CLIENT } } }],
    [
      'thread/queue/start',
      {
        ok: false,
        reason: 'refused',
        method: 'thread/queue/start',
        code: -32600,
        message: 'queued submission not found: queued-1',
      },
    ],
    ['thread/queue/delete', { ok: true, result: { deleted: false } }],
    ['thread/queue/list', { ok: true, result: { data: [], nextCursor: null } }],
  ]);
  const thread: CodexProtocolThread<CodexEvent, CodexView> = {
    ...ids,
    view: () => view,
    link: {
      state: 'ready',
      request: async method => {
        calls.push(method);
        if (method === 'thread/read') return left.shift() ?? last ?? history();
        return answers.get(method) ?? { ok: false, reason: 'refused', method, message: 'unexpected method' };
      },
      events: async function* () {},
      stop: async () => {},
    },
  };
  const pauses: number[] = [];
  const pause = async (delay: Duration): Promise<void> => {
    pauses.push(delay);
  };
  return { thread, calls, pause, pauses };
}

const reads = (calls: readonly string[]): number => calls.filter(method => method === 'thread/read').length;

describe('a queued item the server started itself', () => {
  test('a turn that is open with no items yet is no proof of absence: unconfirmed, never refused', async () => {
    const w = consumedWorld([history(userTurn('turn-1', 'someone-else'), { id: 'turn-2', items: [] })]);
    expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
  });

  test('given a pause it reads again and settles as started once the turn holds the user message', async () => {
    const w = consumedWorld([
      history({ id: 'turn-2', items: [] }),
      history({ id: 'turn-2', items: [] }),
      history({ id: 'turn-2', items: [{ type: 'userMessage', clientId: CLIENT }] }),
    ]);
    expect(await sendProtocol(w.thread, { text: 'next' }, undefined, w.pause)).toEqual({
      kind: 'started',
      turnId: 'turn-2',
    });
    expect(reads(w.calls)).toBe(3);
    expect(w.pauses).toHaveLength(2);
    expect(w.calls.filter(method => method === 'thread/queue/add')).toHaveLength(1);
    expect(w.calls).not.toContain('turn/start');
  });

  test('a turn that stays empty is bounded: a few reads, then unconfirmed, and the message is never sent again', async () => {
    const w = consumedWorld([history({ id: 'turn-2', items: [] })]);
    expect(await sendProtocol(w.thread, { text: 'next' }, undefined, w.pause)).toEqual({
      kind: 'unavailable',
      reason: 'unconfirmed',
    });
    expect(reads(w.calls)).toBe(25);
    expect(w.pauses).toHaveLength(24);
    expect(w.calls.filter(method => method === 'thread/queue/add')).toHaveLength(1);
  });

  test('the item reappearing in the queue while we wait is queued, not lost', async () => {
    const w = consumedWorld([history({ id: 'turn-2', items: [] })]);
    let lists = 0;
    const inner = w.thread.link.request;
    const thread = {
      ...w.thread,
      link: {
        ...w.thread.link,
        request: async (method: string, params: unknown, options?: unknown) => {
          if (method === 'thread/queue/list') {
            lists += 1;
            return { ok: true as const, result: { data: lists > 1 ? [{ id: 'queued-1' }] : [], nextCursor: null } };
          }
          return (inner as (m: string, p: unknown, o?: unknown) => ReturnType<typeof inner>)(method, params, options);
        },
      },
    } as CodexProtocolThread<CodexEvent, CodexView>;
    expect(await sendProtocol(thread, { text: 'next' }, undefined, w.pause)).toEqual({
      kind: 'queued',
      submissionId: 'queued-1',
    });
  });

  // The history may simply not hold the turn yet (or only the compaction that runs before the user message): none of these is proof.
  for (const [name, turns] of [
    ['no turn at all', []],
    ['only the previous, finished turn', [userTurn('turn-1', 'someone-else')]],
    [
      'a new turn holding only the compaction that precedes the user message',
      [userTurn('turn-1', 'someone-else'), { id: 'turn-2', items: [{ type: 'contextCompaction' }] }],
    ],
  ] as const)
    test(`${name}: the item has left the queue, so it is unconfirmed, never "not started"`, async () => {
      const w = consumedWorld([history(...turns)]);
      expect(await sendProtocol(w.thread, { text: 'next' })).toEqual({ kind: 'unavailable', reason: 'unconfirmed' });
      const settled = consumedWorld([history(...turns)]);
      expect(await sendProtocol(settled.thread, { text: 'next' }, undefined, settled.pause)).toEqual({
        kind: 'unavailable',
        reason: 'unconfirmed',
      });
      expect(reads(settled.calls)).toBe(25);
    });

  test('a turn that first shows only the compaction settles as started once the user message is recorded', async () => {
    const w = consumedWorld([
      history({ id: 'turn-2', items: [{ type: 'contextCompaction' }] }),
      history({ id: 'turn-2', items: [{ type: 'contextCompaction' }, { type: 'userMessage', clientId: CLIENT }] }),
    ]);
    expect(await sendProtocol(w.thread, { text: 'next' }, undefined, w.pause)).toEqual({
      kind: 'started',
      turnId: 'turn-2',
    });
    expect(w.calls.filter(method => method === 'thread/queue/add')).toHaveLength(1);
  });

  test('only our own confirmed delete proves non-delivery: the server says deleted, so the typed fallback may run', async () => {
    const w = consumedWorld([history(userTurn('turn-1', 'someone-else'))]);
    const inner = w.thread.link.request;
    const thread = {
      ...w.thread,
      link: {
        ...w.thread.link,
        request: async (method: string, params: unknown, options?: unknown) =>
          method === 'thread/queue/delete'
            ? { ok: true as const, result: { deleted: true } }
            : (inner as (m: string, p: unknown, o?: unknown) => ReturnType<typeof inner>)(method, params, options),
      },
    } as CodexProtocolThread<CodexEvent, CodexView>;
    expect(await sendProtocol(thread, { text: 'next' }, undefined, w.pause)).toEqual({
      kind: 'unavailable',
      reason: 'queue-not-started',
    });
    expect(reads(w.calls)).toBe(0);
  });
});

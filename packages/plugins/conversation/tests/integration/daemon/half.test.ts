import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import mailboxDaemon from '@ferretry/core-mailbox/daemon';
import { fixedClock, MemoryStateFolder, owner, testHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import { ANSWERS_STATE, CONVERSATION_STATE, INBOX_STATE, QUEUE_STATE, SENDS_STATE } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';
import { StateAnswerLedger } from '../../../daemon/questions/adapters/index.ts';
import { StateQueueStore } from '../../../daemon/queue/adapters/index.ts';
import { StateSendChannel, StateSendLedger } from '../../../daemon/delivery/adapters/index.ts';
import { parseSessionId } from '../../../daemon/seams/ferret-id.ts';
import type { SendRecord } from '../../../daemon/seams/ledger-types.ts';

const clock = { now: () => instantFromEpochMs(1_794_052_800_000) };
const f1 = parseSessionId('f1');

describe('conversation state adapters, on the kernel state port', () => {
  test('the queue store appends events and folds them into messages, skipping an event it does not know', async () => {
    const state = new MemoryStateFolder().port(CONVERSATION_STATE);
    const store = new StateQueueStore(state);
    await state.append<unknown>(QUEUE_STATE, { v: 1, kind: 'bogus' }, 'f1');
    await store.append(f1, {
      v: 1,
      kind: 'enqueued',
      at: clock.now(),
      message: {
        v: 1,
        id: 'm1',
        sender: 'human',
        text: 'hi',
        attachmentIds: [],
        enqueuedAt: clock.now(),
        state: 'queued',
        stateAt: clock.now(),
        revision: 1,
      },
    });
    await store.append(f1, { v: 1, kind: 'moved', at: clock.now(), id: 'm1', state: 'cancelled' });
    const messages = await store.messages(f1);
    expect(messages.map(message => [message.id, message.state, message.version])).toEqual([['m1', 'cancelled', 2]]);
  });

  test('the send ledger is last-write-wins per send and refuses a second accept of the same send', async () => {
    const state = new MemoryStateFolder().port(CONVERSATION_STATE);
    const ledger = new StateSendLedger(state, clock);
    const record = {
      sendId: 's1',
      path: 'direct',
      fate: 'accepted',
      message: 'hello',
      acceptedAt: clock.now(),
      acceptedTurn: 1,
    } as unknown as SendRecord;
    expect((await ledger.accept(f1, record)).created).toBe(true);
    expect((await ledger.accept(f1, record)).created).toBe(false);
    const settled = await ledger.settle(f1, 's1', { fate: 'delivered' } as never);
    expect(settled?.fate).toBe('delivered');
    expect((await ledger.list(f1)).map(entry => entry.fate)).toEqual(['delivered']);
    expect(await ledger.withdraw(f1, 's1', 'late')).toBeUndefined();
    const lines: unknown[] = [];
    for await (const line of state.lines<unknown>(SENDS_STATE, 'f1')) lines.push(line);
    expect(lines).toHaveLength(2);
  });

  test('every stored line of a send is told once, after it can be read', async () => {
    const state = new MemoryStateFolder().port(CONVERSATION_STATE);
    const told: string[] = [];
    let stored = 0;
    const append = state.append.bind(state);
    state.append = async (...line: Parameters<typeof append>) => {
      const answer = await append(...line);
      stored += 1;
      return answer;
    };
    const ledger = new StateSendLedger(state, clock, (ferret, sendId) => told.push(`${ferret} ${sendId} ${stored}`));
    const record = { sendId: 's1', path: 'direct', fate: 'accepted', message: 'hello' } as unknown as SendRecord;
    await ledger.accept(f1, record);
    // A second accept of the same send stores nothing, so nothing is told.
    await ledger.accept(f1, record);
    await ledger.settle(f1, 's1', { fate: 'delivered' } as never);
    expect(told).toEqual(['f1 s1 1', 'f1 s1 2']);
  });

  test('a withdrawn send can be accepted again, and an unusable line is skipped', async () => {
    const state = new MemoryStateFolder().port(CONVERSATION_STATE);
    const ledger = new StateSendLedger(state, clock);
    await state.append<unknown>(SENDS_STATE, { nothing: true }, 'f1');
    const record = { sendId: 's2', path: 'direct', fate: 'accepted', message: 'm' } as unknown as SendRecord;
    await ledger.accept(f1, record);
    expect((await ledger.withdraw(f1, 's2', 'changed my mind'))?.fate).toBe('withdrawn');
    expect((await ledger.accept(f1, record)).created).toBe(true);
  });

  test('the answer ledger keeps the last receipt per request, and records a resolution as an accepted receipt', async () => {
    const state = new MemoryStateFolder().port(CONVERSATION_STATE);
    const ledger = new StateAnswerLedger(state, clock);
    const base = { requestId: 'r1', toolUseId: 't1', fingerprint: 'fp', acceptedAt: clock.now() };
    await ledger.append(f1, { ...base, outcome: 'accepted' });
    await ledger.append(f1, { ...base, outcome: 'failed', reason: 'pane gone' });
    const read = await ledger.read(f1, 'r1');
    expect(read?.outcome).toBe('failed');
    const lines: unknown[] = [];
    for await (const line of state.lines<unknown>(ANSWERS_STATE, 'f1')) lines.push(line);
    expect(lines.at(-1)).toMatchObject({ outcome: 'accepted', resolution: 'failed' });
  });

  test('the channel writes what reached a ferret to its inbox', async () => {
    const state = new MemoryStateFolder().port(CONVERSATION_STATE);
    await new StateSendChannel(state).recordInbound(f1, { at: clock.now(), message: 'hi' } as never);
    const lines: unknown[] = [];
    for await (const line of state.lines<unknown>(INBOX_STATE, 'f1')) lines.push(line);
    expect(lines).toEqual([{ at: clock.now(), type: 'message', message: 'hi' }]);
  });
});

describe('conversation daemon half, through the kernel test host', () => {
  const ferrets = { get: async () => ({ id: 'f1' }), resolve: async () => ({ kind: 'unknown' as const }) };
  const boot = async () =>
    await testHost({
      plugins: [mailboxDaemon, daemon],
      fakes: { ferrets, asks: new StubAsksV2() },
      clock: fixedClock('2026-11-06T09:00:00Z'),
    });

  test('an empty queue reads as no messages', async () => {
    const host = await boot();
    const response = await host.request('GET', '/v1/ferrets/f1/queue', { as: owner() });
    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({ messages: [] });
  });

  for (const [name, route, file] of [
    ['the send ledger', '/v1/ferrets/f1/sends', SENDS_STATE],
    ['the queue', '/v1/ferrets/f1/queue', QUEUE_STATE],
  ] as const) {
    test(`${name} is a conditional read: 200 with an etag, 304 for a repeat, a new etag once a line is appended`, async () => {
      const host = await boot();
      const first = await host.request('GET', route, { as: owner() });
      expect(first.status).toBe(200);
      const tag = first.headers.get('etag');
      expect(tag).toMatch(/^"[A-Za-z0-9_-]{43}"$/u);

      const repeat = await host.request('GET', route, { as: owner(), headers: { 'if-none-match': tag as string } });
      expect(repeat.status).toBe(304);
      expect(repeat.body).toBe('');

      // Any line landing in the file moves its identity, whatever the line says.
      host.state('conversation').plant(file, '{"v":1}\n', 'f1');
      const changed = await host.request('GET', route, { as: owner(), headers: { 'if-none-match': tag as string } });
      expect(changed.status).toBe(200);
      expect(changed.headers.get('etag')).not.toBe(tag);
    });
  }

  test('a queue nobody wrote to, of a ferret nobody knows, is not found even to a reader holding a tag', async () => {
    const host = await testHost({
      plugins: [mailboxDaemon, daemon],
      fakes: {
        ferrets: { get: async () => undefined, resolve: async () => ({ kind: 'unknown' as const }) },
        asks: new StubAsksV2(),
      },
      clock: fixedClock('2026-11-06T09:00:00Z'),
    });
    const answered = await host.request('GET', '/v1/ferrets/f1/queue', {
      as: owner(),
      headers: { 'if-none-match': '*' },
    });
    expect(answered.status).toBe(404);
  });

  test('a send says plainly that the ferret’s terminal is not connected yet', async () => {
    // The harness gate is open, so a send reaches the terminal seam. This host's Ferrets fake offers no harness (the
    // seam is optional on the port), so the honest answer is that Conversation has no way to reach the terminal: 503,
    // said in a sentence, and the send is refused BEFORE its record, so nothing is typed and nothing is kept.
    const host = await boot();
    const send = async () =>
      await host.request('POST', '/v1/ferrets/f1/send', {
        as: owner(),
        headers: { 'x-fy-request-id': 'req-1' },
        body: { message: 'hello' },
      });
    const response = await send();
    expect(response.status).toBe(503);
    expect(response.json()).toEqual({
      code: 'plugin_unavailable',
      error: "Ferrets does not offer a way to reach this ferret's terminal, so Conversation cannot type into it yet.",
    });
    expect(host.state('conversation').raw(SENDS_STATE, 'f1')).toBeUndefined();
    // Nothing was kept, so the same send again is refused again, never read back as sent.
    const again = await send();
    expect(again.status).toBe(503);
    expect(again.json()).toMatchObject({ code: 'plugin_unavailable' });
    const queue = await host.request('GET', '/v1/ferrets/f1/queue', { as: owner() });
    expect(queue.json()).toMatchObject({ messages: [] });
  });

  test('the shared draft refuses a caller Gate gave no actor to, rather than guessing it is the owner', async () => {
    const host = await boot();
    const read = await host.request('GET', '/v1/ferrets/f1/shared-draft', { as: owner() });
    expect(read.status).toBe(403);
  });
});

describe('the merged half', () => {
  const boot = async () =>
    await testHost({
      plugins: [mailboxDaemon, daemon],
      fakes: {
        ferrets: {
          get: async () => ({ id: 'f1' }),
          list: async () => [],
          resolve: async () => ({ kind: 'unknown' as const }),
        },
        asks: new StubAsksV2(),
      },
      clock: fixedClock('2026-11-06T09:00:00Z'),
    });

  test('the pending question reads as none, and a transcript says no transcript is proved yet', async () => {
    const host = await boot();
    const question = await host.request('GET', '/v1/ferrets/f1/question', { as: owner() });
    expect(question.status).toBe(200);
    expect(question.json()).toEqual({ question: null });
    const logs = await host.request('GET', '/v1/ferrets/f1/logs', { as: owner() });
    expect(logs.status).toBe(409);
    expect(logs.json()).toMatchObject({ code: 'no_transcript' });
  });

  test('a link listing answers from the conversation index (empty while no harness offers history), and an unknown preview is a 404', async () => {
    const host = await boot();
    const links = await host.request('GET', '/v1/links/conversations', { as: owner() });
    expect(links.status).toBe(200);
    expect(links.json()).toMatchObject({ conversations: [], matched: 0, skipped: 0 });
    const preview = await host.request('GET', '/v1/links/conversations/claude-code/abc/preview', { as: owner() });
    expect(preview.status).toBe(404);
    const unknown = await host.request('GET', '/v1/renders/rd_000000000000000000000000/meta', { as: owner() });
    expect([400, 404]).toContain(unknown.status);
  });
});

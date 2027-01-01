import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import mailboxDaemon from '@ferretry/core-mailbox/daemon';
import { describe, expect, test } from 'bun:test';
import { fixedClock, owner, testHost } from '@ferretry/kernel/testing';
import type { HookInvoker } from '@ferretry/kernel/manifest';
import daemon from '../../../daemon/index.ts';
import { StateDraftRepository } from '../../../daemon/drafts/adapters/index.ts';
import { KeyedSerialExecutor } from '../../../daemon/seams/keyed-serial-executor.ts';
import { DRAWING_NOTES, type HarnessGate } from '@ferretry/core-mailbox/contract';
import { buildConversationA } from '../../support/conversation-half.ts';
import { TurnBoundaries } from '../../../daemon/turns/lib/index.ts';
import turns from '../../../daemon/features/turns.feature.ts';
import type { ConversationContext } from '../../../daemon/features/types.ts';
import { type AskFull, AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';

/** Neither action of the harness seam is used here, so both are held back. */
const CLOSED: HarnessGate = { send: false, interrupt: false };

const summary = (state: string) => ({ id: 'f1', state });

/** The same half, with the hooks it invokes replaced by recorders. */
function recording(options: { rewrite?: (text: string) => string; refuse?: string } = {}) {
  const seen: { hook: string; value: unknown }[] = [];
  const hooks = {
    observe: (hook: { name: string }, value: unknown) => void seen.push({ hook: hook.name, value }),
    transform: async (hook: { name: string }, value: { text: string }) => {
      seen.push({ hook: hook.name, value });
      if (options.refuse !== undefined) return { ok: false as const, error: options.refuse };
      return { ok: true as const, value: { ...value, text: options.rewrite?.(value.text) ?? value.text } };
    },
  } as unknown as HookInvoker;
  const built: { half?: ReturnType<NonNullable<typeof daemon.build>> } = {};
  const implementation = {
    ...daemon,
    build: (ctx: Parameters<NonNullable<typeof daemon.build>>[0]) => (built.half = daemon.build!({ ...ctx, hooks })),
  } as typeof daemon;
  return { seen, implementation, built };
}

const send = (host: Awaited<ReturnType<typeof testHost>>) =>
  host.request('POST', '/v1/ferrets/f1/send', {
    as: owner(),
    headers: { 'x-fy-request-id': 'req-1' },
    body: { message: 'hello' },
  });

describe('message.before-send', () => {
  test('runs on the text of every send before the terminal is asked to type it', async () => {
    const { seen, implementation } = recording({ rewrite: text => `${text}!` });
    const host = await testHost({
      plugins: [mailboxDaemon, implementation],
      fakes: {
        ferrets: {
          get: async () => summary('idle'),
          list: async () => [],
          resolve: async () => ({ kind: 'unknown' as const }),
        },
        asks: new StubAsksV2(),
      },
      clock: fixedClock('2026-11-06T09:00:00Z'),
    });
    const response = await send(host);
    expect(seen.find(entry => entry.hook === 'message.before-send')?.value).toEqual({ ferret: 'f1', text: 'hello' });
    expect(response.status).toBe(503);
  });

  test('a taker that refuses stops the send with its own sentence', async () => {
    const { implementation } = recording({ refuse: 'too long for the harness' });
    const host = await testHost({
      plugins: [mailboxDaemon, implementation],
      fakes: {
        ferrets: {
          get: async () => summary('idle'),
          list: async () => [],
          resolve: async () => ({ kind: 'unknown' as const }),
        },
        asks: new StubAsksV2(),
      },
      clock: fixedClock('2026-11-06T09:00:00Z'),
    });
    const response = await send(host);
    expect(response.status).toBe(422);
    expect(JSON.stringify(response.json())).toContain('too long for the harness');
  });
});

describe('turn.ended', () => {
  test('is observed once when a working ferret goes idle, named by when its round began', async () => {
    const { seen, implementation, built } = recording();
    const host = await testHost({
      plugins: [mailboxDaemon, implementation],
      fakes: {
        ferrets: {
          get: async () => summary('working'),
          list: async () => [],
          resolve: async () => ({ kind: 'unknown' as const }),
        },
        asks: new StubAsksV2(),
      },
      clock: fixedClock('2026-11-06T09:00:00Z'),
    });
    const changed = built.half?.hooks['ferret.changed'];
    changed?.({ ferret: ferretId('f1'), state: 'working', previous: 'idle', change: 'state' });
    expect(seen.filter(entry => entry.hook === 'turn.ended')).toHaveLength(0);
    changed?.({ ferret: ferretId('f1'), state: 'idle', previous: 'working', change: 'state' });
    const ended = seen.filter(entry => entry.hook === 'turn.ended');
    expect(ended).toHaveLength(1);
    expect(ended[0]?.value).toMatchObject({ ferret: 'f1', outcome: 'completed' });
    changed?.({ ferret: ferretId('f1'), state: 'idle', previous: 'idle', change: 'renamed' });
    expect(seen.filter(entry => entry.hook === 'turn.ended')).toHaveLength(1);
    await host.stop();
  });
});

describe('a ferret that drew in Mermaid in its chat', () => {
  test('is left one line for its next message when the round ends, in the one voice that may leave it', async () => {
    const F = '`'.repeat(3);
    const sent: unknown[] = [];
    const late: ConversationContext['late'] = {
      channelOutbox: { forget: () => undefined } as never,
      reading: {
        api: {
          transcriptEvents: async () => ({
            ok: true,
            value: {
              v: 1,
              ferret: 'f1',
              events: [{ kind: 'message', role: 'assistant', text: `${F}mermaid\nA-->B\n${F}` }],
            },
          }),
        },
      } as never,
    };
    turns.register({
      kernel: {
        clock: { now: () => '2026-11-06T09:00:00.000Z' },
        log: { warn: (line: string) => void sent.push(line) },
      },
      ferrets: {},
      hooks: { observe: () => undefined },
      mailbox: {
        send: async (...asked: readonly unknown[]) => {
          sent.push(asked);
          return { ok: true, value: {} };
        },
      },
      late,
    } as never);
    for (const phase of ['working', 'idle', 'working', 'idle'] as const) {
      late.turns?.look('f1', phase);
      await Bun.sleep(1);
    }
    expect(sent).toEqual([
      [
        'f1',
        { kind: 'agenda', delivery: 'with-next' },
        { message: DRAWING_NOTES.old, sendId: 'with-next-old-drawings-f1' },
      ],
    ]);
  });
});

describe('an answered ask', () => {
  const snapshot = (slot?: string) => ({
    v: 1,
    ferret: 'f1',
    ...(slot === undefined ? {} : { slot }),
    generation: 'g1',
    epoch: 1,
    rev: 3,
    text: 'half a reply',
    items: [],
    updatedAt: '2026-11-06T09:00:00.000Z',
  });

  /** The kernel as far as part a touches it, with a state port that keeps opaque files as the bytes they are. */
  function world() {
    const files = new Map<string, Uint8Array>();
    const key = (file: { path: string }, name?: string) => file.path.replace('*', name ?? '');
    const state = {
      read: async (file: { path: string }, name?: string) => ({ ok: true, value: files.get(key(file, name)) }),
      write: async (file: { path: string }, value: Uint8Array, name?: string) => void files.set(key(file, name), value),
    };
    const clock = {
      now: () => '2026-11-06T09:00:00.000Z',
      nowMs: () => 0,
      every: () => () => undefined,
      after: () => () => undefined,
    };
    const kernel = { state, clock, events: { publish: async () => undefined }, ids: { mint: () => 'id' } } as never;
    return { state: state as never, kernel };
  }
  /** The ask as `show` reads it: only what the draft rules look at. */
  const shown = (id: string, state: 'open' | 'answered' | 'dismissed', from: string | undefined = 'f1') =>
    ({ id, state, ...(from === undefined ? {} : { from }) }) as unknown as AskFull;
  const build = (kernel: never, asks: { show(id: string): Promise<AskFull | undefined> }) =>
    buildConversationA({
      kernel,
      mailbox: new FakeMailbox(),
      ferrets: {
        get: async () => summary('idle'),
        list: async () => [],
        resolve: async () => ({ kind: 'unknown' as const }),
      } as never,
      asks: { ...asks, registerSource: () => undefined } as never,
      hooks: {
        observe: () => undefined,
        transform: async (_hook: unknown, value: unknown) => ({ ok: true, value }),
      } as never,
      gate: CLOSED,
    });

  test('takes the draft of its item with it, and leaves the chat draft and other items alone', async () => {
    const { state, kernel } = world();
    const repository = new StateDraftRepository(state, new KeyedSerialExecutor());
    for (const slot of [undefined, 'A7', 'A8']) await repository.save(snapshot(slot) as never);
    const half = build(kernel, { show: async (id: string) => shown(id, 'answered') });
    await half.onAnswered({ ask: AskIdSchema.parse('A7') });
    expect(await repository.items('f1' as never)).toEqual(['A8']);
    expect(await repository.load('f1')).toBeDefined();
    half.stop();
  });

  test('an answer to another ferret’s ask leaves this ferret’s drafts alone', async () => {
    const { state, kernel } = world();
    const repository = new StateDraftRepository(state, new KeyedSerialExecutor());
    await repository.save(snapshot('A7') as never);
    const half = build(kernel, { show: async (id: string) => shown(id, 'answered', 'f2') });
    await half.onAnswered({ ask: AskIdSchema.parse('A7') });
    expect(await repository.items('f1' as never)).toEqual(['A7']);
    half.stop();
  });

  test('an open item has a reply box and a closed one has none', async () => {
    const { kernel } = world();
    const open = build(kernel, { show: async (id: string) => shown(id, 'open') });
    const closed = build(kernel, { show: async (id: string) => shown(id, 'dismissed') });
    expect((await open.api.draft('f1' as never, 'A7' as never)).rev).toBe(0);
    await closed.api.draft('f1' as never, 'A7' as never).then(
      () => expect.unreachable('a closed item has no draft'),
      error => expect(String(error)).toBeDefined(),
    );
    open.stop();
    closed.stop();
  });
});

describe('TurnBoundaries', () => {
  const run = () => {
    const ended: unknown[] = [];
    return { ended, bounds: new TurnBoundaries(boundary => ended.push(boundary)) };
  };

  test('a working round that settles idle completed; stopped failed; interrupted says so', () => {
    const { ended, bounds } = run();
    bounds.look('a', 'working', 't1');
    bounds.look('a', 'idle', 't2');
    bounds.look('b', 'working', 't1');
    bounds.look('b', 'stopped', 't3');
    bounds.look('c', 'working', 't1');
    bounds.markInterrupted('c');
    bounds.look('c', 'idle', 't4');
    expect(ended).toEqual([
      { ferret: 'a', turn: 't1', outcome: 'completed', endedAt: 't2' },
      { ferret: 'b', turn: 't1', outcome: 'failed', endedAt: 't3' },
      { ferret: 'c', turn: 't1', outcome: 'interrupted', endedAt: 't4' },
    ]);
  });

  test('looking again at the same round says nothing more, and an interrupt of an idle ferret lapses', () => {
    const { ended, bounds } = run();
    bounds.look('a', 'working', 't1');
    bounds.look('a', 'working', 't2');
    expect(bounds.current('a')).toBe('t1');
    bounds.look('a', 'idle', 't3');
    bounds.look('a', 'idle', 't4');
    bounds.markInterrupted('a');
    bounds.look('a', 'idle', 't5');
    bounds.look('a', 'working', 't6');
    bounds.look('a', 'idle', 't7');
    expect(ended).toHaveLength(2);
    expect(ended[1]).toMatchObject({ outcome: 'completed' });
    expect(bounds.current('a')).toBeUndefined();
  });
});

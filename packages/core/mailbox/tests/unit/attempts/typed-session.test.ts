import { expect, test } from 'bun:test';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { ok } from '@ferretry/std';
import { parseSessionId, type LedgerRecord, type SendLedger } from '../../../contract/index.ts';
import { typedSession } from '../../../daemon/lib/attempts/typed-session.ts';
import type { NativeStore } from '../../../daemon/lib/attempts/native-store-view.ts';
import type { SendEntry } from '../../../daemon/lib/attempts/rules.ts';
import { MemoryStore } from './support.ts';

function world() {
  const id = parseSessionId('invented-ferret');
  const clock = fixedClock();
  const store = new MemoryStore();
  const rows: LedgerRecord[] = [];
  const held: string[] = [];
  let family = 'claude-code';
  let identity: string | undefined = 'invented-new-process';
  let bound = true;
  let processRead = async () => identity;
  const pane = {
    processIdentity: async () => await processRead(),
    observe: async () => ok({ alive: true, dead: false, promptReady: true, activeWork: false, queueEmpty: true }),
    heldAt: async (text: string) => {
      held.push(text);
      return ok(undefined);
    },
  };
  const ferrets = {
    get: async () => ({ harness: family }),
    harness: async () => (bound ? pane : undefined),
  } as unknown as Pick<FerretsApi, 'get' | 'harness'>;
  const make = () =>
    typedSession({
      ferret: id,
      ferrets,
      store: store as NativeStore,
      ledger: { list: async () => rows } as unknown as SendLedger,
      clock,
      prepare: async () => ({ text: 'Invented pointer.', matchWords: 'invented-fingerprint' }),
    });
  const entry = (channel: 'typed' | 'app-server' = 'typed'): SendEntry => ({
    sendId: 'invented-send',
    text: 'Invented original prose.',
    order: [channel],
    words: 'invented-fingerprint',
    attempts: [
      {
        n: 1,
        channel,
        phase: 'unconfirmed',
        at: clock.now(),
        typedText: 'Invented pointer.',
        processIdentity: 'invented-old-process',
      },
    ],
  });
  return {
    clock,
    store,
    rows,
    held,
    make,
    entry,
    family: (value: string) => {
      family = value;
    },
    identity: (value: string | undefined) => {
      identity = value;
    },
    noBound: () => {
      bound = false;
    },
    hang: () => {
      processRead = async () => await new Promise<string | undefined>(() => {});
    },
  };
}

test('typed session uses current process identity and enables FIFO only for the actual Claude family', async () => {
  const w = world();
  const s = w.make();
  expect(await s.processIdentity()).toBe('invented-new-process');
  expect(s.typed.orderedTyped()).toBe(true);
  w.family('codex');
  await s.processIdentity();
  expect(s.typed.orderedTyped()).toBe(false);
  w.family('invented-plugin');
  await s.processIdentity();
  expect(s.typed.orderedTyped()).toBe(false);
  w.identity(undefined);
  expect(await s.processIdentity()).toBeUndefined();
  expect(s.typed.orderedTyped()).toBe(false);
  expect(await s.typed.prepare(w.entry())).toEqual({ text: 'Invented pointer.', matchWords: 'invented-fingerprint' });
});

test('the before-hand probe uses actual typed pointer words and never fences a native queue candidate', async () => {
  const w = world();
  const s = w.make();
  expect(await s.typed.idleBeforeHand('invented-new-process', [w.entry(), w.entry('app-server')])).toEqual([
    { sendId: 'invented-send', at: w.clock.now() },
  ]);
  expect(w.held).toEqual(['Invented pointer.']);
  w.noBound();
  expect(await s.typed.idleBeforeHand('invented-new-process', [w.entry()])).toEqual([]);
});

test('whole-empty idle is positive for typed claims only; missing or evicted native claims still block it', async () => {
  const w = world();
  const s = w.make();
  await w.store.put(w.entry());
  w.rows.push({
    sendId: 'invented-send',
    owner: 'tail',
    fate: 'unaccounted',
    acceptedAt: w.clock.now(),
    acceptedTurn: 0,
    senderKind: 'human',
    message: 'Invented original prose.',
    path: 'direct',
  });
  expect(await s.typed.emptyIdle()).toEqual({
    processIdentity: 'invented-new-process',
    at: w.clock.now(),
    queueEmpty: true,
  });
  await w.store.put(w.entry('app-server'));
  expect(await s.typed.emptyIdle()).toBeUndefined();
  w.store.entries.clear();
  expect(await s.typed.emptyIdle()).toBeUndefined();
  w.rows.length = 0;
  w.identity(undefined);
  expect(await s.typed.emptyIdle()).toBeUndefined();
  w.noBound();
  expect(await s.typed.emptyIdle()).toBeUndefined();
});

test('a slow process read cannot hold a send lane or enable stale FIFO after its deadline', async () => {
  const w = world();
  const s = w.make();
  await s.processIdentity();
  expect(s.typed.orderedTyped()).toBe(true);
  w.hang();
  const pending = s.processIdentity();
  await w.clock.advance(1000);
  expect(await pending).toBeUndefined();
  expect(s.typed.orderedTyped()).toBe(false);
});

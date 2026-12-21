import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { RecordTexts } from '../../../daemon/lib/attempts/ledger.ts';
import { flush, MemoryStore, proofOf, rig, send, WINDOW_MS, type Rig } from './support.ts';

const words = 'Invented repeated words.';
type Source = NonNullable<ReturnType<NonNullable<RecordTexts['sourceOf']>>>;

function world() {
  const process = { id: 'invented-old-file', orderedTyped: true };
  const state = { identity: 'invented-old-process', idle: false, failLook: false, looks: 0 };
  const texts = new Map<string, string>();
  const sources = new Map<string, Source>();
  let f: Rig;
  const open = (store = new MemoryStore()) => {
    f = rig(
      {
        process,
        processIdentity: async () => state.identity,
        texts: { textOf: id => texts.get(id), sourceOf: id => sources.get(id) },
        idleBeforeHand: async (_identity, candidates) => {
          state.looks += 1;
          if (state.failLook) throw new Error('invented unreadable pane');
          return state.idle
            ? candidates.map(entry => ({ sendId: entry.sendId, at: instantFromEpochMs(f.clock.nowMs()) }))
            : [];
        },
      },
      store,
    );
    return f;
  };
  open();
  const hand = async (id: string) => {
    await send(f, id, ['typed'], words);
    const request = f.port.requests.at(-1)!;
    f.port.settle(request, { result: 'acked' });
    await flush();
    return request.attempt;
  };
  const record = async (id: string, time?: number, timed = true) => {
    await f.clock.advance(1);
    texts.set(id, words);
    sources.set(id, {
      processId: process.id,
      position: sources.size + 1,
      processIdentity: state.identity,
      ...(timed ? { at: instantFromEpochMs(time ?? f.clock.nowMs()) } : {}),
    });
    f.port.proof(proofOf(`key-${id}`, id));
    await flush();
  };
  return {
    get f() {
      return f;
    },
    process,
    state,
    open,
    hand,
    record,
  };
}

test('one process writing a replacement file still needs a distinct record for every equal-word hand', async () => {
  const w = world();
  await w.hand('a');
  await w.f.clock.advance(WINDOW_MS);
  w.process.id = 'invented-replacement-file';
  await w.hand('b');
  await w.record('r1');
  expect((await w.f.ledger.status('a'))?.state).toBe('unconfirmed');
  expect((await w.f.ledger.status('b'))?.state).toBe('awaiting-proof');
  expect(w.state.looks).toBe(0);
  await w.record('r2');
  expect((await w.f.ledger.status('a'))?.state).toBe('proven');
  expect((await w.f.ledger.status('b'))?.state).toBe('proven');
  w.f.ledger.dispose();
});

test('an idle look before handing to a new process is durable before bytes and separates its later record', async () => {
  const w = world();
  await w.hand('a');
  await w.f.clock.advance(WINDOW_MS);
  w.state.identity = 'invented-new-process';
  w.process.id = 'invented-new-file';
  w.state.idle = true;
  w.f.port.onRequest = async () => {
    expect((await w.f.store.get('a'))!.attempts[0]!.idleFences).toEqual([
      { processIdentity: w.state.identity, at: instantFromEpochMs(w.f.clock.nowMs()) },
    ]);
  };
  await w.hand('b');
  await w.record('r1');
  expect((await w.f.ledger.status('a'))?.state).toBe('unconfirmed');
  expect((await w.f.ledger.status('b'))?.state).toBe('proven');
  w.f.ledger.dispose();
});

test('an inherited queued record before B hand proves A first, and B needs its own record', async () => {
  const w = world();
  await w.hand('a');
  await w.f.clock.advance(WINDOW_MS);
  w.state.identity = 'invented-new-process';
  w.process.id = 'invented-new-file';
  await w.record('inherited-a');
  expect((await w.f.ledger.status('a'))?.state).toBe('proven');
  await w.hand('b');
  expect((await w.f.ledger.status('b'))?.state).toBe('awaiting-proof');
  await w.record('own-b');
  expect((await w.f.ledger.status('b'))?.state).toBe('proven');
  w.f.ledger.dispose();
});

test('an old source drain keeps a queued claim that the next process may still inherit', async () => {
  const w = world();
  await w.hand('a');
  await w.f.ledger.drained(w.process.id);
  expect((await w.f.ledger.status('a'))?.state).toBe('unconfirmed');
  expect((await w.f.store.get('a'))?.words).toBeDefined();
  w.state.identity = 'invented-new-process';
  w.process.id = 'invented-new-file';
  await w.hand('b');
  await w.record('inherited-or-b');
  expect((await w.f.ledger.status('a'))?.state).toBe('unconfirmed');
  expect((await w.f.ledger.status('b'))?.state).toBe('awaiting-proof');
  await w.record('other-own-record');
  expect((await w.f.ledger.status('a'))?.state).toBe('proven');
  expect((await w.f.ledger.status('b'))?.state).toBe('proven');
  w.f.ledger.dispose();
});

test('an idle look after an ambiguous record never gives that record backwards to B', async () => {
  const w = world();
  await w.hand('a');
  await w.f.clock.advance(WINDOW_MS);
  w.state.identity = 'invented-new-process';
  w.process.id = 'invented-new-file';
  await w.hand('b');
  await w.record('before-idle');
  await w.f.clock.advance(10);
  await w.f.ledger.idle(w.state.identity, [{ sendId: 'a', at: instantFromEpochMs(w.f.clock.nowMs()) }]);
  expect((await w.f.ledger.status('a'))?.state).toBe('unconfirmed');
  expect((await w.f.ledger.status('b'))?.state).toBe('awaiting-proof');
  await w.record('after-idle');
  expect((await w.f.ledger.status('a'))?.state).toBe('proven');
  expect((await w.f.ledger.status('b'))?.state).toBe('proven');
  w.f.ledger.dispose();
});

test('a copied record may prove A but never a later B; a timeless copy proves neither by words', async () => {
  const w = world();
  const old = await w.hand('a');
  await w.f.clock.advance(WINDOW_MS);
  w.state.identity = 'invented-new-process';
  w.process.id = 'invented-new-file';
  await w.hand('b');
  await w.record('timeless', undefined, false);
  expect((await w.f.ledger.status('b'))?.state).toBe('awaiting-proof');
  await w.record('copied', Date.parse(old.at));
  expect((await w.f.ledger.status('a'))?.state).toBe('proven');
  expect((await w.f.ledger.status('b'))?.state).toBe('awaiting-proof');
  w.f.ledger.dispose();
});

test('a failed idle read never withholds B and never invents a process border', async () => {
  const w = world();
  await w.hand('a');
  await w.f.clock.advance(WINDOW_MS);
  w.state.identity = 'invented-new-process';
  w.state.failLook = true;
  await w.hand('b');
  expect(w.f.port.requests).toHaveLength(2);
  await w.record('r1');
  expect((await w.f.ledger.status('b'))?.state).toBe('awaiting-proof');
  expect((await w.f.store.get('a'))!.attempts[0]!.idleFences).toBeUndefined();
  w.f.ledger.dispose();
});

test('a saved positive border survives daemon recovery without manufacturing a new process', async () => {
  const w = world();
  await w.hand('a');
  await w.f.clock.advance(WINDOW_MS);
  w.state.identity = 'invented-new-process';
  w.process.id = 'invented-new-file';
  w.state.idle = true;
  await w.hand('b');
  const before = w.f;
  before.ledger.dispose();
  w.open(before.store);
  await w.f.clock.advance(before.clock.nowMs() - w.f.clock.nowMs());
  await w.f.ledger.recover();
  await w.record('after-restart');
  expect((await w.f.ledger.status('b'))?.state).toBe('proven');
  expect((await w.f.ledger.status('a'))?.state).toBe('unconfirmed');
  w.f.ledger.dispose();
});

test('three old lost equal texts do not poison the fourth in a ready new process', async () => {
  const w = world();
  for (const id of ['a', 'b', 'c']) await w.hand(id);
  await w.f.clock.advance(WINDOW_MS);
  w.state.identity = 'invented-new-process';
  w.state.idle = true;
  await w.hand('d');
  await w.record('own-d');
  expect((await w.f.ledger.status('d'))?.state).toBe('proven');
  for (const id of ['a', 'b', 'c']) expect((await w.f.ledger.status(id))?.state).toBe('unconfirmed');
  const looks = w.state.looks;
  await w.hand('e');
  expect(w.state.looks).toBe(looks);
  await w.record('own-e');
  expect((await w.f.ledger.status('e'))?.state).toBe('proven');
  const writes = w.f.store.writes.length;
  await w.f.ledger.idle(w.state.identity, [{ sendId: 'missing', at: instantFromEpochMs(w.f.clock.nowMs()) }]);
  expect(w.f.store.writes).toHaveLength(writes);
  w.f.ledger.dispose();
});

test('33 connected sends still leave the machine, but no attribution search calls them proven', async () => {
  const w = world();
  for (let index = 0; index < 33; index += 1) await w.hand(`s${index}`);
  for (let index = 0; index < 33; index += 1) await w.record(`r${index}`);
  expect(w.f.port.requests).toHaveLength(33);
  expect((await w.f.ledger.status('s0'))?.state).toBe('awaiting-proof');
  expect((await w.f.ledger.status('s32'))?.state).toBe('awaiting-proof');
  w.f.ledger.dispose();
});

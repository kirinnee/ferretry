import { expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { StatePort } from '@ferretry/kernel/contract';
import { instantFromEpochMs, ok } from '@ferretry/std';
import { AttemptsFile } from '../../../contract/attempts.state.ts';
import { AttemptStores } from '../../../daemon/adapters/attempt-stores.ts';
import type { SendEntry, StoredAttempt } from '../../../daemon/lib/attempts/rules.ts';

const at = instantFromEpochMs(1_000);
const entry = (phase: StoredAttempt['phase']): SendEntry => ({
  sendId: `invented-${phase}`,
  text: 'Invented words.',
  order: ['typed'],
  attempts: [{ n: 1, channel: 'typed', phase, at }],
});
const flush = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};
const world = (change: (state: StatePort) => StatePort = state => state) => {
  const folder = new MemoryStateFolder();
  const state = change(folder.port([AttemptsFile]));
  const done = new Set<string>();
  const closed: string[] = [];
  const warned: string[] = [];
  let yields = 0;
  const stores = new AttemptStores({
    state,
    purgeDone: async id => done.has(id),
    yieldToLoop: async () => {
      yields += 1;
    },
    closed: id => closed.push(id),
    warn: message => warned.push(message),
  });
  return { folder, state, stores, done, closed, warned, yields: () => yields };
};

test('concurrent opens share one live store and compaction cannot overwrite another writer', async () => {
  const { stores } = world();
  const [a, b, other] = await Promise.all([stores.open('a'), stores.open('a'), stores.open('b')]);
  expect(a).toBe(b);
  expect(other).not.toBe(a);
  await a.put(entry('prepared'));
  await b.put(entry('handed'));
  expect((await a.snapshot()).entries).toHaveLength(2);
});

test('cached stores compact through their guarded writer and reopen the same durable entry', async () => {
  let writes = 0;
  const w = world(state => ({
    ...state,
    write: async (...args) => {
      writes += 1;
      return await state.write(...args);
    },
  }));
  const store = await w.stores.open('a');
  for (let i = 0; i < 202; i += 1) await store.put(entry('unknown'));
  expect(writes).toBe(1);
  const reopened = new AttemptStores({
    state: w.state,
    purgeDone: async () => false,
    yieldToLoop: async () => undefined,
    warn: () => undefined,
  });
  expect(await (await reopened.open('a')).get('invented-unknown')).toEqual(entry('unknown'));
});

for (const phase of ['prepared', 'handed', 'acked', 'unknown', 'unconfirmed', 'refused', 'proven'] as const)
  test(`only work that can still move blocks purge: ${phase}`, async () => {
    const { stores } = world();
    await (await stores.open('a')).put(entry(phase));
    const reason = await stores.inUse('a');
    if (phase === 'prepared' || phase === 'handed') expect(reason).toBeDefined();
    else expect(reason).toBeUndefined();
  });

test('no entries is no unfinished send, and a failed load is retried instead of cached as empty', async () => {
  let broken = true;
  const w = world(state => ({
    ...state,
    checkedRecords: async (...args) => {
      if (broken) throw new Error('invented read failure');
      return await state.checkedRecords(...args);
    },
  }));
  expect(await w.stores.inUse('a')).toBe('its attempt ledger could not be read');
  broken = false;
  expect(await w.stores.inUse('a')).toBeUndefined();
});

test('unreadable records and an unknown purge status are never treated as an empty store', async () => {
  const w = world(state => ({ ...state, checkedRecords: async () => ok({ records: [], unreadable: 1 }) }));
  expect(await w.stores.inUse('a')).toBe('its attempt ledger could not be read');
  const unknown = new AttemptStores({
    state: w.state,
    purgeDone: async () => undefined,
    yieldToLoop: async () => undefined,
    warn: () => undefined,
  });
  expect(await unknown.inUse('a')).toBe('its attempt ledger could not be read');
});

test('a failed warning remains owned and a failed load stays unreadable without repeated warnings', async () => {
  const state = new MemoryStateFolder().port([AttemptsFile]);
  let warnings = 0;
  const stores = new AttemptStores({
    state,
    purgeDone: async () => {
      throw new Error('invented index failure');
    },
    yieldToLoop: async () => undefined,
    warn: () => {
      warnings += 1;
      throw new Error('invented logger failure');
    },
  });
  for (let attempt = 0; attempt < 2; attempt += 1)
    expect(await stores.inUse('broken')).toBe('its attempt ledger could not be read');
  await flush();
  expect(warnings).toBe(1);
});

test('purging retires the writer before deleting it, and a late append cannot recreate the file', async () => {
  const { stores, folder, done, closed } = world();
  const store = await stores.open('a');
  await store.put(entry('unknown'));
  done.add('a');
  await stores.removePurged('a');
  expect(closed).toEqual(['a']);
  expect(folder.raw(AttemptsFile, 'a')).toBeUndefined();
  await expect(store.put(entry('prepared'))).rejects.toThrow('purged');
  await expect(stores.open('a')).rejects.toThrow('purged');
  expect(folder.raw(AttemptsFile, 'a')).toBeUndefined();
});

test('a purge waits for a write already in flight, then removes its bytes last', async () => {
  let release!: () => void;
  let entered!: () => void;
  const writing = new Promise<void>(resolve => {
    entered = resolve;
  });
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const w = world(state => ({
    ...state,
    append: async (...args) => {
      entered();
      await gate;
      return await state.append(...args);
    },
  }));
  const store = await w.stores.open('a');
  const put = store.put(entry('prepared'));
  await writing;
  w.done.add('a');
  const removed = w.stores.removePurged('a');
  release();
  await put;
  await removed;
  expect(w.folder.raw(AttemptsFile, 'a')).toBeUndefined();
});

test('a purge during a slow open never lets a live store escape afterward', async () => {
  const w = world();
  let resolve!: (done: boolean) => void;
  const stores = new AttemptStores({
    state: w.state,
    purgeDone: () =>
      new Promise(yes => {
        resolve = yes;
      }),
    yieldToLoop: async () => undefined,
    warn: () => undefined,
  });
  const opening = stores.open('a');
  await flush();
  await stores.removePurged('a');
  resolve(false);
  await expect(opening).rejects.toThrow('purged');
});

test('a one-shot boot pass deletes only positive purges, yields every eight files, and keeps unknowns', async () => {
  const w = world();
  for (let i = 0; i < 10; i += 1) await (await w.stores.open(`a${i}`)).put(entry('unconfirmed'));
  w.done.add('a0');
  await w.stores.reconcile(new AbortController().signal);
  expect(w.folder.raw(AttemptsFile, 'a0')).toBeUndefined();
  expect(w.folder.raw(AttemptsFile, 'a1')).toBeDefined();
  expect(w.yields()).toBe(1);
  let asked = 0;
  const unknown = new AttemptStores({
    state: w.state,
    purgeDone: async () => {
      asked += 1;
      return undefined;
    },
    yieldToLoop: async () => undefined,
    warn: () => undefined,
  });
  await unknown.reconcile(new AbortController().signal);
  expect(asked).toBe(9);
  expect(w.folder.raw(AttemptsFile, 'a1')).toBeDefined();
});

test('stopping interrupts boot cleanup, and failed reads/deletes warn without retry loops', async () => {
  const w = world();
  await (await w.stores.open('a')).put(entry('unconfirmed'));
  w.done.add('a');
  const stopped = new AbortController();
  stopped.abort();
  await w.stores.reconcile(stopped.signal);
  expect(w.folder.raw(AttemptsFile, 'a')).toBeDefined();
  const badList = world(state => ({
    ...state,
    list: async () => {
      throw new Error('invented list failure');
    },
  }));
  await badList.stores.reconcile(new AbortController().signal);
  expect(badList.warned).toHaveLength(1);
  const failed = new AttemptStores({
    state: w.state,
    purgeDone: async () => {
      throw new Error('invented index failure');
    },
    yieldToLoop: async () => undefined,
    warn: message => w.warned.push(message),
  });
  await failed.reconcile(new AbortController().signal);
  expect(w.warned).toHaveLength(1);
});

// W2: the owner enables projection debt only for the live path and resolves unfinished work against the public owner.
test('the live owner retains terminal projection debt and wakes only the matching ferret after a committed fate', async () => {
  const state = new MemoryStateFolder().port([AttemptsFile]);
  const changed: string[] = [];
  const stores = new AttemptStores({
    state,
    purgeDone: async () => false,
    yieldToLoop: async () => {},
    warn: () => {},
    projectionChanged: ferret => {
      changed.push(ferret);
    },
  });
  const a = await stores.open('a');
  const b = await stores.open('b');
  await a.put(entry('prepared'));
  expect(changed).toEqual([]);
  await b.put(entry('unconfirmed'));
  expect(changed).toEqual(['b']);
  expect(await a.pendingProjections()).toEqual([]);
  expect((await b.pendingProjections())[0]?.projectionPending).toBe(true);
});

test('only the public Tail owner can keep a prepared or unanswered attempt in use after transfer or take-back', async () => {
  const state = new MemoryStateFolder().port([AttemptsFile]);
  let owns = true;
  let fail = false;
  const stores = new AttemptStores({
    state,
    purgeDone: async () => false,
    yieldToLoop: async () => {},
    warn: () => {},
    owns: async () => {
      if (fail) throw new Error('invented public ledger failure');
      return owns;
    },
  });
  await (await stores.open('a')).put(entry('prepared'));
  expect(await stores.inUse('a')).toBeDefined();
  owns = false;
  expect(await stores.inUse('a')).toBeUndefined();
  await (await stores.open('a')).put(entry('handed'));
  expect(await stores.inUse('a')).toBeUndefined();
  owns = true;
  expect(await stores.inUse('a')).toBeDefined();
  fail = true;
  expect(await stores.inUse('a')).toBeDefined();
});

test('a boot and periodic purge pass join one run, and a later pass can remove a newly completed purge', async () => {
  const w = world();
  await (await w.stores.open('a')).put(entry('unconfirmed'));
  let release!: () => void;
  const blocked = new Promise<void>(resolve => {
    release = resolve;
  });
  let lists = 0;
  const stores = new AttemptStores({
    state: {
      ...w.state,
      list: async (...args) => {
        lists += 1;
        await blocked;
        return await w.state.list(...args);
      },
    },
    purgeDone: async ferret => w.done.has(ferret),
    yieldToLoop: async () => {},
    warn: () => {},
  });
  const boot = stores.reconcile(new AbortController().signal);
  const timer = stores.reconcile(new AbortController().signal);
  expect(lists).toBe(1);
  release();
  await Promise.all([boot, timer]);
  expect(w.folder.raw(AttemptsFile, 'a')).toBeDefined();
  w.done.add('a');
  await stores.reconcile(new AbortController().signal);
  expect(lists).toBe(2);
  expect(w.folder.raw(AttemptsFile, 'a')).toBeUndefined();
});

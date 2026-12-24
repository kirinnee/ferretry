import { expect, test } from 'bun:test';
import { moneyContinuation } from '../../daemon/lib/items/money-continuation.ts';
import { moneyItems } from '../../daemon/lib/items/money-items.ts';
import type { MoneyStop } from '../../daemon/lib/rounds/money-store.ts';

type Board = {
  stage: string;
  hold?: { ask: string; words: string };
  lastReason?: string;
  lastBy?: { kind: 'owner' } | { kind: 'ferret'; name: string };
  owner?: string;
  title?: string;
  spec?: { version: number; approved: boolean; ownerSupersede: boolean };
};

const KEY = 'stop-1';
const stopOf = (...tasks: string[]) =>
  ({
    key: KEY,
    scope: 'run',
    sentence: 'It reached its money limit.',
    runs: tasks.map(task => ({ task, generation: 1, folder: '/work/example', title: `Task ${task}` })),
  }) as unknown as MoneyStop;

/** The pieces the continuation reads, each one a plain value a row changes: the Board, the run, the money of each run. */
function world(tasks: readonly string[] = ['F12']) {
  const boards = new Map<string, Board>(
    tasks.map(task => [task, { stage: 'stalled', hold: { ask: `loops.trip:${task}:g1:1`, words: 'Stopped.' } }]),
  );
  const generation = new Map(tasks.map(task => [task, 1]));
  const state = new Map(tasks.map(task => [task, 'stopped']));
  const held = new Set<string>(tasks);
  const standing = new Map<string, 'live' | 'gone' | 'unknown'>();
  const sent: { ferret: string; sendId: string; message: string }[] = [];
  const stored = new Set<string>();
  let delivers = true;
  let now = 1_000_000;
  const make = () =>
    moneyContinuation({
      store: {
        stopSnapshot: async key => (key === KEY ? stopOf(...tasks) : undefined),
        run: async task => ({ stopKey: held.has(task) ? KEY : null }) as never,
      },
      runs: {
        get: async task =>
          ({ task, generation: generation.get(task), lead: `lead-${task}`, state: state.get(task) }) as never,
      },
      board: { hold: async task => boards.get(task) as never },
      leadStanding: async ferret => standing.get(ferret) ?? 'live',
      nowMs: () => now,
      tell: async (ferret, sendId, message) => {
        if (!delivers) return false;
        // As Mailbox keeps it: one send id is delivered once.
        if (!stored.has(sendId)) {
          stored.add(sendId);
          sent.push({ ferret, sendId, message });
        }
        return true;
      },
    });
  return {
    sent,
    boards,
    generation,
    state,
    held,
    standing,
    make,
    advance: (ms: number) => {
      now += ms;
    },
    delivers: (on: boolean) => {
      delivers = on;
    },
    /** The owner's yes, as the Board and the money store hold it: the task works again and the money is released. */
    goOn: (task: string) => {
      boards.set(task, { stage: 'work', lastReason: 'more rounds: go on', lastBy: { kind: 'owner' } });
      held.delete(task);
    },
  };
}

test('T1: after Go on, the holder is told to start the rounds again, once, from the second look at the same state', async () => {
  const w = world();
  const settle = w.make();
  expect(await settle(KEY)).toBe(true); // still stalled: nothing to say
  w.goOn('F12');
  expect(await settle(KEY)).toBe(false); // first look: the app's own start may follow within moments
  expect(w.sent).toEqual([]);
  w.advance(9_999);
  expect(await settle(KEY)).toBe(false); // not yet ten seconds
  expect(w.sent).toEqual([]);
  w.advance(1);
  expect(await settle(KEY)).toBe(true);
  expect(w.sent).toHaveLength(1);
  expect(w.sent[0]).toMatchObject({ ferret: 'lead-F12', sendId: 'loops.money-ended:F12:g1:work:lead-F12' });
  expect(w.sent[0]?.message).toContain('the money is allowed; the task is at work');
  expect(w.sent[0]?.message).not.toContain('the owner chose More rounds');
  expect(w.sent[0]?.message).toContain('fy round start F12');
  for (let pass = 0; pass < 5; pass += 1) expect(await settle(KEY)).toBe(true);
  expect(w.sent).toHaveLength(1);
});

test('T1: New spec asks the one who writes it at once; the item is not finished by it', async () => {
  const w = world();
  w.boards.set('F12', { stage: 'parked', lastReason: 'new spec: smaller', lastBy: { kind: 'owner' } });
  const settle = w.make();
  expect(await settle(KEY)).toBe(true);
  expect(w.sent).toHaveLength(1);
  expect(w.sent[0]).toMatchObject({ ferret: 'lead-F12' });
  expect(w.sent[0]?.message).toContain('Ask the owner for the new spec');
  w.boards.set('F12', { stage: 'parked', lastBy: { kind: 'owner' }, owner: 'owner-ferret' });
  const other = world();
  other.boards.set('F12', { stage: 'parked', lastBy: { kind: 'owner' }, owner: 'owner-ferret' });
  await other.make()(KEY);
  expect(other.sent.map(each => each.ferret).sort()).toEqual(['lead-F12', 'owner-ferret']);
});

test('T1: Drop it tells the holder', async () => {
  const w = world();
  w.boards.set('F12', { stage: 'dropped', lastReason: 'drop', lastBy: { kind: 'owner' } });
  expect(await w.make()(KEY)).toBe(true);
  expect(w.sent).toHaveLength(1);
  expect(w.sent[0]?.message).toContain('the owner dropped the task');
});

test('T1: More rounds first and the money after: nothing is said while the money is still held', async () => {
  const w = world();
  w.boards.set('F12', { stage: 'work', lastReason: 'more rounds: go', lastBy: { kind: 'owner' } });
  const settle = w.make();
  for (let pass = 0; pass < 4; pass += 1) expect(await settle(KEY)).toBe(true);
  expect(w.sent).toEqual([]);
  w.held.delete('F12');
  expect(await settle(KEY)).toBe(false);
  w.advance(10_000);
  expect(await settle(KEY)).toBe(true);
  expect(w.sent).toHaveLength(1);
});

test('T1: an app start (a newer or an active run) tells nobody, and a task the board holds back stays quiet', async () => {
  const started = world();
  started.goOn('F12');
  const settle = started.make();
  await settle(KEY);
  started.generation.set('F12', 2);
  expect(await settle(KEY)).toBe(true);
  const active = world();
  active.goOn('F12');
  active.state.set('F12', 'active');
  expect(await active.make()(KEY)).toBe(true);
  expect(await active.make()(KEY)).toBe(true);
  const still = world();
  still.boards.set('F12', { stage: 'work', hold: { ask: 'loops.trip:F12:g1:1', words: 'Stopped.' } });
  still.held.delete('F12');
  const quiet = still.make();
  await quiet(KEY);
  await quiet(KEY);
  const gone = world();
  gone.boards.delete('F12');
  expect(await gone.make()(KEY)).toBe(true);
  expect([...started.sent, ...active.sent, ...still.sent, ...gone.sent]).toEqual([]);
  const missing = world();
  expect(await missing.make()('another-stop')).toBe(true);
});

test('T1: Conversation off and back: the item stays open, then the same send id is delivered once', async () => {
  const w = world();
  w.goOn('F12');
  const settle = w.make();
  await settle(KEY);
  w.delivers(false);
  w.advance(10_000);
  expect(await settle(KEY)).toBe(false);
  expect(await settle(KEY)).toBe(false);
  w.delivers(true);
  expect(await settle(KEY)).toBe(true);
  expect(await settle(KEY)).toBe(true);
  expect(w.sent).toHaveLength(1);
});

test('T1: a lead that is gone is skipped, one not known yet holds the item open', async () => {
  const w = world();
  w.goOn('F12');
  w.standing.set('lead-F12', 'unknown');
  const settle = w.make();
  await settle(KEY);
  w.advance(10_000);
  expect(await settle(KEY)).toBe(false);
  w.standing.set('lead-F12', 'gone');
  expect(await settle(KEY)).toBe(true);
  expect(w.sent).toEqual([]);
});

test('T1: a daemon restart between the yes and the tell tells once (the new process looks twice, the send id is the same)', async () => {
  const w = world();
  w.goOn('F12');
  const first = w.make();
  await first(KEY);
  const second = w.make();
  expect(await second(KEY)).toBe(false);
  w.advance(10_000);
  expect(await second(KEY)).toBe(true);
  expect(w.sent).toHaveLength(1);
  const again = w.make();
  await again(KEY);
  w.advance(10_000);
  await again(KEY);
  expect(w.sent).toHaveLength(1);
});

test('T1: two tasks in one item are each told under their own send id, and one that cannot be told keeps the item open', async () => {
  const w = world(['F12', 'F13']);
  w.goOn('F12');
  w.boards.set('F13', { stage: 'dropped', lastBy: { kind: 'owner' } });
  const settle = w.make();
  await settle(KEY);
  w.advance(10_000);
  expect(await settle(KEY)).toBe(true);
  expect(w.sent.map(each => each.sendId).sort()).toEqual([
    'loops.money-ended:F12:g1:work:lead-F12',
    'loops.money-ended:F13:g1:dropped:lead-F13',
  ]);
  const one = world(['F12', 'F13']);
  one.goOn('F12');
  one.goOn('F13');
  one.standing.set('lead-F13', 'unknown');
  const partial = one.make();
  await partial(KEY);
  one.advance(10_000);
  expect(await partial(KEY)).toBe(false);
  expect(one.sent.map(each => each.ferret)).toEqual(['lead-F12']);
});

/** Asks as moneyItems reads and writes it: rows by key, open or closed. */
function asksOf() {
  const rows = new Map<string, { id: string; raiseKey: string; state: 'open' | 'closed' }>();
  const asks = {
    find: async (query: { key?: string; keyPrefix?: string; state: readonly string[] }) => ({
      rows: [...rows.values()].filter(
        row =>
          query.state.includes(row.state) &&
          (query.key === undefined || row.raiseKey === query.key) &&
          (query.keyPrefix === undefined || row.raiseKey.startsWith(query.keyPrefix)),
      ),
      next: null,
    }),
    raise: async (_input: unknown, options: { raiseKey: string }) => {
      rows.set(options.raiseKey, { id: `A${String(rows.size + 1)}`, raiseKey: options.raiseKey, state: 'open' });
      return {};
    },
    show: async (id: string) => [...rows.values()].find(row => row.id === id),
    close: async (id: string) => {
      for (const row of rows.values()) if (row.id === id) row.state = 'closed';
      return {};
    },
  };
  return { rows, asks: asks as never };
}

test('T1: the money item never closes before the continuation has told everybody (and closes when it did)', async () => {
  const { rows, asks } = asksOf();
  let told = false;
  const items = moneyItems({
    asks: () => asks,
    displayZone: () => undefined,
    recoveryPending: async () => false,
    continuation: async () => told,
  });
  await items.reconcile([stopOf('F12')]);
  const row = rows.get(`loops.money:${KEY}`);
  expect(row?.state).toBe('open');
  await items.reconcile([]);
  expect(row?.state).toBe('open');
  told = true;
  await items.reconcile([]);
  expect(row?.state).toBe('closed');
});

test('F2: New spec pressed while the task is at work (stage spec, the owner’s own change of mind, no yes yet) tells the one who writes it; each version is its own message', async () => {
  const w = world();
  w.boards.set('F12', { stage: 'spec', spec: { version: 2, approved: false, ownerSupersede: true } });
  const settle = w.make();
  expect(await settle(KEY)).toBe(true);
  expect(w.sent).toHaveLength(1);
  expect(w.sent[0]).toMatchObject({ ferret: 'lead-F12', sendId: 'loops.money-ended:F12:g1:parked:v2:lead-F12' });
  expect(w.sent[0]?.message).toContain('the owner chose New spec');
  expect(w.sent[0]?.message).toContain('waiting for its new spec');
  await settle(KEY);
  expect(w.sent).toHaveLength(1);
  // A second New spec in the same generation is the next version: a second message.
  w.boards.set('F12', { stage: 'spec', spec: { version: 3, approved: false, ownerSupersede: true } });
  await settle(KEY);
  expect(w.sent.map(each => each.sendId)).toEqual([
    'loops.money-ended:F12:g1:parked:v2:lead-F12',
    'loops.money-ended:F12:g1:parked:v3:lead-F12',
  ]);
});

test('F2: a spec version a ferret wrote, or one that already has its yes, tells nobody', async () => {
  const written = world();
  written.boards.set('F12', { stage: 'spec', spec: { version: 2, approved: false, ownerSupersede: false } });
  const yes = world();
  yes.boards.set('F12', { stage: 'spec', spec: { version: 2, approved: true, ownerSupersede: true } });
  const none = world();
  none.boards.set('F12', { stage: 'spec' });
  for (const each of [written, yes, none]) expect(await each.make()(KEY)).toBe(true);
  expect([...written.sent, ...yes.sent, ...none.sent]).toEqual([]);
});

test('S2: one item whose continuation throws is said and the later items still go on (raise loop and settle loop)', async () => {
  const { rows, asks } = asksOf();
  const warned: string[] = [];
  const second = { ...stopOf('F13'), key: 'stop-2' } as unknown as MoneyStop;
  const told: string[] = [];
  const items = moneyItems({
    asks: () => asks,
    displayZone: () => undefined,
    recoveryPending: async () => false,
    continuation: async key => {
      if (key === KEY) throw new Error('the Board could not be read');
      told.push(key);
      return true;
    },
    warn: what => {
      warned.push(what);
    },
  });
  await items.reconcile([stopOf('F12'), second]);
  expect([...rows.keys()].sort()).toEqual([`loops.money:${KEY}`, 'loops.money:stop-2']);
  // The first item throws on every pass; the second was still told and closed in the same pass.
  expect(told).toEqual(['stop-2']);
  expect(warned).toEqual(['a money item could not be settled']);
  expect(rows.get('loops.money:stop-2')?.state).toBe('closed');
  expect(rows.get(`loops.money:${KEY}`)?.state).toBe('open');
  await items.reconcile([]);
  expect(warned).toHaveLength(2);
});

test('S2: an item that cannot be raised is said and the next one is raised', async () => {
  const { rows, asks } = asksOf();
  const warned: string[] = [];
  const second = { ...stopOf('F13'), key: 'stop-2' } as unknown as MoneyStop;
  const failing = asks as unknown as { raise: (input: unknown, options: { raiseKey: string }) => Promise<unknown> };
  const raise = failing.raise;
  failing.raise = async (input, options) => {
    if (options.raiseKey === `loops.money:${KEY}`) throw new Error('damaged');
    return await raise(input, options);
  };
  const items = moneyItems({
    asks: () => asks,
    displayZone: () => undefined,
    recoveryPending: async () => false,
    warn: what => {
      warned.push(what);
    },
  });
  await items.reconcile([stopOf('F12'), second]);
  expect([...rows.keys()]).toEqual(['loops.money:stop-2']);
  expect(warned).toEqual(['a money item could not be raised']);
});

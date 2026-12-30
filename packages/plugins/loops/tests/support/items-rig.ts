import { checkItemWords } from '@ferretry/core-asks/contract/v2/testing';
import type { ItemsAsks, ItemsDeps, WatchFacts } from '../../daemon/lib/items/owner-items.ts';
import { OwnerItems } from '../../daemon/lib/items/owner-items.ts';

interface FakeItem {
  id: string;
  key: string;
  state: 'open' | 'answered' | 'dismissed' | 'archived';
  input: Record<string, unknown>;
  closed?: { reason: string; note?: string };
}

type Source = { apply?: (answer: never) => Promise<'applied' | { refused: string }> };

/** The Asks port as far as the owner items use it: raise once per key for life, find by key or prefix and state, show, close. */
const fakeAsks = () => {
  const items: FakeItem[] = [];
  const raised: { key: string; input: Record<string, unknown> }[] = [];
  const state = { source: undefined as Source | undefined, closeFails: 0, raiseFails: 0 };
  const port = {
    raise: async (input: Record<string, unknown>, meta: { raiseKey?: string }) => {
      if (state.raiseFails > 0) {
        state.raiseFails -= 1;
        throw new Error('the store was down');
      }
      const key = meta.raiseKey ?? '';
      const found = items.find(item => item.key === key);
      if (found !== undefined) return found.id;
      // Whatever Loops raises about a task is in the owner's words: no id, no command, no path.
      checkItemWords({ title: String(input.title), why: String(input.why), context: String(input.context ?? '') });
      const id = `A${String(items.length + 1)}`;
      items.push({ id, key, state: 'open', input });
      raised.push({ key, input });
      return id;
    },
    find: async (query: { key?: string; keyPrefix?: string; state?: string[]; limit?: number }) => {
      const states = query.state ?? ['open'];
      const rows = items
        .filter(
          item =>
            (query.key === undefined || item.key === query.key) &&
            (query.keyPrefix === undefined || item.key.startsWith(query.keyPrefix)) &&
            states.includes(item.state),
        )
        .map(item => ({ id: item.id, ref: `^${item.id}`, state: item.state }));
      return { v: 1, entity: 'ask', rows, next: null, version: 1, indexedAt: '' };
    },
    show: async (id: string) => {
      const item = items.find(each => each.id === id);
      return item === undefined
        ? undefined
        : {
            id: item.id,
            raiseKey: item.key,
            ...(item.closed === undefined ? {} : { closeReason: item.closed.reason }),
          };
    },
    close: async (id: string, input: { reason: string; note?: string }) => {
      if (state.closeFails > 0) {
        state.closeFails -= 1;
        throw new Error('the store was down');
      }
      const item = items.find(each => each.id === id);
      if (item !== undefined && item.state === 'open') {
        item.state = input.reason === 'dismissed' ? 'dismissed' : 'answered';
        item.closed = { reason: input.reason, ...(input.note === undefined ? {} : { note: input.note }) };
      }
    },
    registerSource: (source: Source) => {
      state.source = source;
    },
  };
  return { port: port as unknown as ItemsAsks, items, raised, state };
};

export const itemsRig = () => {
  const asks = fakeAsks();
  const world = {
    watches: new Map<string, WatchFacts>(),
    /** What the Board says of a task. */
    tasks: new Map<string, Awaited<ReturnType<ItemsDeps['board']['about']>>>(),
    alive: new Set<string>(['fy-lead', 'fy-maker']),
    /** The Ferrets records are not all loaded: a lead not found then is NOT known to be gone. */
    rosterComplete: true,
    tellOk: true,
    /** What the session of every lead is, when a test says so. */
    leadState: undefined as 'alive' | 'ended' | 'waiting' | 'unknown' | undefined,
    asksOff: false,
    /** A waiting watch that starts by itself: the test sets what happens to the row. */
    startAlone: undefined as ((task: string) => Promise<boolean>) | undefined,
  };
  const told: { ferret: string; sendId: string; message: string }[] = [];
  const warnings: string[] = [];
  const items = new OwnerItems({
    asks: () => (world.asksOff ? undefined : asks.port),
    watches: {
      waiting: async () =>
        [...world.watches.values()].filter(
          w => w.state === 'active' && w.approval === 'pending' && w.folder !== undefined,
        ),
      read: async task => world.watches.get(task),
      startedAlone: async () =>
        [...world.watches.values()].filter(w => w.alone && w.state === 'active' && w.approval === 'approved'),
      startAlone: async task => (await world.startAlone?.(task)) ?? false,
      turnedAway: async () => undefined,
    },
    board: { about: async task => world.tasks.get(task) },
    tell: async (ferret, sendId, message) => {
      if (!world.tellOk) return false;
      if (!told.some(each => each.ferret === ferret && each.sendId === sendId)) told.push({ ferret, sendId, message });
      return true;
    },
    leadAlive: async ferret => world.leadState ?? (world.alive.has(ferret) ? 'alive' : 'ended'),
    leadStanding: async ferret =>
      world.alive.has(ferret) ? ('live' as const) : world.rosterComplete ? ('gone' as const) : ('unknown' as const),
    warn: what => warnings.push(what),
  });
  return { ...asks, itemsList: () => asks.items, world, told, warnings, items };
};

export const watchFacts = (over: Partial<WatchFacts> = {}): WatchFacts => ({
  task: 'F12',
  state: 'active',
  approval: 'pending',
  digest: 'a'.repeat(64),
  folder: '/lead-folder',
  lead: 'fy-lead',
  creator: 'fy-maker',
  alone: false,
  generation: 1,
  command: './check.sh',
  github: false,
  everySec: 300,
  until: undefined,
  ...over,
});

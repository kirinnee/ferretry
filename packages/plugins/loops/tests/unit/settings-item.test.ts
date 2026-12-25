import { expect, test } from 'bun:test';
import { settingsItem } from '../../daemon/lib/items/settings-item.ts';

/** ONE item per unreadable file: raised once, never twice for one cause, closed by itself when the file reads well again. */
function fakeAsks() {
  const open = new Map<string, { id: string; raiseKey: string }>();
  const raised: string[] = [];
  const closed: string[] = [];
  let n = 0;
  const asks = {
    find: async (query: { key?: string; keyPrefix?: string }) => ({
      rows: [...open.values()].filter(item =>
        query.key !== undefined ? item.raiseKey === query.key : item.raiseKey.startsWith(query.keyPrefix ?? ''),
      ),
    }),
    show: async (id: string) => [...open.values()].find(item => item.id === id),
    raise: async (_input: unknown, options: { raiseKey: string }) => {
      n += 1;
      raised.push(options.raiseKey);
      open.set(String(n), { id: String(n), raiseKey: options.raiseKey });
      return { id: String(n) };
    },
    close: async (id: string) => {
      closed.push(id);
      open.delete(id);
    },
  };
  return { asks, raised, closed };
}

test('one item for one file however many looks, closed when it reads well, raised again if it breaks again', async () => {
  const f = fakeAsks();
  const reconcile = settingsItem({ asks: () => f.asks as never });
  await reconcile(['loops.yaml']);
  await reconcile(['loops.yaml']);
  await reconcile(['loops.yaml']);
  expect(f.raised).toEqual(['loops.settings:loops.yaml']);
  await reconcile([]);
  expect(f.closed).toHaveLength(1);
  await reconcile([]);
  expect(f.closed).toHaveLength(1);
  await reconcile(['loops.yaml']);
  expect(f.raised).toHaveLength(2);
});

test('two files are two items; fixing one closes only that one', async () => {
  const f = fakeAsks();
  const reconcile = settingsItem({ asks: () => f.asks as never });
  await reconcile(['loops.yaml', 'loop-projects/x.yaml']);
  expect(f.raised).toHaveLength(2);
  await reconcile(['loop-projects/x.yaml']);
  expect(f.closed).toHaveLength(1);
});

test('a project file that is still broken keeps its item open although no run asks for it any more; repaired, it closes', async () => {
  const f = fakeAsks();
  let broken = true;
  const reconcile = settingsItem({
    asks: () => f.asks as never,
    broken: file => file === 'loop-projects/x.yaml' && broken,
  });
  await reconcile(['loop-projects/x.yaml']);
  for (let look = 0; look < 10; look += 1) await reconcile([]);
  expect(f.closed).toHaveLength(0);
  broken = false;
  await reconcile([]);
  expect(f.closed).toHaveLength(1);
});

test('nothing is asked of the asks while nothing is raised and nothing was, except once after a daemon start', async () => {
  const f = fakeAsks();
  let calls = 0;
  const counted = { ...f.asks, find: async (q: never) => (calls++, f.asks.find(q)) };
  const reconcile = settingsItem({ asks: () => counted as never });
  await reconcile([]);
  const first = calls;
  expect(first).toBeGreaterThan(0);
  for (let look = 0; look < 20; look += 1) await reconcile([]);
  expect(calls).toBe(first);
  // An item that stood open before the restart is closed by that first look.
  const old = fakeAsks();
  await settingsItem({ asks: () => old.asks as never })(['loops.yaml']);
  await settingsItem({ asks: () => old.asks as never })([]);
  expect(old.closed).toHaveLength(1);
});

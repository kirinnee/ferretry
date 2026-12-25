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

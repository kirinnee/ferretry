import { expect, test } from 'bun:test';
import { RowStore } from '../../daemon/lib/rows.ts';
import type { McpRegistryCachedRow } from '../../contract/index.ts';

const row = (name: string, version = '1.0.0'): McpRegistryCachedRow => [name, `About ${name}`, version];
test('removing a middle cached row preserves the moved row identity and retires only an emptied part', () => {
  const store = RowStore.restored([{ file: 'part-a', rows: [row('alpha'), row('beta'), row('gamma')] }]);
  store.remove('beta');
  expect(store.part(0)).toEqual([row('alpha'), row('gamma')]);
  expect(store.gone).toEqual([]);
  expect(store.parts[0]?.dirty).toBe(true);
  store.upsert(row('gamma', '2.0.0'), 3);
  expect(store.part(0)).toEqual([row('alpha'), row('gamma', '2.0.0')]);
  store.remove('alpha');
  expect(store.part(0)).toEqual([row('gamma', '2.0.0')]);
  store.remove('gamma');
  expect(store.size).toBe(0);
  expect(store.parts).toEqual([]);
  expect(store.gone).toEqual(['part-a']);
});

import { describe, expect, test } from 'bun:test';
import { MCP_REGISTRY_MAX_ROWS, type McpRegistryCachedRow } from '../../contract/index.ts';
import { RowStore } from '../../daemon/lib/rows.ts';

const row = (name: string, version = '1.0.0'): McpRegistryCachedRow => [name, '', version];

/** Every row kept, in the order its parts hold them. */
const rowsOf = (store: RowStore): McpRegistryCachedRow[] => store.parts.flatMap(part => part.rows);

const filled = (names: readonly string[]): RowStore => {
  const store = new RowStore();
  for (const name of names) store.upsert(row(name), MCP_REGISTRY_MAX_ROWS);
  return store;
};

describe('a row taken out of the rows kept', () => {
  test('one from the middle of a part has the last row of that part put in its place', () => {
    // Arrange
    const store = filled(['a/one', 'a/two', 'a/three', 'a/four']);

    // Act
    store.remove('a/two');

    // Assert
    expect(rowsOf(store)).toEqual([row('a/one'), row('a/four'), row('a/three')]);
    expect(store.size).toBe(3);
    expect(store.parts.map(part => part.dirty)).toEqual([true]);
  });

  test('the row that moved into its place is still found by its name: put again, it replaces itself there', () => {
    // Arrange
    const store = filled(['a/one', 'a/two', 'a/three']);
    store.remove('a/one');

    // Act
    store.upsert(row('a/three', '2.0.0'), MCP_REGISTRY_MAX_ROWS);
    store.remove('a/two');

    // Assert
    expect(rowsOf(store)).toEqual([row('a/three', '2.0.0')]);
    expect(store.size).toBe(1);
  });

  test('a part left with no rows goes, and the file it was written to is one the next save removes', () => {
    // Arrange
    const store = RowStore.restored([
      { file: 'p0-1', rows: [row('a/one')] },
      { file: 'p1-1', rows: [row('a/two'), row('a/three')] },
    ]);

    // Act
    store.remove('a/one');

    // Assert
    expect(rowsOf(store)).toEqual([row('a/two'), row('a/three')]);
    expect(store.gone).toEqual(['p0-1']);
  });

  test('a part that was never written goes with nothing for the next save to remove', () => {
    // Arrange
    const store = filled(['a/one']);

    // Act
    store.remove('a/one');

    // Assert
    expect([store.parts, store.gone, store.size]).toEqual([[], [], 0]);
  });
});

import { describe, expect, test } from 'bun:test';
import { defineState, stepOf } from '../../../contract/index.ts';

const run = (old: unknown): unknown => old;
const base = { name: 'doc', path: 'doc.json', store: 'json', format: 2 } as const;

describe('defineState refuses an upgrade that is not one forward step (CORE-76)', () => {
  test('a json step from format - 1 is kept, and stepOf finds it', () => {
    const def = defineState({ ...base, upgrade: { from: 1, run } });
    expect(stepOf(def)).toEqual({ from: 1, run });
    expect(stepOf(defineState(base))).toBeUndefined();
  });

  test('a step from any other format is refused: older than N-1 is never read, newer is a mistake', () => {
    expect(() => defineState({ ...base, format: 3, upgrade: { from: 1, run } })).toThrow('from format 2 only');
    expect(() => defineState({ ...base, upgrade: { from: 2, run } })).toThrow('from format 1 only');
  });

  test('format 1 has nothing to upgrade from', () => {
    expect(() => defineState({ ...base, format: 1, upgrade: { from: 0, run } })).toThrow();
  });

  test('a store that cannot have a step refuses one: a cache is rebuilt, bytes have no format', () => {
    for (const store of ['sqlite-cache', 'secret', 'opaque'] as const)
      expect(() => defineState({ ...base, store, upgrade: { from: 1, run } })).toThrow('cannot have an upgrade step');
  });

  test('a step shaped for another store is refused', () => {
    expect(() => defineState({ ...base, upgrade: { from: 1, add: ['ALTER TABLE t ADD COLUMN c TEXT'] } })).toThrow(
      'is { from, run }',
    );
    expect(() => defineState({ ...base, store: 'sqlite', upgrade: { from: 1, run } })).toThrow('ADD COLUMN');
  });

  test('a sqlite step is ADD COLUMN only, and a backfill is a whole batch', () => {
    const add = ['ALTER TABLE t ADD COLUMN c TEXT'];
    expect(stepOf(defineState({ ...base, store: 'sqlite', upgrade: { from: 1, add } }))).toBeDefined();
    expect(() => defineState({ ...base, store: 'sqlite', upgrade: { from: 1, add: ['DROP TABLE t'] } })).toThrow(
      'ADD COLUMN',
    );
    expect(() =>
      defineState({ ...base, store: 'sqlite', upgrade: { from: 1, add: ['ALTER TABLE t RENAME TO u'] } }),
    ).toThrow('ADD COLUMN');
    expect(() =>
      defineState({
        ...base,
        store: 'sqlite',
        upgrade: { from: 1, add, backfill: { sql: 'UPDATE t SET c = 1', batch: 0 } },
      }),
    ).toThrow('whole batch');
  });

  test('a sqlite step may end with CREATEs (tables appended while it is live), never put an ADD COLUMN after one', () => {
    const column = 'ALTER TABLE t ADD COLUMN c TEXT';
    const index = 'CREATE INDEX t_c ON t (c)';
    expect(stepOf(defineState({ ...base, store: 'sqlite', upgrade: { from: 1, add: [column, index] } }))).toBeDefined();
    expect(() => defineState({ ...base, store: 'sqlite', upgrade: { from: 1, add: [index, column] } })).toThrow(
      'ADD COLUMN',
    );
  });

  test('a sqlite step that only CREATEs is refused: a new table alone is an append, not a format', () => {
    for (const add of [['CREATE TABLE notes (id INTEGER PRIMARY KEY)'], ['CREATE INDEX t_c ON t (c)']])
      expect(() => defineState({ ...base, store: 'sqlite', upgrade: { from: 1, add } })).toThrow(
        'a sqlite step starts with at least one ALTER TABLE … ADD COLUMN; a new table alone is an append, not a format',
      );
  });

  test("'none' names its reason, and only a store that has a format takes it", () => {
    const held = defineState({ ...base, store: 'jsonl', upgrade: { none: 'holds evidence is never rewritten' } });
    expect(stepOf(held)).toBeUndefined();
    expect(held.upgrade).toEqual({ none: 'holds evidence is never rewritten' });
    expect(() => defineState({ ...base, upgrade: { none: '  ' } })).toThrow('names its reason');
    expect(() => defineState({ ...base, store: 'secret', upgrade: { none: 'x' } })).toThrow('no format');
  });
});

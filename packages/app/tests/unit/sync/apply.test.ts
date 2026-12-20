import { expect, test } from 'bun:test';
import { applyChange, SyncApplyError } from '../../../src/sync/apply.ts';

const patch = (...operations: unknown[]) => ({ op: 'patch', patch: operations }) as never;

test('text replaces the whole value, append adds to the end of a list, gap changes nothing', () => {
  expect(applyChange({ a: 1 }, { op: 'text', text: 'hi' })).toBe('hi');
  expect(applyChange(undefined, { op: 'append', items: [1, 2] })).toEqual([1, 2]);
  expect(applyChange([1], { op: 'append', items: [2] })).toEqual([1, 2]);
  expect(applyChange([1], { op: 'gap', reason: 'reconnect' })).toEqual([1]);
  expect(() => applyChange({ a: 1 }, { op: 'append', items: [2] })).toThrow(SyncApplyError);
});

test('patch add, replace and remove on objects, lists and the whole value; the held value is never changed', () => {
  const held = { name: 'a', rows: [{ id: 1 }, { id: 2 }], 'a/b': { '~': 0 } };
  const next = applyChange(
    held,
    patch(
      { op: 'add', path: '/extra', value: true },
      { op: 'replace', path: '/name', value: 'b' },
      { op: 'remove', path: '/rows/0' },
      { op: 'add', path: '/rows/-', value: { id: 3 } },
      { op: 'add', path: '/rows/0', value: { id: 0 } },
      { op: 'replace', path: '/rows/1/id', value: 9 },
      { op: 'replace', path: '/a~1b/~0', value: 1 },
    ),
  );
  expect(next).toEqual({ name: 'b', rows: [{ id: 0 }, { id: 9 }, { id: 3 }], 'a/b': { '~': 1 }, extra: true });
  expect(held.rows).toHaveLength(2);
  expect(applyChange(held, patch({ op: 'replace', path: '', value: 5 }))).toBe(5);
  expect(applyChange(held, patch({ op: 'remove', path: '' }))).toBeUndefined();
  expect(applyChange(undefined, patch({ op: 'add', path: '', value: { x: 1 } }))).toEqual({ x: 1 });
  expect(applyChange({ a: 1, b: 2 }, patch({ op: 'remove', path: '/a' }))).toEqual({ b: 2 });
});

test('a patch that does not fit the value throws, and nothing is half applied', () => {
  const bad: unknown[][] = [
    ['not an object'],
    [{ op: 'add' }],
    [{ op: 'move', path: '/a', from: '/b' }],
    [{ op: 'add', path: 'a', value: 1 }],
    [{ op: 'add', path: '/a' }],
    [{ op: 'replace', path: '/nope', value: 1 }],
    [{ op: 'remove', path: '/nope' }],
    [{ op: 'add', path: '/nope/deeper', value: 1 }],
    [{ op: 'replace', path: '/rows/9', value: 1 }],
    [{ op: 'remove', path: '/rows/9' }],
    [{ op: 'add', path: '/rows/9', value: 1 }],
    [{ op: 'add', path: '/rows/x', value: 1 }],
    [{ op: 'add', path: '/rows/9/id', value: 1 }],
    [{ op: 'replace', path: '/name/deeper', value: 1 }],
  ];
  for (const operations of bad)
    expect(() => applyChange({ name: 'a', rows: [1] }, patch(...operations))).toThrow(SyncApplyError);
  expect(() => applyChange(undefined, patch({ op: 'replace', path: '/a', value: 1 }))).toThrow(SyncApplyError);
  expect(new SyncApplyError('x').name).toBe('SyncApplyError');
});

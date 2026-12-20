import { describe, expect, test } from 'bun:test';
import { MAX_CHECKOUT_PATHS } from '../../../contract/index.ts';
import { unshrunk } from '../../../daemon/features/repos/keep-rows.ts';

describe('a scan that did not see everything never shrinks a saved row', () => {
  const saved = {
    path: 'a',
    remote: 'https://github.com/o/a',
    checkouts: 3,
    checkoutPaths: ['a', 'b', 'c'],
    commonDirectories: ['/x/a/.git', '/x/c/.git'],
    account: 'work',
  };

  test('a row found again keeps every saved checkout and directory, and the larger count', () => {
    const [row] = unshrunk(
      [saved],
      [{ path: 'a', checkouts: 2, checkoutPaths: ['a', 'b'], commonDirectories: ['/x/a/.git'] }],
    );
    expect(row).toEqual({
      path: 'a',
      checkouts: 3,
      checkoutPaths: ['a', 'b', 'c'],
      commonDirectories: ['/x/a/.git', '/x/c/.git'],
    });
  });

  test('a found row that reached only another clone of the repository keeps the saved row’s path, so no second row appears', () => {
    const [row] = unshrunk([saved], [{ path: 'c', remote: 'https://github.com/o/a' }]);
    expect(row).toMatchObject({ path: 'a', checkouts: 3, checkoutPaths: ['a', 'b', 'c'] });
  });

  test('a repository the record never held is taken as found; a single checkout writes no checkout list', () => {
    const fresh = { path: 'z', checkouts: 2, checkoutPaths: ['z', 'z2'] };
    expect(unshrunk([saved], [fresh])).toEqual([fresh]);
    const [one] = unshrunk([{ path: 'q' }], [{ path: 'q', remote: 'https://github.com/o/q' }]);
    expect(one).toEqual({ path: 'q', remote: 'https://github.com/o/q' });
  });

  test('the union is cut at the cap a scan cuts at', () => {
    const many = Array.from({ length: MAX_CHECKOUT_PATHS }, (_, i) => `m${String(i).padStart(3, '0')}`);
    const [row] = unshrunk(
      [{ path: 'a', checkouts: many.length + 1, checkoutPaths: ['a', ...many.slice(0, 100)] }],
      [{ path: 'a', checkouts: 150, checkoutPaths: ['a', ...many.slice(100)] }],
    );
    expect(row?.checkoutPaths).toHaveLength(MAX_CHECKOUT_PATHS);
  });
});

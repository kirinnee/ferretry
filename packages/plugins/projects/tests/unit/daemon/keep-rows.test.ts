import { describe, expect, test } from 'bun:test';
import { MAX_CHECKOUT_PATHS, ProjectRepoSchema } from '../../../contract/index.ts';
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
      remote: 'https://github.com/o/a',
      checkouts: 3,
      checkoutPaths: ['a', 'b', 'c'],
      commonDirectories: ['/x/a/.git', '/x/c/.git'],
    });
  });

  test('a found row that reached only a linked work tree keeps the saved row’s SSH nickname and remote; a value it has wins', () => {
    const withNickname = { ...saved, via: 'github-work', viaPort: 22, provider: 'github' as const };
    const [kept] = unshrunk([withNickname], [{ path: 'b' }]);
    expect(kept).toMatchObject({
      path: 'a',
      remote: saved.remote,
      via: 'github-work',
      viaPort: 22,
      provider: 'github',
    });
    const [won] = unshrunk([withNickname], [{ path: 'b', via: 'github-home', remote: 'https://github.com/o/b' }]);
    expect(won).toMatchObject({ via: 'github-home', remote: 'https://github.com/o/b', viaPort: 22 });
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

describe('a cut scan never evicts what the record held', () => {
  const pad = (i: number) => `m${String(i).padStart(3, '0')}`;
  const held = Array.from({ length: MAX_CHECKOUT_PATHS }, (_, i) => pad(i + 1));

  test('a saved row with a count and no path list, met again on its primary checkout alone, stays valid and incomplete', () => {
    const [row] = unshrunk([{ path: 'a', checkouts: 2 }], [{ path: 'a' }]);
    expect(row).toEqual({ path: 'a', checkouts: 2 });
    expect(ProjectRepoSchema.safeParse(row).success).toBe(true);
  });

  test('a checkout that sorts before the last saved one does not push the last saved one out', () => {
    const [row] = unshrunk(
      [{ path: held[0]!, checkouts: held.length, checkoutPaths: held }],
      [{ path: held[0]!, checkouts: 2, checkoutPaths: [held[0]!, pad(0)] }],
    );
    expect(row?.checkoutPaths).toEqual(held);
    expect(row?.checkouts).toBe(held.length + 1);
  });

  test('the same holds for the recorded common directories', () => {
    const commons = held.map(name => `/x/${name}/.git`);
    const [row] = unshrunk(
      [{ path: 'a', commonDirectories: commons }],
      [{ path: 'a', commonDirectories: [`/x/${pad(0)}/.git`] }],
    );
    expect(row?.commonDirectories).toEqual(commons);
  });

  test('two found rows that both reach one saved row leave the saved row alone: no row is written for either', () => {
    const grouped = { path: 'a', checkouts: 2, checkoutPaths: ['a', 'b'] };
    expect(unshrunk([grouped], [{ path: 'a' }, { path: 'b' }])).toEqual([]);
  });

  test('one found row that reaches two saved rows is dropped too, and an unrelated row is still taken', () => {
    const saved = [{ path: 'a' }, { path: 'b' }];
    const both = { path: 'a', checkouts: 2, checkoutPaths: ['a', 'b'] };
    expect(unshrunk(saved, [both, { path: 'z' }])).toEqual([{ path: 'z' }]);
  });
});

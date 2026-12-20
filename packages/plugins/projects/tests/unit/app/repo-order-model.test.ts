import { describe, expect, test } from 'bun:test';
import { isFoundOrder, listedRepos, moveRepo } from '../../../app/features/project-setup/repo-order-model.ts';

const FOUND = [{ remote: 'https://github.com/o/a' }, { remote: 'https://github.com/o/b' }, {}];

describe('the repo order list', () => {
  test('lists the saved order first, then the found repos nobody named', () => {
    expect(listedRepos(FOUND, ['o/b'])).toEqual(['o/b', 'o/a']);
    expect(listedRepos(undefined, undefined)).toEqual([]);
  });

  test('moves one place up or down, and stays put at an end or past it', () => {
    expect(moveRepo(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c']);
    expect(moveRepo(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b']);
    expect(moveRepo(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveRepo(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
    expect(moveRepo(['a', 'b'], 5, -1)).toEqual(['a', 'b']);
  });

  test('knows when the list is just the found order', () => {
    expect(isFoundOrder(['o/a', 'o/b'], FOUND)).toBe(true);
    expect(isFoundOrder(['o/b', 'o/a'], FOUND)).toBe(false);
  });
});

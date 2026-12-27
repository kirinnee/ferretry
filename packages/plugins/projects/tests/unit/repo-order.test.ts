import { describe, expect, test } from 'bun:test';
import {
  compareRepos,
  ProjectSettingsSchema,
  projectSettingsLoosens,
  repoAddressOf,
  repoMergeOrder,
  repoRank,
  SetRepoOrderRequestSchema,
} from '../../contract/index.ts';

describe('repoAddressOf', () => {
  test.each([
    ['https://github.com/AcmeHarbor/Zinc', 'acmeharbor/zinc'],
    ['https://github.com/AcmeHarbor/zinc.git', 'acmeharbor/zinc'],
    ['https://github.com/o/n/', 'o/n'],
  ])('reads owner/name from %s', (remote, address) => expect(repoAddressOf(remote)).toBe(address));

  test.each([
    undefined,
    'not a url',
    'https://github.com/only',
    'https://github.com/a/b/c',
    'https://github.com/a b/c',
  ])('says nothing for %p', remote => expect(repoAddressOf(remote)).toBeUndefined());
});

describe('repoMergeOrder', () => {
  const found = [
    { remote: 'https://github.com/o/argon' },
    { remote: 'https://github.com/o/zinc' },
    {},
    { remote: 'https://github.com/o/boron.git' },
  ];

  test('reads as the found order when nothing is saved', () => {
    expect(repoMergeOrder(found, undefined)).toEqual(['o/argon', 'o/zinc', 'o/boron']);
    expect(repoMergeOrder(undefined, undefined)).toEqual([]);
  });

  test('puts the saved order first, in lower case, then the repos nobody named, once each', () => {
    expect(repoMergeOrder(found, ['O/Zinc', 'o/zinc', 'o/elsewhere'])).toEqual([
      'o/zinc',
      'o/elsewhere',
      'o/argon',
      'o/boron',
    ]);
  });
});

describe('repoRank and compareRepos', () => {
  const order = ['o/zinc', 'o/argon'];

  test('rank is the place in the list, and an unnamed repo comes after every named one', () => {
    expect(repoRank(order, 'O/Zinc')).toBe(0);
    expect(repoRank(order, 'o/argon')).toBe(1);
    expect(repoRank(order, 'o/other')).toBe(2);
  });

  test('orders by rank, then tells unnamed repos apart by name, and is total', () => {
    expect(compareRepos(order, 'o/zinc', 'o/argon')).toBeLessThan(0);
    expect(compareRepos(order, 'o/argon', 'o/zinc')).toBeGreaterThan(0);
    expect(compareRepos(order, 'o/b', 'o/c')).toBeLessThan(0);
    expect(compareRepos(order, 'o/c', 'o/b')).toBeGreaterThan(0);
    expect(compareRepos(order, 'O/B', 'o/b')).toBe(0);
  });
});

describe('the repo order in a project settings file', () => {
  test('is accepted as owner/name addresses and refused as anything else', () => {
    expect(ProjectSettingsSchema.parse({ repos: { order: ['o/zinc'] } }).repos?.order).toEqual(['o/zinc']);
    expect(ProjectSettingsSchema.safeParse({ repos: { order: ['zinc'] } }).success).toBe(false);
    expect(ProjectSettingsSchema.safeParse({ repos: { other: [] } }).success).toBe(false);
    expect(SetRepoOrderRequestSchema.safeParse({ order: [] }).success).toBe(true);
  });

  test('widens nothing, so no edit of it waits for the owner', () => {
    expect(projectSettingsLoosens({}, { repos: { order: ['o/a', 'o/b'] } })).toEqual([]);
  });

  test('a merge order lists at most 100 repositories, in a request and in the settings file, and says what happens to the rest', () => {
    const lines = (count: number) => Array.from({ length: count }, (_, n) => `o/r${String(n)}`);
    expect(SetRepoOrderRequestSchema.safeParse({ order: lines(100) }).success).toBe(true);
    const over = SetRepoOrderRequestSchema.safeParse({ order: lines(101) });
    expect(over.success).toBe(false);
    expect(over.error?.issues[0]?.message).toBe(
      'A merge order lists at most 100 repositories; the others merge in the order they were found.',
    );
    expect(ProjectSettingsSchema.safeParse({ repos: { order: lines(100) } }).success).toBe(true);
    expect(ProjectSettingsSchema.safeParse({ repos: { order: lines(101) } }).success).toBe(false);
  });
});

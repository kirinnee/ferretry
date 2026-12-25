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
    ['https://github.com/AcmeHarbor/Iron', 'acmeharbor/iron'],
    ['https://github.com/AcmeHarbor/iron.git', 'acmeharbor/iron'],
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
    { remote: 'https://github.com/o/xenon' },
    { remote: 'https://github.com/o/iron' },
    {},
    { remote: 'https://github.com/o/boron.git' },
  ];

  test('reads as the found order when nothing is saved', () => {
    expect(repoMergeOrder(found, undefined)).toEqual(['o/xenon', 'o/iron', 'o/boron']);
    expect(repoMergeOrder(undefined, undefined)).toEqual([]);
  });

  test('puts the saved order first, in lower case, then the repos nobody named, once each', () => {
    expect(repoMergeOrder(found, ['O/Iron', 'o/iron', 'o/elsewhere'])).toEqual([
      'o/iron',
      'o/elsewhere',
      'o/xenon',
      'o/boron',
    ]);
  });
});

describe('repoRank and compareRepos', () => {
  const order = ['o/iron', 'o/xenon'];

  test('rank is the place in the list, and an unnamed repo comes after every named one', () => {
    expect(repoRank(order, 'O/Iron')).toBe(0);
    expect(repoRank(order, 'o/xenon')).toBe(1);
    expect(repoRank(order, 'o/other')).toBe(2);
  });

  test('orders by rank, then tells unnamed repos apart by name, and is total', () => {
    expect(compareRepos(order, 'o/iron', 'o/xenon')).toBeLessThan(0);
    expect(compareRepos(order, 'o/xenon', 'o/iron')).toBeGreaterThan(0);
    expect(compareRepos(order, 'o/b', 'o/c')).toBeLessThan(0);
    expect(compareRepos(order, 'o/c', 'o/b')).toBeGreaterThan(0);
    expect(compareRepos(order, 'O/B', 'o/b')).toBe(0);
  });
});

describe('the repo order in a project settings file', () => {
  test('is accepted as owner/name addresses and refused as anything else', () => {
    expect(ProjectSettingsSchema.parse({ repos: { order: ['o/iron'] } }).repos?.order).toEqual(['o/iron']);
    expect(ProjectSettingsSchema.safeParse({ repos: { order: ['iron'] } }).success).toBe(false);
    expect(ProjectSettingsSchema.safeParse({ repos: { other: [] } }).success).toBe(false);
    expect(SetRepoOrderRequestSchema.safeParse({ order: [] }).success).toBe(true);
  });

  test('widens nothing, so no edit of it waits for the owner', () => {
    expect(projectSettingsLoosens({}, { repos: { order: ['o/a', 'o/b'] } })).toEqual([]);
  });
});

import { describe, expect, test } from 'bun:test';
import {
  claimHandle,
  MAX_PROJECT_ALIASES,
  MAX_PROJECT_HANDLE,
  PROJECT_HANDLE_PATTERN,
  projectHandleOf,
  renameHandles,
  takenHandles,
  withHandles,
} from '../../contract/index.ts';

describe('projectHandleOf: the one function that spells a handle', () => {
  test.each([
    ['Ferretry', 'ferretry'],
    ['My Project', 'my-project'],
    ['  My   Project!!  ', 'my-project'],
    ['Café Déjà-vu', 'cafe-deja-vu'],
    ['a__b..c', 'a-b-c'],
    ['---x---', 'x'],
    ['2fast', 'p-2fast'],
    ['123', 'p-123'],
    ['', 'project'],
    ['!!!', 'project'],
    ['日本語', 'project'],
  ])('%p becomes %p', (name, handle) => expect(projectHandleOf(name)).toBe(handle));

  test('is at most 64 characters, never ends on a dash, and keeps the p- prefix inside the bound', () => {
    const long = projectHandleOf(`${'a'.repeat(63)} b`);
    expect(long.length).toBeLessThanOrEqual(MAX_PROJECT_HANDLE);
    expect(long.endsWith('-')).toBe(false);
    const digits = projectHandleOf('9'.repeat(80));
    expect(digits.length).toBeLessThanOrEqual(MAX_PROJECT_HANDLE);
    expect(digits.startsWith('p-')).toBe(true);
  });

  test('every answer is a valid handle', () => {
    for (const name of ['x', 'A b', '9', '', 'é', 'a'.repeat(200), 'a-'.repeat(60)])
      expect(PROJECT_HANDLE_PATTERN.test(projectHandleOf(name))).toBe(true);
  });
});

describe('claimHandle: unique on the machine', () => {
  test('a free handle is kept', () => expect(claimHandle('api', new Set())).toBe('api'));
  test('the second one gets -2, the third -3', () => {
    expect(claimHandle('api', new Set(['api']))).toBe('api-2');
    expect(claimHandle('api', new Set(['api', 'api-2']))).toBe('api-3');
  });
  test('the suffix fits inside 64 characters', () => {
    const base = 'a'.repeat(64);
    const claimed = claimHandle(base, new Set([base]));
    expect(claimed.length).toBeLessThanOrEqual(64);
    expect(claimed.endsWith('-2')).toBe(true);
  });
});

describe('renameHandles: a rename gives a new handle and keeps the old ones as aliases', () => {
  test('a new name moves the handle into the aliases', () => {
    expect(renameHandles({ name: 'New Name', handle: 'old', aliases: [], taken: new Set(['old']) })).toEqual({
      handle: 'new-name',
      aliases: ['old'],
    });
  });
  test('a name that spells the same handle changes nothing', () => {
    expect(
      renameHandles({ name: 'OLD!', handle: 'old', aliases: ['older'], taken: new Set(['old', 'older']) }),
    ).toEqual({
      handle: 'old',
      aliases: ['older'],
    });
  });
  test('a handle another project holds is never taken: the second one gets -2', () => {
    expect(renameHandles({ name: 'api', handle: 'web', aliases: [], taken: new Set(['web', 'api']) }).handle).toBe(
      'api-2',
    );
  });
  test('renaming back to an own alias takes the alias back instead of making -2', () => {
    expect(
      renameHandles({ name: 'first', handle: 'second', aliases: ['first'], taken: new Set(['first', 'second']) }),
    ).toEqual({ handle: 'first', aliases: ['second'] });
  });
  test('keeps the last ten aliases, newest first', () => {
    const aliases = Array.from({ length: MAX_PROJECT_ALIASES }, (_, index) => `a${index}`);
    const next = renameHandles({ name: 'fresh', handle: 'cur', aliases, taken: new Set(['cur', ...aliases]) });
    expect(next.aliases).toHaveLength(MAX_PROJECT_ALIASES);
    expect(next.aliases[0]).toBe('cur');
    expect(next.aliases).not.toContain(`a${MAX_PROJECT_ALIASES - 1}`);
  });
});

describe('withHandles: a record written before handles is given one at the next read or write', () => {
  const row = (name: string, handle?: string, aliases?: string[]) => ({
    name,
    ...(handle ? { handle } : {}),
    ...(aliases ? { aliases } : {}),
  });

  test('nothing missing is the very same object', () => {
    const file = { projects: [row('a', 'a')] };
    expect(withHandles(file)).toBe(file);
  });

  test('makes them in list order, unique, never taking a handle or alias that is in use', () => {
    const file = {
      projects: [row('API'), row('Api'), row('web', 'web'), row('Mine'), row('Elsewhere', 'elsewhere', ['mine'])],
      tombstones: [{ handle: 'gone', aliases: ['api-3'] }],
    };
    const made = withHandles(file).projects.map(project => project.handle);
    expect(made).toEqual(['api', 'api-2', 'web', 'mine-2', 'elsewhere']);
  });

  test('a deleted project’s handle stays taken while its tombstone is kept', () => {
    const file = { projects: [row('Gone')], tombstones: [{ handle: 'gone', aliases: [] }] };
    expect(withHandles(file).projects[0]?.handle).toBe('gone-2');
    expect(takenHandles(file).has('gone')).toBe(true);
  });
});

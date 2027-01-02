import { describe, expect, test } from 'bun:test';
import { listMembers, listsRecorded, withOwnEntries } from '../../../daemon/lib/account/own-entries.ts';
import { mergeSettingsLayers, stableJson } from '../../../daemon/lib/settings.ts';

const PATHS = [['permissions', 'deny']];
const hash = (value: unknown): string => stableJson(value);
const deny = (...list: unknown[]) => ({ permissions: { deny: list } });
const FRESH = { standing: {}, members: {} };
/** The home after an apply of `now`, where `was` was applied before and `standing` is what the home holds by then. */
const applied = (was: object | undefined, standing: object, now: object) =>
  withOwnEntries(
    mergeSettingsLayers([standing as never, now as never]),
    {
      standing: standing as never,
      planned: now as never,
      members: was === undefined ? {} : listMembers(was as never, PATHS, hash, FRESH),
    },
    PATHS,
    hash,
  );

describe('a list the profile and the person both fill', () => {
  test('loses what the profile no longer names, and keeps what the person added', () => {
    expect(applied(deny('A', 'B'), deny('A', 'B', 'mine'), deny('A'))).toEqual(deny('A', 'mine'));
    expect(applied(deny('A'), deny('A', 'mine'), deny('A', 'B'))).toEqual(deny('A', 'B', 'mine'));
  });

  test('goes with its last entry, and takes an empty parent along, but nothing beside it', () => {
    expect(applied(deny('A'), { ...deny('A'), theme: 'dark' }, { theme: 'dark' })).toEqual({ theme: 'dark' });
    expect(applied(deny('A'), { permissions: { deny: ['A'], allow: ['Read'] } }, {})).toEqual({
      permissions: { allow: ['Read'] },
    });
    expect(applied(deny('A'), deny('A', 'mine'), {})).toEqual(deny('mine'));
  });

  test('stands in the order it has while it holds the same entries', () => {
    expect(applied(deny('A', 'B'), deny('mine', 'B', 'A'), deny('A', 'B'))).toEqual(deny('mine', 'B', 'A'));
  });

  test('is replaced by the profile’s, or left alone, where no record tells the two apart', () => {
    expect(applied(undefined, deny('A', 'mine'), deny('B'))).toEqual(deny('B'));
    expect(applied(undefined, deny('A'), {})).toEqual(deny('A'));
  });

  test('an empty list the profile names stays an empty list, however often it is applied', () => {
    const once = applied(deny('A'), deny('A'), deny());
    expect(once).toEqual(deny());
    expect(applied(deny(), once, deny())).toEqual(deny());
  });

  test('calls an entry its own only where the person did not have it before, and knows the list all the same', () => {
    const first = listMembers(deny('A') as never, PATHS, hash, FRESH);
    const standing = deny('A', 'mine') as never;
    const both = listMembers(deny('A', 'mine', 'B') as never, PATHS, hash, { standing, members: first });
    expect(Object.keys(both)).toEqual(
      ['A', 'B'].map(name => `list:permissions.deny:${hash(name)}`).toSpliced(0, 0, 'list:permissions.deny'),
    );
    expect(listsRecorded(both, deny('A', 'mine', 'B') as never, PATHS, hash)).toBe(true);
  });

  test('a record knows the very list it was written for, and keeps no word of it', () => {
    const members = listMembers(
      deny('Bash(rm:*)') as never,
      PATHS,
      value => Bun.hash(stableJson(value)).toString(36),
      FRESH,
    );
    expect(JSON.stringify(members)).not.toContain('Bash');
    const own = listMembers(deny('A') as never, PATHS, hash, FRESH);
    expect(listsRecorded(own, deny('A') as never, PATHS, hash)).toBe(true);
    expect(listsRecorded(own, {}, PATHS, hash)).toBe(false);
    expect(listsRecorded({}, {}, PATHS, hash)).toBe(false);
  });
});

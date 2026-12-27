import { describe, expect, test } from 'bun:test';
import { nixBinDirs, whichWithNix } from '../../../daemon/lib/nix-path.ts';

const folders = nixBinDirs('/h/.ferretry', '/h');

// Same literal as packages/core/kernel/tests/unit/host/nix-path.test.ts: each package keeps its own copy of the fact.
describe("the folders match the kernel's own literal", () => {
  test('the same four folders, in the same order, as the kernel test names for the default home', () => {
    expect([...nixBinDirs('/h/.local/share/ferretry', '/h')]).toEqual([
      '/h/.local/share/ferretry/nix/now/bin',
      '/h/.nix-profile/bin',
      '/nix/var/nix/profiles/default/bin',
      '/run/current-system/sw/bin',
    ]);
  });
});

describe('programs from Nix are looked for at the end, when the folder exists, at every read', () => {
  test('no home of ours known: only the person’s and the system’s folders', () => {
    expect(nixBinDirs(undefined, '/h')).toEqual([
      '/h/.nix-profile/bin',
      '/nix/var/nix/profiles/default/bin',
      '/run/current-system/sw/bin',
    ]);
  });

  test('the folders and their order', () => {
    expect(folders).toEqual([
      '/h/.ferretry/nix/now/bin',
      '/h/.nix-profile/bin',
      '/nix/var/nix/profiles/default/bin',
      '/run/current-system/sw/bin',
    ]);
  });

  test('a program on the ordinary path stays the one used: the Nix folders are not even asked', async () => {
    const calls: Array<readonly string[] | undefined> = [];
    const got = await whichWithNix(
      'git',
      async (_n, dirs) => (calls.push(dirs), dirs === undefined ? '/usr/bin/git' : '/h/.nix-profile/bin/git'),
      folders,
      async () => true,
    );
    expect(got).toBe('/usr/bin/git');
    expect(calls).toEqual([undefined]);
  });

  test('not on the path: only the folders that exist are searched', async () => {
    const searched: Array<readonly string[] | undefined> = [];
    const got = await whichWithNix(
      'tmux',
      async (_n, dirs) => (
        searched.push(dirs), dirs?.includes('/h/.nix-profile/bin') ? '/h/.nix-profile/bin/tmux' : undefined
      ),
      folders,
      async path => path === '/h/.nix-profile/bin',
    );
    expect(got).toBe('/h/.nix-profile/bin/tmux');
    expect(searched[1]).toEqual(['/h/.nix-profile/bin']);
  });

  test('no Nix folder at all: nothing more is asked', async () => {
    let asked = 0;
    const got = await whichWithNix(
      'tmux',
      async () => (asked++, undefined),
      folders,
      async () => false,
    );
    expect(got).toBeUndefined();
    expect(asked).toBe(1);
  });

  test('a Nix put in AFTER the first read is found by the next one (no state kept)', async () => {
    let there = false;
    const read = () =>
      whichWithNix(
        'tmux',
        async (_n, dirs) => (dirs === undefined ? undefined : '/nix/var/nix/profiles/default/bin/tmux'),
        folders,
        async path => there && path === '/nix/var/nix/profiles/default/bin',
      );
    expect(await read()).toBeUndefined();
    there = true;
    expect(await read()).toBe('/nix/var/nix/profiles/default/bin/tmux');
  });
});

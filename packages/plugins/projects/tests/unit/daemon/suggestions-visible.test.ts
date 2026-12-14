import { describe, expect, test } from 'bun:test';
import type { FolderBrowser } from '../../../daemon/features/folders/port.ts';
import { visiblePaths } from '../../../daemon/features/suggestions/visible.ts';

const HOME = '/home/me';

/** A machine that only answers what `visiblePaths` asks: where names resolve to, and which folders hold a sign-in file. */
const machine = (
  options: { links?: Record<string, string>; missing?: string[]; signIn?: string[] } = {},
): FolderBrowser =>
  ({
    home: async () => HOME,
    realPaths: async (paths: readonly string[]) =>
      paths.filter(path => !(options.missing ?? []).includes(path)).map(path => options.links?.[path] ?? path),
    holdsSignIn: async (path: string) => (options.signIn ?? []).includes(path),
  }) as unknown as FolderBrowser;

describe('visiblePaths: a remembered folder is said only when the folder policy accepts its real path', () => {
  test('an ordinary repository in the home is said', async () => {
    const said = await visiblePaths(machine(), [`${HOME}/ws/repo`]);
    expect([...said]).toEqual([`${HOME}/ws/repo`]);
  });

  test('a repository whose PARENT holds a sign-in file is not said (the check the ambient-name filter misses)', async () => {
    const said = await visiblePaths(machine({ signIn: [`${HOME}/ws`] }), [`${HOME}/ws/repo`, `${HOME}/other/repo`]);
    expect([...said]).toEqual([`${HOME}/other/repo`]);
  });

  test('a name that is a link into a private folder is judged by where it REALLY is', async () => {
    const said = await visiblePaths(machine({ links: { [`${HOME}/ws/repo`]: `${HOME}/.ssh/keys` } }), [
      `${HOME}/ws/repo`,
    ]);
    expect(said.size).toBe(0);
  });

  test('a path that does not resolve is not said', async () => {
    const said = await visiblePaths(machine({ missing: [`${HOME}/gone`] }), [`${HOME}/gone`]);
    expect(said.size).toBe(0);
  });

  test('a place outside the home needs the gate: refused it is left out (not an error), allowed it is said, inside is never gated', async () => {
    const refuse = async () => {
      throw new Error('filesystem.configure needed');
    };
    const refused = await visiblePaths(machine(), ['/srv/code/repo', `${HOME}/ws/repo`], refuse);
    expect([...refused]).toEqual([`${HOME}/ws/repo`]);

    let asked = 0;
    const allow = async () => {
      asked++;
    };
    const allowed = await visiblePaths(machine(), ['/srv/code/repo', '/srv/code/two', `${HOME}/ws/repo`], allow);
    expect([...allowed].sort()).toEqual([`${HOME}/ws/repo`, '/srv/code/repo', '/srv/code/two']);
    expect(asked).toBe(1);
  });

  test('with no gate only the privacy rules apply (what is remembered); a skipped tree is never said', async () => {
    const said = await visiblePaths(machine(), ['/srv/code/repo', '/proc/1/cwd']);
    expect([...said]).toEqual(['/srv/code/repo']);
  });

  test('nothing to judge asks the disk nothing', async () => {
    expect((await visiblePaths(machine(), [])).size).toBe(0);
  });
});

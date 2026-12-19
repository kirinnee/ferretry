import { describe, expect, test } from 'bun:test';
import type { FolderBrowser } from '../../../daemon/features/folders/port.ts';
import { suggestBound } from '../../../daemon/features/suggestions/bound.ts';
import { MAX_VISIBLE_JUDGED, visiblePaths } from '../../../daemon/features/suggestions/visible.ts';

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

describe('visiblePaths is bounded (round 2, finding 2)', () => {
  const real = () => {
    return suggestBound(
      {
        nowMs: () => Date.now(),
        sleep: ((delay: unknown, signal?: AbortSignal) =>
          new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, Number(delay));
            signal?.addEventListener('abort', () => {
              clearTimeout(timer);
              reject(new Error('aborted'));
            });
          })) as never,
      },
      new AbortController().signal,
      30,
      10,
    );
  };

  test('a look that never answers is given up on: only what was proved visible so far is said,', async () => {
    const browser = {
      ...machine(),
      realPaths: async (paths: readonly string[]) =>
        paths[0] === `${HOME}/slow/repo` ? await new Promise<string[]>(() => undefined) : [...paths],
    } as unknown as FolderBrowser;
    // Sixteen fit one batch: the first batch is proved, the second holds the stuck path and is given up on whole.
    const first = Array.from({ length: 16 }, (_, n) => `${HOME}/ok/${n}`);
    const said = await visiblePaths(browser, [...first, `${HOME}/slow/repo`, `${HOME}/after/repo`], undefined, real());
    expect([...said].sort()).toEqual([...first].sort());
  });

  test('a home that never answers says nothing at all', async () => {
    const browser = { ...machine(), home: () => new Promise<string>(() => undefined) } as unknown as FolderBrowser;
    expect((await visiblePaths(browser, [`${HOME}/a`], undefined, real())).size).toBe(0);
  });

  test('a late look adds nothing after the answer was given', async () => {
    let release: ((real: string[]) => void) | undefined;
    const browser = {
      ...machine(),
      realPaths: () =>
        new Promise<string[]>(resolve => {
          release = resolve;
        }),
    } as unknown as FolderBrowser;
    const said = await visiblePaths(browser, [`${HOME}/a`], undefined, real());
    release?.([`${HOME}/a`]);
    await new Promise(resolve => setTimeout(resolve, 5));
    expect(said.size).toBe(0);
  });

  test('a spent bound judges nothing; the cap judges only the first paths', async () => {
    expect(
      (await visiblePaths(machine(), [`${HOME}/a`], undefined, { expired: () => true, within: w => w })).size,
    ).toBe(0);
    const many = Array.from({ length: MAX_VISIBLE_JUDGED + 20 }, (_, n) => `${HOME}/r${n}`);
    const said = await visiblePaths(machine(), many);
    expect(said.size).toBe(MAX_VISIBLE_JUDGED);
    expect(said.has(`${HOME}/r${MAX_VISIBLE_JUDGED}`)).toBe(false);
  });
});

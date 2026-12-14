import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import type { FolderBrowser } from '../../../daemon/features/folders/port.ts';
import { scanSuggestions } from '../../../daemon/features/suggestions/scan.ts';

const HOME = '/home/me';

/**
 * A machine of folders in a map. `repos` are folders holding a `.git` directory; `worktrees` are folders whose `.git` is the
 * one-line file a linked worktree keeps, naming the main checkout; `plain` are folders with nothing else to say.
 */
function treeBrowser(tree: {
  readonly repos?: readonly string[];
  readonly worktrees?: Readonly<Record<string, string>>;
  readonly plain?: readonly string[];
  /** A folder that holds a sign-in file, so the policy refuses it. */
  readonly signIn?: readonly string[];
}): FolderBrowser & { readonly opened: string[] } {
  const children = new Map<string, Set<string>>();
  const add = (path: string): void => {
    const segments = path.split('/').filter(Boolean);
    for (let at = 1; at <= segments.length; at++) {
      const parent = '/' + segments.slice(0, at - 1).join('/');
      const set = children.get(parent === '/' ? '/' : parent) ?? new Set<string>();
      set.add(segments[at - 1]!);
      children.set(parent, set);
    }
  };
  const repos = new Set(tree.repos ?? []);
  const gitFiles = new Map(
    Object.entries(tree.worktrees ?? {}).map(([path, main]) => [
      path,
      `gitdir: ${main}/.git/worktrees/${path.slice(path.lastIndexOf('/') + 1)}\n`,
    ]),
  );
  for (const path of [...repos, ...gitFiles.keys(), ...(tree.plain ?? [])]) add(path);
  add(HOME);
  const opened: string[] = [];
  return {
    opened,
    home: async () => HOME,
    holdsSignIn: async path => (tree.signIn ?? []).includes(path),
    leaf: async () => 'present',
    realPaths: async paths => [...paths],
    open: async (path, verdict) => {
      if ((await verdict(path)) !== undefined) return { ok: false, reason: 'private' };
      opened.push(path);
      const names = children.get(path) ?? new Set<string>();
      return {
        ok: true,
        folder: {
          real: path,
          entries: async () => ({
            entries: [...names].sort().map(name => ({
              name,
              kind: 'directory' as const,
              modified: '2026-12-14T00:00:00.000Z' as Instant,
            })),
            more: false,
          }),
          lookup: async () => 'missing',
          readText: async rel => {
            const name = /^(.+)\/\.git$/u.exec(rel)?.[1];
            return name === undefined ? undefined : gitFiles.get(`${path}/${name}`);
          },
          hasGit: async name => repos.has(`${path}/${name}`) || gitFiles.has(`${path}/${name}`),
          device: async () => 'd1',
          makeLeaf: async () => ({ kind: 'failed' }),
          close: async () => undefined,
        },
      };
    },
  };
}

const found = async (
  tree: Parameters<typeof treeBrowser>[0],
  projects: readonly { path: string; commonDirectory?: string }[] = [],
  extra: { expired?: () => boolean; maxFolders?: number } = {},
) => await scanSuggestions({ browser: treeBrowser(tree), projects, ...extra });

const view = (result: Awaited<ReturnType<typeof found>>) =>
  result.suggestions.map(s => `${s.kind} ${s.path} ${s.repoCount}`);

describe('scanSuggestions: what is suggested', () => {
  test('a repository directly under the home is suggested as itself, never the home', async () => {
    const result = await found({ repos: [`${HOME}/solo`] });
    expect(view(result)).toEqual([`repo ${HOME}/solo 1`]);
    expect(result.stoppedBy).toBeUndefined();
  });

  test('a plain folder holding repositories is suggested once, and its repositories fold into it', async () => {
    const result = await found({
      repos: [1, 2, 3, 4].map(n => `${HOME}/Workspace/nitroso/svc-${n}`),
    });
    expect(view(result)).toEqual([`folder ${HOME}/Workspace/nitroso 4`]);
    expect(result.suggestions[0]).toMatchObject({
      name: 'nitroso',
      repoNames: ['svc-1', 'svc-2', 'svc-3', 'svc-4'],
    });
  });

  test('a folder with one repository is the folder (one or more repositories)', async () => {
    expect(view(await found({ repos: [`${HOME}/Workspace/misc/solo`] }))).toEqual([`folder ${HOME}/Workspace/misc 1`]);
  });

  test('a parent of a suggestion is not suggested: its own repositories are handed out one by one', async () => {
    const result = await found({
      repos: [
        `${HOME}/Workspace/atomi/tools`,
        `${HOME}/Workspace/atomi/nitroso/a`,
        `${HOME}/Workspace/atomi/nitroso/b`,
      ],
    });
    expect(view(result)).toEqual([`folder ${HOME}/Workspace/atomi/nitroso 2`, `repo ${HOME}/Workspace/atomi/tools 1`]);
  });

  test('a repository is never entered, so a repository inside one is not a second suggestion', async () => {
    const result = await found({ repos: [`${HOME}/work/outer`, `${HOME}/work/outer/vendored/inner`] });
    expect(view(result)).toEqual([`folder ${HOME}/work 1`]);
  });

  test('a repository and its linked worktrees (same git common directory) are one repository', async () => {
    const result = await found({
      repos: [`${HOME}/code/ratchet`],
      worktrees: {
        [`${HOME}/code/ratchet-wt-s3`]: `${HOME}/code/ratchet`,
        [`${HOME}/code/ratchet-wt-s4`]: `${HOME}/code/ratchet`,
      },
    });
    expect(view(result)).toEqual([`folder ${HOME}/code 1`]);
    expect(result.suggestions[0]?.repoNames).toEqual(['ratchet']);
  });

  test("a worktree whose main checkout is a project is that project's, never a suggestion", async () => {
    const result = await found({ worktrees: { [`${HOME}/code/ratchet-wt-s3`]: `${HOME}/code/ratchet` } }, [
      { path: `${HOME}/code/ratchet`, commonDirectory: `${HOME}/code/ratchet/.git` },
    ]);
    expect(view(result)).toEqual([]);
  });

  test('the depth bound: a repository at four names down is found, one at five is not', async () => {
    const four = await found({ repos: [`${HOME}/a/b/c/repo`] });
    expect(view(four)).toEqual([`folder ${HOME}/a/b/c 1`]);
    const five = await found({ repos: [`${HOME}/a/b/c/d/repo`] });
    expect(view(five)).toEqual([]);
  });
});

describe('scanSuggestions: what is left out', () => {
  test('dot-folders, dependency and build folders and *-worktrees folders are not entered', async () => {
    const result = await found({
      repos: [
        `${HOME}/.cache/x/repo`,
        `${HOME}/app/node_modules/dep`,
        `${HOME}/app/vendor/lib`,
        `${HOME}/app/dist/out`,
        `${HOME}/ferretry-worktrees/branch`,
        `${HOME}/real/repo`,
      ],
    });
    expect(view(result)).toEqual([`folder ${HOME}/real 1`]);
  });

  test('a folder already a project, or inside one, is not suggested, and neither is what is under it', async () => {
    const result = await found({ repos: [`${HOME}/proj/a`, `${HOME}/proj/sub/b`, `${HOME}/other/c`] }, [
      { path: `${HOME}/proj` },
    ]);
    expect(view(result)).toEqual([`folder ${HOME}/other 1`]);
  });

  test('a folder holding a project is not suggested: its other repositories are offered one by one', async () => {
    const result = await found({ repos: [`${HOME}/ws/mine`, `${HOME}/ws/x`, `${HOME}/ws/y`] }, [
      { path: `${HOME}/ws/mine` },
    ]);
    expect(view(result)).toEqual([`repo ${HOME}/ws/x 1`, `repo ${HOME}/ws/y 1`]);
  });

  test('a project at the home folder hides nothing below it', async () => {
    const result = await found({ repos: [`${HOME}/solo`] }, [{ path: HOME }]);
    expect(view(result)).toEqual([`repo ${HOME}/solo 1`]);
  });

  test('a folder the privacy policy refuses (it holds a sign-in file) is not entered', async () => {
    const result = await found({ repos: [`${HOME}/keys/repo`, `${HOME}/ok/repo`], signIn: [`${HOME}/keys`] });
    expect(view(result)).toEqual([`folder ${HOME}/ok 1`]);
  });
});

describe('scanSuggestions: the caps', () => {
  test('the folder cap stops the walk, keeps what it found and says why', async () => {
    const tree = { repos: ['a', 'b', 'c', 'd'].map(name => `${HOME}/${name}/inner/repo`) };
    const result = await found(tree, [], { maxFolders: 3 });
    expect(result.stoppedBy).toBe('folders');
    // Only the home and two of its children were opened: breadth first, so nothing deep was reached.
    expect(result.suggestions).toEqual([]);
  });

  test('a spent clock stops the walk and says so', async () => {
    const result = await found({ repos: [`${HOME}/a/repo`] }, [], { expired: () => true });
    expect(result.stoppedBy).toBe('time');
  });

  test('a scan that finishes inside its bounds does not say it stopped', async () => {
    const result = await found({ repos: [`${HOME}/a/repo`] }, [], { maxFolders: 100, expired: () => false });
    expect(result.stoppedBy).toBeUndefined();
  });
});

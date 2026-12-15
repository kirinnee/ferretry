import { describe, expect, test } from 'bun:test';
import type { WorkBudget } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import type { FolderBrowser } from '../../../daemon/features/folders/port.ts';
import { MAX_DISMISSED_SUGGESTIONS, MAX_SUGGESTION_CANDIDATES, MAX_SUGGESTIONS } from '../../../contract/index.ts';
import type { ProjectInfo } from '../../../contract/index.ts';
import { scanSuggestions } from '../../../daemon/features/suggestions/scan.ts';
import { heldRepositories } from '../../../daemon/features/suggestions/suggestible.ts';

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
  /** A name that resolves to somewhere else NOW (a link swapped in after the folder was listed): path -> real path. */
  readonly links?: Readonly<Record<string, string>>;
  /** The disk each held folder says it is on, answered in order and then the last one again (default `d1`). */
  readonly devices?: Readonly<Record<string, readonly string[]>>;
  /** Folders whose listing says there are more names than were read. */
  readonly wide?: readonly string[];
  /** Folders whose listing never answers. */
  readonly hang?: readonly string[];
  /** A repository's `.git/config` text, by the repository's path. */
  readonly configs?: Readonly<Record<string, string>>;
}): FolderBrowser & {
  readonly opened: string[];
  readonly probed: string[];
  readonly signInBudgets: (WorkBudget | undefined)[];
  readonly listBudgets: (WorkBudget | undefined)[];
} {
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
  const probed: string[] = [];
  const signInBudgets: (WorkBudget | undefined)[] = [];
  const listBudgets: (WorkBudget | undefined)[] = [];
  const sequences = new Map(Object.entries(tree.devices ?? {}).map(([path, list]) => [path, [...list]]));
  const deviceOf = (path: string): string => {
    const list = sequences.get(path);
    if (list === undefined) return 'd1';
    return list.length > 1 ? list.shift()! : list[0]!;
  };
  return {
    opened,
    probed,
    signInBudgets,
    listBudgets,
    home: async () => HOME,
    holdsSignIn: async (path, budget) => {
      signInBudgets.push(budget);
      return (tree.signIn ?? []).includes(path);
    },
    leaf: async () => 'present',
    realPaths: async paths => [...paths],
    open: async (path, verdict) => {
      const real = tree.links?.[path] ?? path;
      if ((await verdict(real)) !== undefined) return { ok: false, reason: 'outside' };
      opened.push(real);
      const names = children.get(real) ?? new Set<string>();
      return {
        ok: true,
        folder: {
          real,
          entries: async (_limit, budget) => {
            listBudgets.push(budget);
            if (tree.hang?.includes(real)) return await new Promise<never>(() => undefined);
            return {
              entries: [...names].sort().map(name => ({
                name,
                kind: 'directory' as const,
                modified: '2026-12-14T00:00:00.000Z' as Instant,
              })),
              more: tree.wide?.includes(real) ?? false,
            };
          },
          lookup: async () => 'missing',
          readText: async rel => {
            const config = /^(.+)\/\.git\/config$/u.exec(rel)?.[1];
            if (config !== undefined) return tree.configs?.[`${real}/${config}`];
            const name = /^(.+)\/\.git$/u.exec(rel)?.[1];
            return name === undefined ? undefined : gitFiles.get(`${real}/${name}`);
          },
          hasGit: async name => repos.has(`${real}/${name}`) || gitFiles.has(`${real}/${name}`),
          device: async rel => {
            if (rel !== '') probed.push(`${real}/${rel}`);
            return deviceOf(rel === '' ? real : `${real}/${rel}`);
          },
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

describe('scanSuggestions: every repository a project holds is left out (the extra and inside ones too)', () => {
  /** The project `~/ws/app` with one extra repository and one repository found inside it, handed over as the daemon does. */
  const held = (extraPath: string): ReturnType<typeof heldRepositories> =>
    heldRepositories([
      {
        id: '00000000-0000-4000-8000-000000000001',
        name: 'app',
        path: `${HOME}/ws/app`,
        source: 'existing-folder',
        createdAt: '2026-12-14T00:00:00.000Z',
        git: { commonDirectory: `${HOME}/ws/app/.git` },
        repos: [{ path: 'inner' }],
        extraRepos: [{ path: extraPath, commonDirectory: `${extraPath}/.git`, addedAt: '2026-12-14T00:00:00.000Z' }],
      } as unknown as ProjectInfo,
    ]);

  test("an extra repository's own folder is not suggested", async () => {
    expect(view(await found({ repos: [`${HOME}/toolkit`] }, held(`${HOME}/toolkit`)))).toEqual([]);
  });

  test('a folder that holds only an extra repository is not suggested as a folder', async () => {
    expect(view(await found({ repos: [`${HOME}/libs/toolkit`] }, held(`${HOME}/libs/toolkit`)))).toEqual([]);
  });

  test('a linked checkout of an extra repository is not suggested', async () => {
    const result = await found(
      { repos: [`${HOME}/toolkit`], worktrees: { [`${HOME}/toolkit-wt`]: `${HOME}/toolkit` } },
      held(`${HOME}/toolkit`),
    );
    expect(view(result)).toEqual([]);
  });

  test('a linked checkout of a repository found inside a project is not suggested', async () => {
    const inner = `${HOME}/ws/app/inner`;
    expect(view(await found({ worktrees: { [`${HOME}/inner-wt`]: inner } }, held(`${HOME}/toolkit`)))).toEqual([]);
  });

  test('the other side: a repository beside an extra repository, and one nobody holds, are still offered', async () => {
    const result = await found({ repos: [`${HOME}/toolkit`, `${HOME}/other`] }, held(`${HOME}/toolkit`));
    expect(view(result)).toEqual([`repo ${HOME}/other 1`]);
  });
});

describe('heldRepositories', () => {
  test('lists each project folder, extra repository and inside repository with its git directory', () => {
    const list = heldRepositories([
      {
        path: '/w/app',
        git: { commonDirectory: '/w/app/.git' },
        repos: [{ path: 'inner' }],
        extraRepos: [{ path: '/x/t', commonDirectory: '/x/t/.git' }],
      } as unknown as ProjectInfo,
      { path: '/w/plain' } as unknown as ProjectInfo,
    ]);
    expect(list).toEqual([
      { path: '/w/app', commonDirectory: '/w/app/.git' },
      { path: '/x/t', commonDirectory: '/x/t/.git' },
      { path: '/w/app/inner', commonDirectory: '/w/app/inner/.git' },
      { path: '/w/plain' },
    ]);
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

  test('a repository is ranked by its remote: a remote is said as host/owner/name, never as written', async () => {
    const result = await found({
      repos: [`${HOME}/hosted`, `${HOME}/local`],
      configs: { [`${HOME}/hosted`]: '[remote "origin"]\n\turl = https://me:ghp_SECRET@github.com/o/hosted.git\n' },
    });
    expect(result.suggestions.map(s => [s.path, s.tier, s.remote])).toEqual([
      [`${HOME}/hosted`, 'remote', 'github.com/o/hosted'],
      [`${HOME}/local`, 'git', undefined],
    ]);
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });

  test('a folder of repositories is a remote one when any of them has a remote', async () => {
    const result = await found({
      repos: [`${HOME}/ws/a`, `${HOME}/ws/b`],
      configs: { [`${HOME}/ws/b`]: '[remote "origin"]\n\turl = git@github.com:o/b.git\n' },
    });
    expect(result.suggestions.map(s => [s.path, s.kind, s.tier])).toEqual([[`${HOME}/ws`, 'folder', 'remote']]);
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
    // The home and two of its children were inspected: breadth first, so nothing deep was reached.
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

describe('scanSuggestions: the walk never leaves the home (finding 1)', () => {
  test('a queued folder that is a link out of the home by the time it is opened is not read, and nothing from it is said', async () => {
    const tree = {
      plain: [`${HOME}/ws/shortcut`],
      repos: ['/srv/outside/secret-repo', `${HOME}/ws/real`],
      links: { [`${HOME}/ws/shortcut`]: '/srv/outside' },
    };
    const browser = treeBrowser(tree);
    const result = await scanSuggestions({ browser, projects: [] });
    expect(browser.opened).not.toContain('/srv/outside');
    expect(JSON.stringify(result)).not.toContain('/srv/outside');
    expect(view(result)).toEqual([`folder ${HOME}/ws 1`]);
  });

  test('a queued folder that now resolves to ANOTHER place inside the home is refused too: the real path must be the one named', async () => {
    const browser = treeBrowser({
      plain: [`${HOME}/ws/a`],
      repos: [`${HOME}/elsewhere/repo`],
      links: { [`${HOME}/ws/a`]: `${HOME}/elsewhere` },
    });
    await scanSuggestions({ browser, projects: [] });
    // `elsewhere` is found as itself (it is its own folder under the home); what is refused is reading it AS `ws/a`.
    expect(browser.opened.filter(path => path === `${HOME}/elsewhere`)).toHaveLength(1);
  });

  test('a queued folder whose held object is on another disk than the home is not listed', async () => {
    // Its parent saw `d1` for it; opened, the held folder says `d2` (a mount put over it since).
    const browser = treeBrowser({
      repos: [`${HOME}/ws/mnt/repo`, `${HOME}/ws/ok/repo`],
      devices: { [`${HOME}/ws/mnt`]: ['d1', 'd2'] },
    });
    const result = await scanSuggestions({ browser, projects: [] });
    expect(browser.opened).toContain(`${HOME}/ws/mnt`);
    expect(view(result)).toEqual([`folder ${HOME}/ws/ok 1`]);
  });
});

describe('scanSuggestions: one cap and one clock cover every folder it inspects (finding 3)', () => {
  test('every child probed is charged to the cap, not only the folders opened: a wide folder stops at the cap', async () => {
    const repos = Array.from({ length: 40 }, (_, n) => `${HOME}/r${String(n).padStart(2, '0')}`);
    const browser = treeBrowser({ repos });
    const result = await scanSuggestions({ browser, projects: [], maxFolders: 10 });
    expect(result.stoppedBy).toBe('folders');
    // The home open is one inspection, so at most nine children were probed.
    expect(browser.probed.length).toBeLessThanOrEqual(9);
    expect(browser.probed.length).toBeGreaterThan(0);
  });

  test('the clock reaches the privacy looks and the listing: both are handed a budget that goes false to true with it', async () => {
    let over = false;
    const browser = treeBrowser({ repos: [`${HOME}/ws/repo`] });
    await scanSuggestions({ browser, projects: [], expired: () => over });
    expect(browser.signInBudgets.length).toBeGreaterThan(0);
    expect(browser.listBudgets.length).toBeGreaterThan(0);
    for (const budget of [...browser.signInBudgets, ...browser.listBudgets]) {
      expect(budget).toBeDefined();
      over = false;
      expect(budget?.expired()).toBe(false);
      over = true;
      expect(budget?.expired()).toBe(true);
    }
  });

  test('a spent clock probes no more children: nothing is started after it', async () => {
    let asked = 0;
    const browser = treeBrowser({ repos: Array.from({ length: 40 }, (_, n) => `${HOME}/r${n}`) });
    // True from the fourth question on: the home is opened, then only part of a batch may be charged.
    const result = await scanSuggestions({ browser, projects: [], expired: () => ++asked > 3 });
    expect(result.stoppedBy).toBe('time');
    expect(browser.probed.length).toBeLessThan(40);
  });

  test('a listing that never answers is given up on past the deadline: the scan ends and says time', async () => {
    let gaveUp = false;
    const browser = treeBrowser({ repos: [`${HOME}/ws/repo`], hang: [HOME] });
    const result = await scanSuggestions({
      browser,
      projects: [],
      expired: () => gaveUp,
      within: work =>
        Promise.race([
          work,
          new Promise<undefined>(resolve =>
            setTimeout(() => {
              gaveUp = true;
              resolve(undefined);
            }, 20),
          ),
        ]),
    });
    expect(result.stoppedBy).toBe('time');
    expect(result.suggestions).toEqual([]);
  });
});

describe('scanSuggestions: what it could not see is said (finding 4)', () => {
  test('a folder with more names than were read says so, and keeps what it did read', async () => {
    const result = await found({ repos: [`${HOME}/a`, `${HOME}/b`], wide: [HOME] });
    expect(result.stoppedBy).toBe('names');
    expect(view(result)).toEqual([`repo ${HOME}/a 1`, `repo ${HOME}/b 1`]);
  });

  test('a scan with nothing found and a wide home still says why it stopped', async () => {
    const result = await found({ plain: [`${HOME}/empty`], wide: [HOME] });
    expect(result.suggestions).toEqual([]);
    expect(result.stoppedBy).toBe('names');
  });
});

describe('scanSuggestions: the candidate cache (finding 6)', () => {
  test('it keeps more candidates than one answer holds plus everything that can be put off, and says when it kept the first of more', async () => {
    const repos = Array.from({ length: 750 }, (_, n) => `${HOME}/r${String(n).padStart(3, '0')}`);
    const result = await found({ repos });
    expect(result.suggestions).toHaveLength(MAX_SUGGESTION_CANDIDATES);
    expect(MAX_SUGGESTION_CANDIDATES).toBeGreaterThan(MAX_SUGGESTIONS + MAX_DISMISSED_SUGGESTIONS - 1);
    expect(result.stoppedBy).toBe('suggestions');
  });
});

describe('scanSuggestions: the setup and the last batch are inside the deadline (round 2, finding 2)', () => {
  const giveUpSoon = <T>(work: Promise<T>): Promise<T | undefined> =>
    Promise.race([work, new Promise<undefined>(resolve => setTimeout(() => resolve(undefined), 20))]);

  test('a home that never answers ends the scan, saying time', async () => {
    const browser = { ...treeBrowser({ repos: [`${HOME}/a`] }), home: () => new Promise<string>(() => undefined) };
    const result = await scanSuggestions({ browser, projects: [], within: giveUpSoon });
    expect(result).toEqual({ suggestions: [], stoppedBy: 'time' });
  });

  test('a policy that never builds ends the scan, saying time', async () => {
    const base = treeBrowser({ repos: [`${HOME}/a`] });
    // The policy asks the browser for the home's real path first; a stuck answer there is the stuck policy setup.
    const browser = { ...base, realPaths: () => new Promise<string[]>(() => undefined) };
    const result = await scanSuggestions({ browser, projects: [], within: giveUpSoon, expired: () => false });
    expect(result.suggestions).toEqual([]);
    expect(result.stoppedBy).toBe('time');
  });

  test('a held folder whose device never answers ends the scan, saying time', async () => {
    const base = treeBrowser({ repos: [`${HOME}/a`] });
    let gaveUp = false;
    const browser: FolderBrowser = {
      ...base,
      open: async (path, verdict) => {
        const opened = await base.open(path, verdict);
        return opened.ok
          ? { ok: true, folder: { ...opened.folder, device: () => new Promise<string | undefined>(() => undefined) } }
          : opened;
      },
    };
    const result = await scanSuggestions({
      browser,
      projects: [],
      expired: () => gaveUp,
      within: work =>
        Promise.race([
          work,
          new Promise<undefined>(resolve =>
            setTimeout(() => {
              gaveUp = true;
              resolve(undefined);
            }, 20),
          ),
        ]),
    });
    expect(result.stoppedBy).toBe('time');
    expect(result.suggestions).toEqual([]);
  });

  test('a close that never returns does not hold the scan', async () => {
    const base = treeBrowser({ repos: [`${HOME}/a`] });
    const browser: FolderBrowser = {
      ...base,
      open: async (path, verdict) => {
        const opened = await base.open(path, verdict);
        return opened.ok
          ? { ok: true, folder: { ...opened.folder, close: () => new Promise<void>(() => undefined) } }
          : opened;
      },
    };
    const result = await scanSuggestions({ browser, projects: [], within: giveUpSoon });
    expect(view(result)).toEqual([`repo ${HOME}/a 1`]);
  });

  test('time that runs out during the LAST batch is said, even when the batch itself came back', async () => {
    let spent = false;
    const base = treeBrowser({ repos: [`${HOME}/a`, `${HOME}/b`] });
    const browser: FolderBrowser = {
      ...base,
      open: async (path, verdict) => {
        const opened = await base.open(path, verdict);
        if (!opened.ok) return opened;
        const folder = opened.folder;
        // The clock runs out while the children are probed, and no later step notices.
        return {
          ok: true,
          folder: {
            ...folder,
            hasGit: async (name: string) => {
              spent = true;
              return await folder.hasGit(name);
            },
          },
        };
      },
    };
    const result = await scanSuggestions({ browser, projects: [], expired: () => spent });
    expect(result.stoppedBy).toBe('time');
  });

  test('a suggestion carries every checkout it folded', async () => {
    const result = await found({
      repos: [`${HOME}/ws/a`, `${HOME}/ws/b`],
      worktrees: { [`${HOME}/ws/a-wt`]: `${HOME}/ws/a` },
    });
    expect(result.suggestions[0]?.checkouts).toEqual([`${HOME}/ws/a`, `${HOME}/ws/a-wt`, `${HOME}/ws/b`]);
  });
});

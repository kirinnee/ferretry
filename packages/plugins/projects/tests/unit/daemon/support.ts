import type { Instant } from '@ferretry/std';
import { PROJECTS_FORMAT, type ProjectInfo, type ProjectsFile } from '../../../contract/index.ts';
import { ProjectRegistry } from '../../../daemon/lib/registry.ts';
import type { ProjectFolders, RegistryStore } from '../../../daemon/lib/ports.ts';
import { ProjectJobs } from '../../../daemon/features/jobs/index.ts';
import type { FolderBrowser } from '../../../daemon/features/folders/port.ts';

/** A machine of folders in a map: what exists, what git says about it, and every call made. */
export interface FakeMachine extends ProjectFolders {
  readonly directories: Set<string>;
  /** root -> common directory, for the folders that are git work trees. */
  readonly repositories: Map<string, string>;
  readonly calls: string[];
}

export function fakeMachine(
  directories: readonly string[] = [],
  repositories: Record<string, string> = {},
  fenced: readonly string[] = [],
  {
    home = '/home/owner',
    notCheckouts = [] as readonly string[],
    /** The daemon's own temp folders. */
    temp = [] as readonly string[],
    /** root -> the remote address as written. */
    remotes = {} as Record<string, string>,
    /** A clone that fails with this sentence, as git's own would. */
    cloneFails = undefined as string | undefined,
    /** root -> what `git worktree repair` made of that repository's linked worktrees. */
    repairs = {} as Record<string, { repaired: number; left: number }>,
  } = {},
): FakeMachine {
  const dirs = new Set(directories);
  const repos = new Map(Object.entries(repositories));
  const calls: string[] = [];
  const machine: FakeMachine = {
    directories: dirs,
    repositories: repos,
    calls,
    isDirectory: async path => {
      calls.push(`isDirectory ${path}`);
      return dirs.has(path);
    },
    mayName: async path => {
      calls.push(`mayName ${path}`);
      return !fenced.some(inside => path === inside || path.startsWith(`${inside}/`));
    },
    canonical: async path => {
      calls.push(`canonical ${path}`);
      return path;
    },
    makeDirectory: async path => {
      calls.push(`mkdir ${path}`);
      if (dirs.has(path)) throw new Error('project folder could not be created');
      dirs.add(path);
    },
    gitInit: async path => {
      calls.push(`git init ${path}`);
      repos.set(path, `${path}/.git`);
    },
    gitClone: async (url, path, progress) => {
      calls.push(`git clone ${url} ${path}`);
      progress?.({ phase: 'receiving', percent: 50, message: 'Receiving objects' });
      if (cloneFails !== undefined) throw new Error(cloneFails);
      progress?.({ phase: 'checkout', percent: 100, message: 'Updating files' });
      dirs.add(path);
      repos.set(path, `${path}/.git`);
    },
    gitCloneInto: async (url, parent, name, verdict) => {
      const path = `${parent}/${name}`;
      if ((await verdict(parent)) || (await verdict(path))) throw new Error('folder refused');
      if (dirs.has(path)) throw new Error('destination exists');
      await machine.gitClone(url, path);
    },
    gitCommonDirectory: async root => repos.get(root),
    home: async () => home,
    tempRoots: async () => temp,
    gitRemote: async root => remotes[root],
    gitRootCommits: async () => undefined,
    isCheckout: async (root, common) => {
      calls.push(`isCheckout ${root}`);
      return repos.get(root) === common && !notCheckouts.includes(root);
    },
    repairWorktrees: async root => {
      calls.push(`repairWorktrees ${root}`);
      return repairs[root] ?? { repaired: 0, left: 0 };
    },
  };
  return machine;
}

/** The registry file in memory, with the same one-at-a-time update the kernel's state port gives. */
function memoryStore(initial: readonly ProjectInfo[] = []): RegistryStore & { file: ProjectsFile } {
  let chain: Promise<unknown> = Promise.resolve();
  const store = {
    file: { format: PROJECTS_FORMAT, projects: [...initial] } as ProjectsFile,
    read: async () => store.file.projects,
    tombstones: async () => store.file.tombstones ?? [],
    update: (change: (current: ProjectsFile) => ProjectsFile | Promise<ProjectsFile>) => {
      const run = chain.then(async () => {
        await Promise.resolve();
        store.file = await change(store.file);
      });
      chain = run.catch(() => undefined);
      return run;
    },
  };
  return store;
}

/** A registry over a fake machine and an in-memory file, with every announcement written down. */
export function registryOver(
  machine: FakeMachine = fakeMachine(),
  store = memoryStore(),
  hostOf?: (alias: string) => Promise<string | null>,
) {
  let counter = 0;
  const said: string[] = [];
  const changes: string[] = [];
  const registry = new ProjectRegistry({
    store,
    folders: machine,
    ...(hostOf === undefined ? {} : { hostOf }),
    clock: { now: () => '2026-11-07T09:00:00.000Z' as Instant },
    newId: () => `00000000-0000-4000-8000-${(++counter).toString(16).padStart(12, '0')}`,
    registered: id => said.push(`registered ${id}`),
    removed: id => void said.push(`removed ${id}`),
    accountsChanged: id => void said.push(`accounts ${id}`),
    changed: id => void changes.push(id),
  });
  return { registry, store, said, machine, changes };
}

/** A folder browser over `root` whose repositories are whatever `names()` says now (a clone adds one while a test runs). */
export const listingBrowser = (root: string, names: () => readonly string[]): FolderBrowser => ({
  home: async () => '/home/me',
  holdsSignIn: async () => false,
  leaf: async () => 'present',
  realPaths: async paths => [...paths],
  open: async (path, verdict) => {
    if ((await verdict(path)) !== undefined) return { ok: false, reason: 'refused' };
    return {
      ok: true,
      folder: {
        real: path,
        entries: async () => ({
          entries:
            path === root
              ? names().map(name => ({
                  name,
                  kind: 'directory' as const,
                  modified: '2026-11-19T00:00:00.000Z' as Instant,
                }))
              : [],
          more: false,
        }),
        lookup: async rel =>
          rel === '.git' && names().some(name => path === `${root}/${name}`) ? 'present' : 'missing',
        // Each repository has its own remote, named after its folder: checkouts of ONE remote are one repository.
        readText: async rel => {
          const name =
            rel === '.git/config'
              ? names().find(name => path === `${root}/${name}`)
              : /^(.+)\/\.git\/config$/u.exec(rel)?.[1];
          return name === undefined ? undefined : `[remote "origin"]\n\turl = https://github.com/o/${name}.git\n`;
        },
        hasGit: async name => names().includes(name),
        device: async () => 'd1',
        makeLeaf: async () => ({ kind: 'failed' }),
        close: async () => undefined,
      },
    };
  },
});

/** The clone jobs table over a clock the test holds: `now` moves only when the test says so. */
export function testJobs(start = '2026-12-12T09:00:00.000Z') {
  let at = Date.parse(start);
  let counter = 0;
  const jobs = new ProjectJobs({
    clock: { now: () => new Date(at).toISOString() as Instant },
    newId: () => `00000000-0000-4000-8000-${(++counter).toString(16).padStart(12, '0')}`,
  });
  return Object.assign(jobs, {
    advance: (ms: number) => {
      at += ms;
    },
  });
}

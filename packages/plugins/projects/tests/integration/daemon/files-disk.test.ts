/**
 * The project file index over the kernel's REAL `imports` root, real `git` and a temp disk (never a real home): a fake user
 * home holding a project. Linux only for the held-folder reach, as `folders-disk.test.ts`.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type CallContext, type KernelPorts, NO_HOSTED_PORT } from '@ferretry/kernel/contract';
import { DEFAULT_PROJECT_INDEX_LIMITS, ProjectFolderRefused } from '../../../daemon/features/files/build.ts';
import { ProjectFilesAnswerSchema, ProjectIndexSummarySchema } from '../../../contract/index.ts';
import type { ProjectRegistry } from '../../../daemon/lib/registry.ts';
import { kernelBrowser } from '../../../daemon/features/folders/adapter.ts';
import { ProjectIndexCache } from '../../../daemon/features/files/cache.ts';
import { filesRoutes } from '../../../daemon/features/files/index.ts';
import { NAMES_AT_ONCE } from '../../../daemon/features/files/listing.ts';
import { placeOf } from '../../../daemon/features/files/pins.ts';
import { FilesRefresh } from '../../../daemon/features/files/refresh.ts';
import { cleanUp, git, put, world } from './files-support.ts';

afterEach(cleanUp);

const paths = (files: readonly { readonly path: string }[]): string[] => files.map(file => file.path);
const skip = (summary: { readonly skipped: readonly { reason: string; count: number }[] }, reason: string) =>
  summary.skipped.find(row => row.reason === reason)?.count ?? 0;

describe('a project that is a Git repository', () => {
  test('takes Git’s whole list at any depth: nested .gitignore, info/exclude and the owner’s global ignore all apply', async () => {
    const w = await world();
    await put(w.user, { '.config/git/ignore': 'global-ignored.txt\n' });
    git(w.project, w.user, 'init', '-q');
    await put(w.project, {
      '.gitignore': 'root-ignored.txt\n',
      'README.md': '# x',
      'root-ignored.txt': '',
      'global-ignored.txt': '',
      'excluded-by-info.txt': '',
      'sub/.gitignore': 'inner-ignored.txt\n',
      'sub/inner-ignored.txt': '',
      'sub/kept.ts': '',
      '.prettierrc': '{}',
      // six folders deep: a depth-5 cut would drop it, and Git's list does not.
      'a/b/c/d/e/f/deep.ts': '',
    });
    await put(w.project, { '.git/info/exclude': 'excluded-by-info.txt\n' });

    const index = await w.build();

    expect(paths(index.files)).toEqual([
      '.gitignore',
      '.prettierrc',
      'README.md',
      'sub/.gitignore',
      'sub/kept.ts',
      'a/b/c/d/e/f/deep.ts',
    ]);
    expect(index.summary.coverage).toBe('complete');
    expect(ProjectIndexSummarySchema.safeParse(index.summary).success).toBe(true);
  });

  test('drops secret-looking names and noisy build roots, counted; a tracked file deleted from disk is not listed', async () => {
    const w = await world();
    git(w.project, w.user, 'init', '-q');
    await put(w.project, {
      'a.ts': '',
      '.env': 'TOKEN=x',
      'deploy/prod.pem': 'key',
      'server.key': 'key',
      'dist/out.js': '',
      'gone.ts': '',
    });
    git(w.project, w.user, 'add', '-A');
    await rm(join(w.project, 'gone.ts'));

    const index = await w.build();

    expect(paths(index.files)).toEqual(['a.ts']);
    expect(skip(index.summary, 'denied')).toBe(3);
    expect(skip(index.summary, 'excluded')).toBe(1);
    expect(skip(index.summary, 'unsupported')).toBe(1);
    expect(JSON.stringify(index)).not.toContain('TOKEN');
  });

  test('indexes a nested repository with its own ignore rules, and names a linked worktree without entering it', async () => {
    const w = await world();
    git(w.project, w.user, 'init', '-q', '-b', 'main');
    await put(w.project, { 'top.ts': '' });
    git(w.project, w.user, 'add', '-A');
    git(w.project, w.user, 'commit', '-q', '-m', 'one');
    // an untracked nested repository with its own .gitignore and a secret name
    await mkdir(join(w.project, 'libs', 'inner'), { recursive: true });
    git(join(w.project, 'libs', 'inner'), w.user, 'init', '-q');
    await put(join(w.project, 'libs', 'inner'), {
      '.gitignore': 'private-notes.txt\n',
      'src/lib.ts': '',
      'private-notes.txt': '',
      '.env': 'S=1',
    });
    // a linked worktree of the project itself: one more copy of every file, not entered
    git(w.project, w.user, 'worktree', 'add', '-q', '.worktrees/feature', '-b', 'feature');

    const index = await w.build();

    expect(paths(index.files)).toEqual(['top.ts', 'libs/inner/.gitignore', 'libs/inner/src/lib.ts']);
    expect(index.summary.nestedWorktrees).toEqual(['.worktrees/feature']);
    expect(skip(index.summary, 'excluded')).toBeGreaterThanOrEqual(1);
    expect(skip(index.summary, 'denied')).toBe(1);
    expect(paths(index.files).some(path => path.includes('private-notes') || path.includes('.worktrees'))).toBe(false);
  });

  test('does not fall back to a raw walk when Git cannot answer: the list is empty and partial, with a reason', async () => {
    const w = await world(undefined, {
      git: {
        isInsideWorkTree: async () => true,
        listFiles: async () => {
          throw new Error('git ls-files failed: dubious ownership');
        },
      },
    });
    await put(w.project, { 'ignored-by-git-but-on-disk.txt': '', '.gitignore': 'ignored-by-git-but-on-disk.txt\n' });

    const index = await w.build();

    expect(index.files).toEqual([]);
    expect(index.summary.coverage).toBe('partial');
    expect(skip(index.summary, 'unreadable')).toBe(1);
  });

  test('a repository Git will not even name is a partial, empty answer — never walked', async () => {
    const w = await world(undefined, {
      git: {
        isInsideWorkTree: async () => {
          throw new Error('git rev-parse failed: dubious ownership');
        },
        listFiles: async () => ({ paths: [], truncated: false }),
      },
    });
    await put(w.project, { 'a.ts': '' });

    const index = await w.build();

    expect(index.files).toEqual([]);
    expect(index.summary.coverage).toBe('partial');
  });
});

describe('a project that is not a repository', () => {
  test('walks five folders deep, indexes whole every repository it finds, and skips hidden, noisy and secret names', async () => {
    const w = await world();
    await put(w.project, {
      'notes.txt': '',
      'docs/guide.md': '',
      '.hidden/secret-place.md': '',
      'node_modules/dep/index.js': '',
      '.env': 'S=1',
      'keys/server.pem': '',
      // five folders deep is opened; six is not
      'a/b/c/d/e/five.txt': '',
      'a/b/c/d/e/f/six.txt': '',
    });
    // a repository inside, with a file far below it and an ignored one
    await put(w.project, { 'app/.gitignore': 'out.log\n', 'app/src/x/y/z/w/v/u/deep.ts': '', 'app/out.log': '' });
    git(join(w.project, 'app'), w.user, 'init', '-q');

    const index = await w.build();

    expect(paths(index.files)).toEqual([
      'notes.txt',
      'app/.gitignore',
      'docs/guide.md',
      'a/b/c/d/e/five.txt',
      'app/src/x/y/z/w/v/u/deep.ts',
    ]);
    expect(skip(index.summary, 'denied')).toBe(2);
    // hidden folder, node_modules, and the folder past depth five
    expect(skip(index.summary, 'excluded')).toBe(3);
    expect(index.summary.coverage).toBe('complete');
  });

  test('never follows a link, never names one, and a `.git` file (a linked worktree) is named and not entered', async () => {
    const w = await world();
    await put(w.parent, { 'outside/stolen.txt': '' });
    await put(w.user, { '.ssh/config': '' });
    await put(w.project, { 'ok.txt': '', 'wt/file.txt': '' });
    await symlink(join(w.parent, 'outside'), join(w.project, 'linked-out'));
    await symlink(join(w.user, '.ssh'), join(w.project, 'to-ssh'));
    await writeFile(join(w.project, 'wt', '.git'), 'gitdir: /elsewhere');

    const index = await w.build();

    expect(paths(index.files)).toEqual(['ok.txt']);
    expect(index.summary.nestedWorktrees).toEqual(['wt']);
    expect(skip(index.summary, 'unsupported')).toBe(2);
    expect(JSON.stringify(index)).not.toContain('stolen');
  });
});

describe('the bounds', () => {
  test('keep shallow files first at the file cap, count what was cut, and name where the files are', async () => {
    const w = await world({ ...DEFAULT_PROJECT_INDEX_LIMITS, maxFiles: 4 });
    git(w.project, w.user, 'init', '-q');
    await put(w.project, {
      'README.md': '',
      'a.ts': '',
      'big/one/two/x.ts': '',
      'big/y.ts': '',
      'big/z.ts': '',
      'small/q.ts': '',
    });

    const index = await w.build();

    expect(paths(index.files)).toEqual(['README.md', 'a.ts', 'big/y.ts', 'big/z.ts']);
    expect(index.summary.coverage).toBe('partial');
    expect(skip(index.summary, 'truncated')).toBe(2);
    expect(index.summary.biggestFolders).toEqual([{ folder: 'big', files: 2 }]);
    expect(index.summary.indexed).toBe(4);
  });

  test('a spent time budget answers an empty partial index and names the bound, without walking', async () => {
    const w = await world({ ...DEFAULT_PROJECT_INDEX_LIMITS, budgetMs: 0 });
    await put(w.project, { 'a.txt': '', 'b/c.txt': '' });

    const index = await w.build();

    expect(index.files).toEqual([]);
    expect(index.summary.coverage).toBe('partial');
    expect(skip(index.summary, 'truncated')).toBeGreaterThanOrEqual(1);
  });

  test('stop opening folders at the folder cap and say so', async () => {
    const w = await world({ ...DEFAULT_PROJECT_INDEX_LIMITS, maxFolders: 2 });
    await put(w.project, { 'a/1.txt': '', 'b/2.txt': '', 'c/3.txt': '' });

    const index = await w.build();

    expect(index.summary.coverage).toBe('partial');
    expect(skip(index.summary, 'truncated')).toBeGreaterThanOrEqual(1);
    expect(index.files.length).toBeLessThan(3);
  });
});

describe('the project folder itself', () => {
  test('is refused when it is private, holds a sign-in file, is a link, or is not there', async () => {
    const w = await world();
    await put(w.user, { '.ssh/config': '', 'vault/auth.json': '{}', 'vault/notes.txt': '' });
    await symlink(w.project, join(w.user, 'alias'));
    const refusals = async (path: string) => {
      try {
        await w.build(path);
      } catch (error) {
        return error instanceof ProjectFolderRefused ? error.reason : 'other';
      }
      return 'built';
    };

    expect(await refusals(join(w.user, '.ssh'))).toBe('private');
    expect(await refusals(join(w.user, 'vault'))).toBe('private');
    expect(await refusals(join(w.user, 'alias'))).toBe('unavailable');
    expect(await refusals(join(w.user, 'missing'))).toBe('unavailable');
    expect(await refusals(w.project)).toBe('built');
  });
});

describe('the project folder is the registered place, not wherever its spelling reaches', () => {
  test('a link in an ANCESTOR is refused: the leaf alone looks like a plain folder', async () => {
    const w = await world();
    await put(w.user, { 'other/work/a.txt': '' });
    await symlink(join(w.user, 'other'), join(w.user, 'link'));

    let reason: unknown;
    try {
      await w.build(join(w.user, 'link', 'work'));
    } catch (error) {
      reason = error instanceof ProjectFolderRefused ? error.reason : error;
    }

    expect(reason).toBe('unavailable');
  });

  test('what a cached index is checked against: a registered path that became (or sits under) a link is no longer itself', async () => {
    const w = await world();
    const place = placeOf(kernelBrowser(w.kernel));
    const itself = async (path: string) => (await place.resolve(path)) === path.replace(/(?<=.)\/+$/u, '');
    await put(w.user, { 'other/work/a.txt': '' });
    await symlink(join(w.user, 'other'), join(w.user, 'link'));

    expect(await itself(w.project)).toBe(true);
    expect(await itself(`${w.project}/`)).toBe(true);
    expect(await itself(join(w.user, 'link', 'work'))).toBe(false);
    expect(await itself(join(w.user, 'missing'))).toBe(false);
    expect(await place.home()).toBe(w.user);
  });

  test('a ferret idle in a REAL symlink alias of project beta (the link sits inside alpha) refreshes beta and leaves alpha alone', async () => {
    const w = await world();
    const alpha = join(w.user, 'alpha');
    const beta = join(w.user, 'beta');
    await put(w.user, { 'alpha/a.txt': '', 'beta/b.txt': '' });
    await symlink(beta, join(alpha, 'link'));
    const cache = new ProjectIndexCache(
      async path => ({ files: [], summary: (await w.build(path)).summary }),
      () => Date.now(),
    );
    const refresh = new FilesRefresh(cache, {
      projects: async () => [
        { id: 'alpha', path: alpha },
        { id: 'beta', path: beta },
      ],
      folderOf: async () => join(alpha, 'link'),
      resolve: path => placeOf(kernelBrowser(w.kernel)).resolve(path),
    });
    for (const [id, path] of [
      ['alpha', alpha],
      ['beta', beta],
    ] as const)
      await cache.read(id, path);

    await refresh.ferretChanged({ ferret: 'f', state: 'idle' });

    expect((await cache.read('alpha', alpha)).rebuilding).toBe(false);
    expect((await cache.read('beta', beta)).rebuilding).toBe(true);
  });
});

describe('a descendant folder is judged by the shared folder policy', () => {
  test('a folder holding a sign-in file is not listed, in the plain walk', async () => {
    const w = await world();
    await put(w.project, { 'ok.txt': '', 'vault/auth.json': '{}', 'vault/notes.txt': '' });

    const index = await w.build();

    expect(paths(index.files)).toEqual(['ok.txt']);
    expect(skip(index.summary, 'denied')).toBeGreaterThanOrEqual(1);
  });

  test('a folder holding a sign-in file is not listed, in a Git repository either', async () => {
    const w = await world();
    git(w.project, w.user, 'init', '-q');
    await put(w.project, { 'ok.txt': '', 'vault/auth.json': '{}', 'vault/notes.txt': '', 'vault/sub/more.txt': '' });

    const index = await w.build();

    expect(paths(index.files)).toEqual(['ok.txt']);
    expect(skip(index.summary, 'denied')).toBeGreaterThanOrEqual(2);
  });

  test('a sign-in file that Git ignores, or that is only a link or a pipe, closes its folder all the same', async () => {
    const w = await world();
    git(w.project, w.user, 'init', '-q');
    await put(w.project, {
      '.gitignore': 'ID_RSA\n',
      'ok/a.txt': '',
      'ignored/ID_RSA': 'x',
      'ignored/notes.txt': '',
      'linked/notes.txt': '',
    });
    await symlink('/nowhere', join(w.project, 'linked', 'auth.json'));
    // A pipe is not named by a listing, so its folder is asked by name; one that is no marker closes nothing.
    await put(w.project, { 'piped/notes.txt': '', 'pipes/kept.txt': '' });
    expect(
      Bun.spawnSync(['mkfifo', join(w.project, 'piped', 'id_rsa'), join(w.project, 'pipes', 'other')]).exitCode,
    ).toBe(0);

    const index = await w.build();

    expect(paths(index.files)).toEqual(['.gitignore', 'ok/a.txt', 'pipes/kept.txt']);
  });

  test('a folder with more names than one look reads is left out and said, or private when a known marker is in it', async () => {
    const w = await world();
    git(w.project, w.user, 'init', '-q');
    const many = Object.fromEntries(Array.from({ length: 5_001 }, (_, at) => [`f${at}.txt`, '']));
    for (const folder of ['wide', 'vault'])
      await put(w.project, Object.fromEntries(Object.keys(many).map(name => [`${folder}/${name}`, ''])));
    await put(w.project, { 'ok/a.txt': '', 'vault/id_rsa': 'x' });

    const index = await w.build();

    expect(paths(index.files)).toEqual(['ok/a.txt']);
    expect(skip(index.summary, 'truncated')).toBe(5_001);
    // The marker itself is a secret name; everything beside it is under a private folder.
    expect(skip(index.summary, 'denied')).toBe(5_002);
  });
});

describe('a project of many repositories', () => {
  test('is indexed whole: every file of every repository, none cut short', async () => {
    const w = await world();
    for (let repo = 0; repo < 12; repo++) {
      const at = join(w.project, repo % 3 === 0 ? 'group' : '', `repo-${repo}`);
      await put(
        at,
        Object.fromEntries(Array.from({ length: 300 }, (_, file) => [`src/d${file % 60}/f${file}.ts`, ''])),
      );
      git(at, w.user, 'init', '-q');
    }

    const index = await w.build();

    expect(index.summary.indexed).toBe(3_600);
    expect(index.summary.coverage).toBe('complete');
    expect(index.late).toBeUndefined();
  });
});

describe('one candidate budget covers the whole project', () => {
  test('nested repositories share what the project folder left, instead of each getting a fresh budget', async () => {
    const w = await world({ ...DEFAULT_PROJECT_INDEX_LIMITS, maxCandidates: 5 });
    git(w.project, w.user, 'init', '-q');
    await put(w.project, { 'top.ts': '' });
    for (const name of ['a', 'b']) {
      await put(join(w.project, 'libs', name), { '1.ts': '', '2.ts': '', '3.ts': '' });
      git(join(w.project, 'libs', name), w.user, 'init', '-q');
    }

    const index = await w.build();

    // top.ts and the two `libs/<x>/` entries are three candidates; two are left for everything inside them.
    expect(index.files.length).toBeLessThanOrEqual(3);
    expect(index.summary.coverage).toBe('partial');
    expect(skip(index.summary, 'truncated')).toBeGreaterThanOrEqual(1);
  });
});

describe('a project that is the home folder itself (P17): dotfiles on a real disk', () => {
  const HOME_FILES = {
    '.bash_history': 'ls',
    '.secrets': 'T=1',
    '.okta_aws_login_config': 'x',
    '.git-credentials': 'https://u:p@h',
    '.profile': 'export A=1',
    '.gitignore': 'x',
    'notes.md': '# n',
    'credentials.csv': 'a,b',
  };

  test('the plain walk never holds a private name; ordinary dotfiles are held (the route hides them until asked)', async () => {
    const w = await world();
    await put(w.project, HOME_FILES);

    const index = await w.build();

    expect(paths(index.files).sort()).toEqual(['.gitignore', '.profile', 'notes.md']);
    expect(JSON.stringify(index)).not.toContain('history');
    expect(skip(index.summary, 'denied')).toBe(5);
  });

  test('a Git list drops them too', async () => {
    const w = await world();
    git(w.project, w.user, 'init', '-q');
    await put(w.project, HOME_FILES);
    git(w.project, w.user, 'add', '-A', '-f');

    const index = await w.build();

    expect(paths(index.files).sort()).toEqual(['.gitignore', '.profile', 'notes.md']);
  });
});

describe('the build the daemon itself makes', () => {
  test('answers the names of the disk, the private ones left out, and gives the daemon its turn while it judges them', async () => {
    const w = await world();
    const many = Object.fromEntries(
      Array.from({ length: NAMES_AT_ONCE + 1 }, (_, at) => [`src/f${String(at)}.ts`, '']),
    );
    await put(w.project, { ...many, 'top.md': '', '.hidden': '' });
    const id = crypto.randomUUID();
    const project = { id, path: w.project };
    const registry = { find: async () => project, list: async () => [project] } as unknown as ProjectRegistry;
    let turns = 0;
    const kernel = {
      ...w.kernel,
      hosted: NO_HOSTED_PORT,
      clock: {
        nowMs: () => Date.now(),
        after: (delay: number, fn: () => void) => {
          if (Number(delay) === 0) turns += 1;
          const timer = setTimeout(fn, Number(delay));
          return () => clearTimeout(timer);
        },
      },
    } as unknown as Pick<KernelPorts, 'roots' | 'paths' | 'spawn' | 'clock' | 'hosted' | 'log'>;
    const { routes } = filesRoutes(kernel, registry);
    const ask = async (query: Readonly<Record<string, string>>) => {
      const response = await routes['GET /v1/projects/:id/files']({
        request: {
          query: new Map(Object.entries(query).map(([name, value]) => [name, [value]])),
          text: async () => '',
        },
        params: new Map([['id', id]]),
        credential: { tokenClass: 'admin' },
        actor: 'owner',
      } as unknown as CallContext);
      return ProjectFilesAnswerSchema.parse(JSON.parse(String(response.body)));
    };

    expect(paths((await ask({ q: 'top' })).files)).toEqual(['top.md']);
    expect((await ask({})).total).toBe(NAMES_AT_ONCE + 2);
    expect(turns).toBeGreaterThanOrEqual(1);
  }, 120_000);
});

import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { MAX_CHECKOUT_PATHS, MAX_PROJECT_REPOS } from '../../../contract/index.ts';
import type { FolderBrowser, HeldFolder } from '../../../daemon/features/folders/port.ts';
import { describeRemoteVia, parseGitRemote } from '../../../daemon/features/repos/remote.ts';
import { MAX_SCAN_FOLDERS, scanRepos } from '../../../daemon/features/repos/scan.ts';
import { hostnameOfSshConfig, onceEach, sshHostOf } from '../../../daemon/features/repos/ssh-alias.ts';

const AT = '2026-12-12T00:00:00.000Z' as Instant;
const HOME = '/home/me';
const P = `${HOME}/lantern`;

/** What a checkout holds: its `origin` URL, or the `gitdir:` line a linked work tree keeps in its `.git` file. */
type Checkout = { readonly origin?: string; readonly gitFile?: string };

/** A project folder as `folder -> child names`, where every name in `checkouts` is a repository (by absolute path). */
function world(tree: Record<string, readonly string[]>, checkouts: Record<string, Checkout>): FolderBrowser {
  return {
    home: async () => HOME,
    holdsSignIn: async () => false,
    leaf: async path => (path in tree ? 'present' : 'missing'),
    realPaths: async paths => paths.filter(path => path in tree),
    open: async (path, verdict) => {
      if (!(path in tree)) return { ok: false, reason: 'refused' };
      const judged = await verdict(path);
      if (judged !== undefined) return { ok: false, reason: judged };
      const folder: HeldFolder = {
        real: path,
        entries: async limit => ({
          entries: (tree[path] ?? []).slice(0, limit).map(name => ({ name, kind: 'directory' as const, modified: AT })),
          more: (tree[path] ?? []).length > limit,
        }),
        lookup: async name => ((name === '.git' ? path : `${path}/${name}`) in checkouts ? 'present' : 'missing'),
        readText: async rel => {
          const inside = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
          const leaf = rel.slice(rel.lastIndexOf('/') + 1);
          if (rel === '.git/config') return configOf(checkouts[path]);
          if (rel === '.git') return checkouts[path]?.gitFile;
          if (leaf === 'config' && inside.endsWith('/.git'))
            return configOf(checkouts[`${path}/${inside.slice(0, -'/.git'.length)}`]);
          if (leaf === '.git') return checkouts[`${path}/${inside}`]?.gitFile;
          return undefined;
        },
        hasGit: async name => `${path}/${name}` in checkouts,
        device: async () => 'd1',
        makeLeaf: async () => ({ kind: 'failed' }),
        close: async () => undefined,
      };
      return { ok: true, folder };
    },
  };
}
const configOf = (checkout: Checkout | undefined): string | undefined =>
  checkout?.origin === undefined ? undefined : `[remote "origin"]\n\turl = ${checkout.origin}\n`;

/** A folder that holds `names`, each of them a checkout. */
const flat = (names: readonly string[], origin: (name: string) => string | undefined) => {
  const tree: Record<string, readonly string[]> = { [P]: names };
  const checkouts: Record<string, Checkout> = {};
  for (const name of names) {
    tree[`${P}/${name}`] = [];
    const url = origin(name);
    checkouts[`${P}/${name}`] = url === undefined ? {} : { origin: url };
  }
  return { tree, checkouts };
};

const NICKNAMES: Record<string, string> = { 'github-acorn': 'github.com', 'github-durian': 'github.com' };
const hostOf = async (alias: string) => NICKNAMES[alias] ?? null;

describe('a nickname host reads as GitHub', () => {
  test('every SSH spelling carries its nickname; a plain https remote does not', () => {
    expect(parseGitRemote('github-acorn:AcmeHarbor/lantern.zinc.git')).toEqual({
      host: 'github-acorn',
      repo: 'AcmeHarbor/lantern.zinc',
      ssh: true,
    });
    expect(parseGitRemote('git@github-acorn:AcmeHarbor/lantern.zinc.git')?.host).toBe('github-acorn');
    expect(parseGitRemote('ssh://git@github-durian/ProtoDurian/app')).toEqual({
      host: 'github-durian',
      repo: 'ProtoDurian/app',
      ssh: true,
    });
    expect(parseGitRemote('ssh://git@github-durian:2222/ProtoDurian/app')?.host).toBe('github-durian');
    expect(parseGitRemote('https://github.com/o/r')?.ssh).toBe(false);
  });
  test('the nickname keeps its spelling and explicit port, so a git rewrite can match the remote as written', async () => {
    const github = async (alias: string) => (alias === 'github-work' ? 'github.com' : null);
    expect(await describeRemoteVia('GitHub-Work:acme/app.git', github)).toEqual({
      remote: 'https://github.com/acme/app',
      provider: 'github',
      via: 'GitHub-Work',
    });
    expect(await describeRemoteVia('ssh://github-work:22/acme/app.git', github)).toEqual({
      remote: 'https://github.com/acme/app',
      provider: 'github',
      via: 'github-work',
      viaPort: 22,
    });
    expect(await describeRemoteVia('ssh://git@GitHub-Work:2222/acme/app', github)).toEqual({
      remote: 'https://github.com/acme/app',
      provider: 'github',
      via: 'GitHub-Work',
      viaPort: 2222,
    });
  });
  test('a nickname that ssh resolves to github.com is GitHub; one it cannot resolve, or that is elsewhere, is left as written', async () => {
    expect(await describeRemoteVia('git@github-acorn:AcmeHarbor/lantern.git', hostOf)).toEqual({
      remote: 'https://github.com/AcmeHarbor/lantern',
      provider: 'github',
      via: 'github-acorn',
    });
    expect(await describeRemoteVia('ssh://git@github-durian/ProtoDurian/app', hostOf)).toEqual({
      remote: 'https://github.com/ProtoDurian/app',
      provider: 'github',
      via: 'github-durian',
    });
    expect(await describeRemoteVia('git@work-git:team/app.git', async () => 'git.example.com')).toEqual({
      remote: 'https://work-git/team/app',
    });
    expect(await describeRemoteVia('git@mystery:team/app.git', async () => null)).toEqual({
      remote: 'https://mystery/team/app',
    });
  });
  test('an https remote and a real github.com host never ask ssh', async () => {
    const asked: string[] = [];
    const spy = async (alias: string) => {
      asked.push(alias);
      return null;
    };
    await describeRemoteVia('https://github.com/o/r', spy);
    await describeRemoteVia('git@github.com:o/r.git', spy);
    await describeRemoteVia('https://git.example.com/o/r', spy);
    expect(asked).toEqual([]);
  });
  test('ssh -G output: the hostname line, whatever its case; nothing when there is none', () => {
    expect(hostnameOfSshConfig('user git\nhostname github.com\nport 22\n')).toBe('github.com');
    expect(hostnameOfSshConfig('HostName GitHub.com\n')).toBe('github.com');
    expect(hostnameOfSshConfig('user git\nport 22\n')).toBeNull();
    expect(hostnameOfSshConfig('hostname \n')).toBeNull();
  });
  test('ssh is run as `ssh -G <nickname>` only, a failure or a throw answers null, and each nickname is asked once', async () => {
    const calls: (readonly string[])[] = [];
    const spawn = {
      run: async (program: string, args: readonly string[]) => {
        calls.push([program, ...args]);
        if (args[1] === 'broken') throw new Error('no ssh here');
        return { exitCode: args[1] === 'failing' ? 255 : 0, stdout: 'hostname github.com\n', stderr: '' };
      },
    } as unknown as Parameters<typeof sshHostOf>[0];
    const once = onceEach(sshHostOf(spawn));
    expect(await Promise.all([once('github-acorn'), once('github-acorn'), once('github-acorn')])).toEqual([
      'github.com',
      'github.com',
      'github.com',
    ]);
    expect(await once('failing')).toBeNull();
    expect(await once('broken')).toBeNull();
    expect(calls).toEqual([
      ['ssh', '-G', 'github-acorn'],
      ['ssh', '-G', 'failing'],
      ['ssh', '-G', 'broken'],
    ]);
  });
});

describe('checkouts of one repository are one repository', () => {
  test('a fixture shaped like lantern: 4 repos in 9 checkouts, nicknames read as GitHub', async () => {
    const origins: Record<string, string> = {
      zinc: 'git@github-acorn:AcmeHarbor/lantern.zinc.git',
      'zinc-2': 'git@github-acorn:AcmeHarbor/lantern.zinc.git',
      'zinc-3': 'https://github.com/acmeharbor/LANTERN.zinc',
      helium: 'git@github-acorn:AcmeHarbor/lantern.helium.git',
      'helium-2': 'git@github-acorn:AcmeHarbor/lantern.helium.git',
      tin: 'git@github-acorn:AcmeHarbor/lantern.tin.git',
      'tin-2': 'git@github-acorn:AcmeHarbor/lantern.tin.git',
      'tin-3': 'git@github-acorn:AcmeHarbor/lantern.tin.git',
      durian: 'ssh://git@github-durian/ProtoDurian/app',
    };
    const { tree, checkouts } = flat(Object.keys(origins), name => origins[name]);
    const found = await scanRepos(P, { browser: world(tree, checkouts), hostOf });
    expect(found.truncated).toBe(false);
    expect(found.truncatedBy).toBeUndefined();
    expect(found.repos).toEqual([
      { path: 'durian', remote: 'https://github.com/ProtoDurian/app', provider: 'github', via: 'github-durian' },
      {
        path: 'helium',
        remote: 'https://github.com/AcmeHarbor/lantern.helium',
        provider: 'github',
        via: 'github-acorn',
        checkouts: 2,
        checkoutPaths: ['helium', 'helium-2'],
      },
      {
        path: 'tin',
        remote: 'https://github.com/AcmeHarbor/lantern.tin',
        provider: 'github',
        via: 'github-acorn',
        checkouts: 3,
        checkoutPaths: ['tin', 'tin-2', 'tin-3'],
      },
      {
        path: 'zinc',
        remote: 'https://github.com/AcmeHarbor/lantern.zinc',
        provider: 'github',
        via: 'github-acorn',
        checkouts: 3,
        checkoutPaths: ['zinc', 'zinc-2', 'zinc-3'],
      },
    ]);
    expect(found.checkoutPaths).toHaveLength(9);
  });
  test('without a nickname lookup a nickname stays a host of its own: nothing is guessed', async () => {
    const { tree, checkouts } = flat(['a', 'b'], () => 'git@github-acorn:AcmeHarbor/x.git');
    const found = await scanRepos(P, { browser: world(tree, checkouts) });
    expect(found.repos).toEqual([
      { path: 'a', remote: 'https://github-acorn/AcmeHarbor/x', checkouts: 2, checkoutPaths: ['a', 'b'] },
    ]);
  });
  test('a group shows the remote of its first checkout by path, even when the disk lists a later one first', async () => {
    // The disk lists `zinc-2` (plain https) before `zinc` (a nickname), so zinc-2 is taken in first. The listed spelling is still zinc's.
    const origins: Record<string, string> = {
      zinc: 'git@github-acorn:AcmeHarbor/lantern.zinc.git',
      'zinc-2': 'https://github.com/acmeharbor/lantern.zinc',
      'zinc-3': 'git@github-acorn:AcmeHarbor/lantern.zinc.git',
    };
    const { tree, checkouts } = flat(['zinc-2', 'zinc', 'zinc-3'], name => origins[name]);
    const found = await scanRepos(P, {
      browser: world(tree, checkouts),
      hostOf: async alias => NICKNAMES[alias] ?? null,
    });
    expect(found.repos).toEqual([
      {
        path: 'zinc',
        remote: 'https://github.com/AcmeHarbor/lantern.zinc',
        provider: 'github',
        via: 'github-acorn',
        checkouts: 3,
        checkoutPaths: ['zinc', 'zinc-2', 'zinc-3'],
      },
    ]);
  });
  test('each nickname is asked about once for the whole scan, however many checkouts use it', async () => {
    const asked: string[] = [];
    const { tree, checkouts } = flat(['a', 'b', 'c', 'd'], name => `git@github-acorn:AcmeHarbor/${name}.git`);
    await scanRepos(P, {
      browser: world(tree, checkouts),
      hostOf: async alias => {
        asked.push(alias);
        return 'github.com';
      },
    });
    expect(asked).toEqual(['github-acorn']);
  });
  test('95 checkouts of 16 repositories are not cut at 50 or at 500: the cap counts repositories', async () => {
    const names = Array.from({ length: 95 }, (_, n) => `c${String(n).padStart(2, '0')}`);
    const { tree, checkouts } = flat(names, name => `git@github.com:o/repo${Number(name.slice(1)) % 16}.git`);
    const found = await scanRepos(P, { browser: world(tree, checkouts) });
    expect(found.repos).toHaveLength(16);
    expect(found.repos.reduce((sum, repo) => sum + (repo.checkouts ?? 1), 0)).toBe(95);
    expect(found.checkoutPaths).toHaveLength(95);
    expect(found.truncated).toBe(false);
  });
  test('every checkout of a repository is listed on its row, so a ferret in the second clone is known as that repository’s', async () => {
    const names = Array.from({ length: 95 }, (_, n) => `c${String(n).padStart(2, '0')}`);
    const { tree, checkouts } = flat(names, name => `git@github.com:o/repo${Number(name.slice(1)) % 16}.git`);
    const found = await scanRepos(P, { browser: world(tree, checkouts) });
    expect(found.repos.reduce((sum, repo) => sum + (repo.checkoutPaths?.length ?? 1), 0)).toBe(95);
    expect(found.repos.every(repo => repo.checkoutPaths?.[0] === repo.path)).toBe(true);
    expect(found.repos.flatMap(repo => repo.checkoutPaths ?? [repo.path]).sort()).toEqual(names);
  });
  test('a repository with one checkout lists none; one with more than the bound keeps the first ones, still counting them all', async () => {
    const names = Array.from({ length: MAX_CHECKOUT_PATHS + 5 }, (_, n) => `k${String(n).padStart(3, '0')}`);
    const { tree, checkouts } = flat(
      ['solo', ...names],
      name => `git@github.com:o/${name === 'solo' ? 'solo' : 'many'}.git`,
    );
    const found = await scanRepos(P, { browser: world(tree, checkouts) });
    const many = found.repos.find(repo => repo.path === 'k000');
    expect(many?.checkouts).toBe(MAX_CHECKOUT_PATHS + 5);
    expect(many?.checkoutPaths).toEqual(names.slice(0, MAX_CHECKOUT_PATHS));
    expect(found.repos.find(repo => repo.path === 'solo')).not.toHaveProperty('checkoutPaths');
  });
  test('past the cap a repository is left out and the answer says `repos`; the checkouts of a listed one are still counted', async () => {
    const names = [
      ...Array.from({ length: MAX_PROJECT_REPOS + 5 }, (_, n) => `r${String(n).padStart(3, '0')}`),
      'again',
    ];
    const { tree, checkouts } = flat(names, name => `git@github.com:o/${name === 'again' ? 'r000' : name}.git`);
    const found = await scanRepos(P, { browser: world(tree, checkouts) });
    expect(found.repos).toHaveLength(MAX_PROJECT_REPOS);
    expect(found.truncated).toBe(true);
    expect(found.truncatedBy).toBe('repos');
    expect(found.repos[0]).toMatchObject({ path: 'again', checkouts: 2 });
  });
  test('the folder bound says `folders`, and wins over a cap that was also reached', async () => {
    const names = Array.from({ length: MAX_PROJECT_REPOS + 5 }, (_, n) => `g${n}`);
    const tree: Record<string, readonly string[]> = { [P]: names };
    const checkouts: Record<string, Checkout> = {};
    for (const [at, name] of names.entries()) {
      tree[`${P}/${name}`] = Array.from({ length: Math.ceil(MAX_SCAN_FOLDERS / names.length) + 2 }, (_, n) => `s${n}`);
      for (const child of tree[`${P}/${name}`] ?? []) tree[`${P}/${name}/${child}`] = [];
      if (at < names.length) checkouts[`${P}/${name}/s0`] = { origin: `git@github.com:o/${name}.git` };
    }
    const found = await scanRepos(P, { browser: world(tree, checkouts) });
    expect(found.truncated).toBe(true);
    expect(found.truncatedBy).toBe('folders');
  });
  test('a refused or missing project folder says `refused`', async () => {
    expect(await scanRepos('/nowhere', { browser: world({}, {}) })).toMatchObject({
      repos: [],
      truncated: true,
      truncatedBy: 'refused',
    });
  });
  test('a repository and its linked work trees are one repository, even with no remote', async () => {
    const tree: Record<string, readonly string[]> = {
      [P]: ['main', 'wt-a', 'wt-b', 'other'],
      [`${P}/main`]: [],
      [`${P}/wt-a`]: [],
      [`${P}/wt-b`]: [],
      [`${P}/other`]: [],
    };
    const checkouts: Record<string, Checkout> = {
      [`${P}/main`]: {},
      [`${P}/wt-a`]: { gitFile: `gitdir: ${P}/main/.git/worktrees/wt-a\n` },
      [`${P}/wt-b`]: { gitFile: 'gitdir: ../main/.git/worktrees/wt-b\n' },
      [`${P}/other`]: {},
    };
    const found = await scanRepos(P, { browser: world(tree, checkouts) });
    expect(found.repos).toEqual([
      { path: 'main', checkouts: 3, checkoutPaths: ['main', 'wt-a', 'wt-b'] },
      { path: 'other' },
    ]);
    expect(found.checkoutPaths).toEqual(['main', 'other', 'wt-a', 'wt-b']);
  });
  test('a work tree whose repository lives outside the project folder records the git directory it really has', async () => {
    const tree: Record<string, readonly string[]> = {
      [P]: ['wt', 'solo'],
      [`${P}/wt`]: [],
      [`${P}/solo`]: [],
    };
    const checkouts: Record<string, Checkout> = {
      [`${P}/wt`]: { gitFile: 'gitdir: /home/elsewhere/app/.git/worktrees/wt\n' },
      [`${P}/solo`]: {},
    };
    const found = await scanRepos(P, { browser: world(tree, checkouts) });
    expect(found.repos).toEqual([{ path: 'solo' }, { path: 'wt', commonDirectories: ['/home/elsewhere/app/.git'] }]);
  });
  test('a grouped repository records every git directory its clones and work trees have, and says nothing when each is its own', async () => {
    const origin = 'git@github.com:o/app.git';
    const tree: Record<string, readonly string[]> = {
      [P]: ['a', 'b', 'c', 'd'],
      [`${P}/a`]: [],
      [`${P}/b`]: [],
      [`${P}/c`]: [],
      [`${P}/d`]: [],
    };
    const checkouts: Record<string, Checkout> = {
      [`${P}/a`]: { origin },
      [`${P}/b`]: { origin, gitFile: 'gitdir: /home/elsewhere/app/.git/worktrees/b\n' },
      // Two plain clones of one address: each is its own git directory, so there is nothing to add.
      [`${P}/c`]: { origin: 'git@github.com:o/lib.git' },
      [`${P}/d`]: { origin: 'git@github.com:o/lib.git' },
    };
    const found = await scanRepos(P, { browser: world(tree, checkouts) });
    expect(found.repos.find(repo => repo.path === 'a')).toMatchObject({
      checkoutPaths: ['a', 'b'],
      commonDirectories: ['/home/elsewhere/app/.git', `${P}/a/.git`],
    });
    expect(found.repos.find(repo => repo.path === 'c')).not.toHaveProperty('commonDirectories');
  });
  test('a work tree seen BEFORE its repository still joins it: the repository bridges the two groups, whatever the order', async () => {
    const origin = 'git@github.com:o/app.git';
    const tree: Record<string, readonly string[]> = {
      [P]: ['wt', 'clone', 'main'],
      [`${P}/wt`]: [],
      [`${P}/clone`]: [],
      [`${P}/main`]: [],
    };
    const checkouts: Record<string, Checkout> = {
      [`${P}/wt`]: { gitFile: `gitdir: ${P}/main/.git/worktrees/wt\n` },
      [`${P}/clone`]: { origin },
      [`${P}/main`]: { origin },
    };
    const found = await scanRepos(P, { browser: world(tree, checkouts) });
    expect(found.repos).toEqual([
      {
        path: 'clone',
        remote: 'https://github.com/o/app',
        provider: 'github',
        checkouts: 3,
        checkoutPaths: ['clone', 'main', 'wt'],
      },
    ]);
  });
  describe('root commits name only a repository with no remote, whatever order its checkouts are listed in', () => {
    const ROOT = 'a'.repeat(40);
    const origin = 'git@github.com:o/app.git';
    /** `main` with `origin` (or none), its work tree `wt` (no remote of its own), listed in `order`. */
    const scan = (order: readonly string[], mainOrigin: string | undefined) => {
      const tree: Record<string, readonly string[]> = { [P]: order, [`${P}/wt`]: [], [`${P}/main`]: [] };
      const checkouts: Record<string, Checkout> = {
        [`${P}/wt`]: { gitFile: `gitdir: ${P}/main/.git/worktrees/wt\n` },
        [`${P}/main`]: mainOrigin === undefined ? {} : { origin: mainOrigin },
      };
      return scanRepos(P, { browser: world(tree, checkouts), rootCommits: async () => [ROOT] });
    };
    for (const order of [
      ['wt', 'main'],
      ['main', 'wt'],
    ]) {
      test(`with a remote, the remote names it and no root commits are listed (${order.join(' then ')})`, async () => {
        expect((await scan(order, origin)).repos).toEqual([
          {
            path: 'main',
            remote: 'https://github.com/o/app',
            provider: 'github',
            checkouts: 2,
            checkoutPaths: ['main', 'wt'],
          },
        ]);
      });
      test(`without a remote, its root commits name it (${order.join(' then ')})`, async () => {
        expect((await scan(order, undefined)).repos).toEqual([
          { path: 'main', rootCommits: [ROOT], checkouts: 2, checkoutPaths: ['main', 'wt'] },
        ]);
      });
    }
  });
  test('a project folder that is itself a repository answers just itself, once', async () => {
    const found = await scanRepos(P, {
      browser: world({ [P]: ['x'], [`${P}/x`]: [] }, { [P]: { origin: 'git@github.com:o/r.git' } }),
    });
    expect(found.repos).toEqual([{ path: '.', remote: 'https://github.com/o/r', provider: 'github' }]);
  });
});

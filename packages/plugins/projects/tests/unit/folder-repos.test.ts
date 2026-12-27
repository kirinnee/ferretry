import { describe, expect, it } from 'bun:test';
import type { ProjectInfo } from '../../contract/index.ts';
import { realFolder } from '../../daemon/features/folder-repos/routes.ts';
import { folderRepos, plainRemote, type ReachOf, type ReachRows } from '../../daemon/features/folder-repos/service.ts';

const HOME = '/home/anna';
const FOLDER = `${HOME}/work/shop`;
const row = (path: string, remote?: string) => ({
  path,
  ...(remote === undefined ? {} : { remote, provider: 'github' as const }),
});
const project = (id: string, path: string, repos: readonly string[] = []): ProjectInfo =>
  ({
    id,
    name: id,
    path,
    source: 'existing-folder',
    createdAt: '2026-12-27T00:00:00.000Z',
    repos: repos.map(repoPath => ({ path: repoPath })),
  }) as unknown as ProjectInfo;
const rows = (...words: ('push' | 'read' | 'none' | 'unknown')[]): ReachRows => ({
  accounts: [{ id: 'acct-1', login: 'anna', reach: words }],
  notAsked: 0,
});
const asked: { owner: string; name: string }[][] = [];
const reachOf =
  (answer: ReachRows | undefined): ReachOf =>
  async pairs => {
    asked.push([...pairs]);
    return answer;
  };
const run = async (
  input: Partial<Parameters<typeof folderRepos>[0]> & { rows: Parameters<typeof folderRepos>[0]['rows'] },
) => {
  asked.length = 0;
  return await folderRepos({
    folder: FOLDER,
    truncated: false,
    projects: [],
    home: HOME,
    reach: reachOf(undefined),
    ...input,
  });
};

describe('plainRemote', () => {
  it('keeps host/owner/name and leaves out anything a token could sit in', () => {
    expect(plainRemote('https://github.com/anna/shop')).toBe('github.com/anna/shop');
    expect(plainRemote('https://anna:ghp_secret@github.com/anna/shop')).toBeUndefined();
    expect(plainRemote('https://github.com/anna/shop?x=1')).toBeUndefined();
    expect(plainRemote('https://gitlab.com/group/sub/name')).toBeUndefined();
    expect(plainRemote(undefined)).toBeUndefined();
  });
});

describe('folderRepos: what lies in a folder and who may use it', () => {
  it('Kirin’s case: the one repository a level below, listed from the first moment, with the account that may push', async () => {
    const answer = await run({
      folder: `${HOME}/home-manager`,
      rows: [row('home-manager', 'https://github.com/anna/home-manager')],
      reach: reachOf(rows('push')),
    });
    expect(answer.repos).toEqual([
      {
        path: 'home-manager',
        name: 'home-manager',
        remote: 'github.com/anna/home-manager',
        provider: 'github',
        accounts: [{ id: 'acct-1', login: 'anna', reach: 'push' }],
      },
    ]);
    expect(asked).toEqual([[{ owner: 'anna', name: 'home-manager' }]]);
  });

  it('a remote that carries a token is left out of the answer and never asked about', async () => {
    const answer = await run({
      rows: [row('.', 'https://anna:ghp_secret@github.com/anna/shop')],
      reach: reachOf(rows('push')),
    });
    expect(JSON.stringify(answer)).not.toContain('ghp_secret');
    expect(answer.repos[0]?.remote).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it('words stay at their own repository: read only at the second, none at the third', async () => {
    const answer = await run({
      rows: [
        row('a', 'https://github.com/anna/a'),
        row('b', 'https://github.com/anna/b'),
        row('c', 'https://github.com/anna/c'),
      ],
      reach: reachOf(rows('push', 'read', 'none')),
    });
    expect(answer.repos.map(repo => repo.accounts?.[0]?.reach)).toEqual(['push', 'read', 'none']);
  });

  it('a repository that is not on GitHub is not asked: its accounts are ABSENT (not asked), never empty', async () => {
    const answer = await run({
      rows: [row('a', 'https://gitlab.com/anna/a'), row('b')],
      reach: reachOf(rows()),
    });
    expect(answer.repos.every(repo => repo.accounts === undefined)).toBe(true);
    expect(asked).toEqual([]);
  });

  it('the port absent: no account is asked, accounts absent (never "none")', async () => {
    const answer = await run({ rows: [row('a', 'https://github.com/anna/a')] });
    expect(answer.repos[0]?.accounts).toBeUndefined();
    expect(answer.accountsNotAsked).toBe(0);
  });

  it('no account connected: the list is EMPTY (none connected), which is not the same as not asked', async () => {
    const answer = await run({
      rows: [row('a', 'https://github.com/anna/a')],
      reach: reachOf({ accounts: [], notAsked: 0 }),
    });
    expect(answer.repos[0]?.accounts).toEqual([]);
  });

  it('more than 20 repositories: the 21st and later are not asked (absent), and the number of accounts not asked is carried', async () => {
    const many = Array.from({ length: 22 }, (_, i) => row(`r${i}`, `https://github.com/anna/r${i}`));
    const answer = await run({
      rows: many,
      reach: reachOf({ accounts: [{ id: 'a', login: 'anna', reach: Array(20).fill('push') }], notAsked: 2 }),
    });
    expect(asked[0]).toHaveLength(20);
    expect(answer.repos[19]?.accounts?.[0]?.reach).toBe('push');
    expect(answer.repos[20]?.accounts).toBeUndefined();
    expect(answer.accountsNotAsked).toBe(2);
  });

  it('the cause rides beside the account, only for an unknown word', async () => {
    const answer = await run({
      rows: [row('a', 'https://github.com/anna/a')],
      reach: reachOf({
        accounts: [{ id: 'a', login: 'anna', cause: 'limit', reach: ['unknown'] }],
        limitUntil: '2026-12-27T09:40:00.000Z',
        notAsked: 0,
      }),
    });
    expect(answer.repos[0]?.accounts).toEqual([{ id: 'a', login: 'anna', reach: 'unknown', cause: 'limit' }]);
    expect(answer.limitUntil).toBe('2026-12-27T09:40:00.000Z');
  });

  it('a reach that fails is "not asked", never "none"', async () => {
    const answer = await run({
      rows: [row('a', 'https://github.com/anna/a')],
      reach: async () => {
        throw new Error('boom');
      },
    });
    expect(answer.repos[0]?.accounts).toBeUndefined();
  });
});

describe('folderRepos: projects that already exist', () => {
  it('the folder is a project: same', async () => {
    const answer = await run({ rows: [], projects: [project('shop', FOLDER)] });
    expect(answer.project).toEqual({ id: 'shop', name: 'shop', relation: 'same' });
  });
  it('the folder lies inside a project: inside', async () => {
    const answer = await run({ rows: [], projects: [project('work', `${HOME}/work`)] });
    expect(answer.project).toEqual({ id: 'work', name: 'work', relation: 'inside' });
  });
  it('the HOME project holds every folder and is never said to be "inside"', async () => {
    const answer = await run({ rows: [], projects: [project('home', HOME)] });
    expect(answer.project).toBeUndefined();
  });
  it('the home folder itself chosen and it is a project already: same', async () => {
    const answer = await run({ folder: HOME, rows: [], projects: [project('home', HOME)] });
    expect(answer.project).toEqual({ id: 'home', name: 'home', relation: 'same' });
  });
  it('a project further down does not stop this folder (it counts for its own)', async () => {
    const answer = await run({ rows: [], projects: [project('deep', `${FOLDER}/api`)] });
    expect(answer.project).toBeUndefined();
  });
  it('a repository already listed in another project says so, has no accounts asked, and the rest are still asked', async () => {
    const answer = await run({
      rows: [row('a', 'https://github.com/anna/a'), row('b', 'https://github.com/anna/b')],
      projects: [project('other', `${FOLDER}/a`, ['.'])],
      reach: reachOf(rows('push')),
    });
    expect(answer.repos[0]?.project).toEqual({ id: 'other', name: 'other' });
    expect(answer.repos[0]?.accounts).toBeUndefined();
    expect(answer.repos[1]?.accounts?.[0]?.reach).toBe('push');
    expect(asked).toEqual([[{ owner: 'anna', name: 'b' }]]);
  });
  it('the HOME project lists every repository below it and is never named as the owner of one', async () => {
    const answer = await run({
      rows: [row('a', 'https://github.com/anna/a'), row('b', 'https://github.com/anna/b')],
      projects: [project('home', HOME, ['work/shop/a', 'work/shop/b'])],
      reach: reachOf(rows('push', 'push')),
    });
    expect(answer.repos.every(repo => repo.project === undefined)).toBe(true);
    expect(answer.project).toBeUndefined();
  });
});

describe('folderRepos: one rule for "whose is it" (the resolver’s common directories)', () => {
  const withGit = (id: string, path: string, commonDirectory: string): ProjectInfo =>
    ({ ...project(id, path), git: { commonDirectory } }) as ProjectInfo;

  it('a project just made and not scanned yet (git set, no repos) already has its repository', async () => {
    const answer = await run({
      rows: [row('a', 'https://github.com/anna/a')],
      projects: [withGit('fresh', `${FOLDER}/a`, `${FOLDER}/a/.git`)],
      reach: reachOf(rows('push')),
    });
    expect(answer.repos[0]?.project).toEqual({ id: 'fresh', name: 'fresh' });
  });

  it('a second clone of a row (checkoutPaths) counts for the project that lists that clone', async () => {
    const other = {
      ...project('other', `${HOME}/code`),
      repos: [{ path: 'clone-2', checkoutPaths: ['clone-1', 'clone-2'] }],
    } as unknown as ProjectInfo;
    const answer = await run({
      rows: [{ ...row('a', 'https://github.com/anna/a'), commonDirectories: [`${HOME}/code/clone-2/.git`] }],
      projects: [other],
    });
    expect(answer.repos[0]?.project).toEqual({ id: 'other', name: 'other' });
  });

  it('a repository known by its common folder, whatever folder it is reached by', async () => {
    const other = {
      ...project('other', `${HOME}/elsewhere`),
      extraRepos: [{ path: `${HOME}/mirror/a`, commonDirectory: `${FOLDER}/a/.git` }],
    } as unknown as ProjectInfo;
    const answer = await run({
      rows: [{ ...row('a', 'https://github.com/anna/a'), commonDirectories: [`${FOLDER}/a/.git`] }],
      projects: [other],
    });
    expect(answer.repos[0]?.project).toEqual({ id: 'other', name: 'other' });
  });
});

describe('realFolder', () => {
  const browser = (map: Record<string, string>) => ({
    realPaths: async (paths: readonly string[]) => paths.map(path => map[path] ?? path),
  });
  it('resolves a link higher up', async () => {
    expect(await realFolder(browser({ '/home/anna/link/shop': '/data/work/shop' }), '/home/anna/link/shop')).toBe(
      '/data/work/shop',
    );
  });
  it('drops a slash at the end', async () => {
    expect(
      await realFolder(browser({ '/home/anna/work/shop/': '/home/anna/work/shop/' }), '/home/anna/work/shop/'),
    ).toBe('/home/anna/work/shop');
  });
  it('keeps the spelling it was sent in when it cannot be resolved', async () => {
    expect(await realFolder(browser({}), '/home/anna/nowhere')).toBe('/home/anna/nowhere');
  });
});

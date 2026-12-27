import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import {
  type ProjectId,
  type ProjectInfo,
  projectCommonDirectories,
  decideFolder,
  resolvedHome,
  projectOwningFolder,
  repoCommonDirectories,
  repoIsIncomplete,
} from '../../contract/index.ts';
import { OWNERSHIP_TABLE, TABLE_HOME } from '../../contract/testing/index.ts';

const AT = '2026-12-19T09:00:00.000Z' as Instant;
const make = (id: string, path: string, extra: Partial<ProjectInfo> = {}): ProjectInfo => ({
  id: id as ProjectId,
  name: path.split('/').pop() ?? path,
  path,
  source: 'existing-folder',
  createdAt: AT,
  ...extra,
});

const lantern = make('11111111-1111-4111-8111-111111111111', '/work/lantern', {
  git: { commonDirectory: '/work/lantern/.git' },
  repos: [
    { path: 'argon', checkouts: 3, checkoutPaths: ['argon', 'argon-2', 'wt/argon-3'] },
    // A repository whose work tree points at a main checkout that lives outside the project folder.
    { path: 'zinc', commonDirectories: ['/main/zinc/.git'] },
  ],
  extraRepos: [{ path: '/elsewhere/tool', commonDirectory: '/elsewhere/tool/.git', addedAt: AT }],
});
const other = make('22222222-2222-4222-8222-222222222222', '/work/other');
const projects = [other, lantern];

describe('the common directories a project owns', () => {
  test('a row stands for every clone it lists and every directory its scan recorded', () => {
    expect(repoCommonDirectories('/work/lantern', lantern.repos![0]!)).toEqual([
      '/work/lantern/argon/.git',
      '/work/lantern/argon-2/.git',
      '/work/lantern/wt/argon-3/.git',
    ]);
    expect(repoCommonDirectories('/work/lantern', lantern.repos![1]!)).toEqual([
      '/work/lantern/zinc/.git',
      '/main/zinc/.git',
    ]);
    // A row written before the scan recorded directories is its checkouts' own \`.git\`; a trailing slash is not a different directory.
    expect(repoCommonDirectories('/work/p/', { path: '.' })).toEqual(['/work/p/.git']);
  });

  test('a project owns its own repository, its rows, and the repositories from elsewhere', () => {
    expect([...projectCommonDirectories(lantern)].toSorted()).toEqual(
      [
        '/work/lantern/.git',
        '/work/lantern/argon/.git',
        '/work/lantern/argon-2/.git',
        '/work/lantern/wt/argon-3/.git',
        '/work/lantern/zinc/.git',
        '/main/zinc/.git',
        '/elsewhere/tool/.git',
      ].toSorted(),
    );
  });

  test('a row is incomplete when it counts more clones than it names', () => {
    expect(
      repoIsIncomplete({ checkouts: 201, checkoutPaths: Array.from({ length: 200 }, (_, i) => `c${String(i)}`) }),
    ).toBe(true);
    expect(repoIsIncomplete({ checkouts: 3, checkoutPaths: ['a', 'b', 'c'] })).toBe(false);
    expect(repoIsIncomplete({})).toBe(false);
    expect(repoIsIncomplete({ checkouts: 2 })).toBe(true);
  });
});

describe('which project a folder is in, the same way on every surface', () => {
  test('a ferret in a repository from elsewhere, or in a work tree of one made anywhere, is the project’s', () => {
    expect(projectOwningFolder(projects, '/elsewhere/tool/src', null)).toBe(lantern);
    expect(projectOwningFolder(projects, '/home/owner/scratch/tool-fix', '/elsewhere/tool/.git')).toBe(lantern);
  });

  test('a second clone of a grouped repository, a work tree of one, and one whose main sits outside the folder are the project’s', () => {
    expect(projectOwningFolder(projects, '/home/owner/scratch/a2', '/work/lantern/argon-2/.git')).toBe(lantern);
    expect(projectOwningFolder(projects, '/home/owner/scratch/a2', '/work/lantern/wt/argon-3/.git/')).toBe(lantern);
    expect(projectOwningFolder(projects, '/home/owner/scratch/zinc-fix', '/main/zinc/.git')).toBe(lantern);
  });

  test('a folder nobody holds or names is nobody’s', () => {
    expect(projectOwningFolder(projects, '/home/owner/scratch/x', '/somewhere/else/.git')).toBeUndefined();
    expect(projectOwningFolder(projects, '/home/owner/scratch/x', null)).toBeUndefined();
    expect(projectOwningFolder(projects, '/home/owner/scratch/x', '')).toBeUndefined();
    expect(projectOwningFolder([], '/work/lantern', '/work/lantern/.git')).toBeUndefined();
  });
});

describe('the ownership decision table: one row per line, each in both list orders', () => {
  test('the table covers every line of the rule', () => {
    const lines = new Set(OWNERSHIP_TABLE.map(row => row.line.split(' ')[0]));
    expect([...lines].toSorted()).toEqual(['1', '1x', '2', '3', '4', '5', '6', '6c', '6t', '7', '8', '8a', '8b', '9']);
  });

  for (const row of OWNERSHIP_TABLE)
    test(`line ${row.line}: ${row.name}`, () => {
      for (const list of [row.projects, row.projects.toReversed()]) {
        const decided = decideFolder({
          projects: list,
          folder: row.folder,
          commonDirectory: row.commonDirectory,
          home: TABLE_HOME,
        });
        expect(decided.project?.id).toBe(row.owner as never);
        expect(decided.via).toBe(row.via);
        const account =
          decided.account.kind === 'unlisted' || decided.account.kind === 'several'
            ? { kind: decided.account.kind, project: decided.account.project.id }
            : decided.account;
        expect(account as unknown).toEqual(row.account);
        if (row.claimants !== undefined)
          expect(decided.claimants.map(each => each.id).toSorted()).toEqual([...row.claimants].toSorted() as never);
        // The project-only reader says the same.
        expect(projectOwningFolder(list, row.folder, row.commonDirectory, TABLE_HOME)?.id).toBe(row.owner as never);
      }
    });

  test('without a home folder no project is the home project: its scan ranks as any other', () => {
    const row = OWNERSHIP_TABLE.find(each => each.line === '4');
    expect(row).toBeDefined();
    if (row === undefined) return;
    expect(
      decideFolder({ projects: row.projects, folder: row.folder, commonDirectory: row.commonDirectory }).project?.id,
    ).toBe('home' as never);
  });
});

describe('the home folder the table judges against', () => {
  test('is resolved through its links, and stays as named when it cannot be checked', async () => {
    const paths = (answer: 'ok' | 'refused' | 'throws') => ({
      home: () => '/home/alex',
      checkDirectory: async () => {
        if (answer === 'throws') throw new Error('gone');
        return answer === 'ok'
          ? ({ ok: true, value: { realPath: '/var/home/alex' } } as never)
          : ({ ok: false, error: { code: 'missing' } } as never);
      },
    });
    expect(await resolvedHome(paths('ok'))).toBe('/var/home/alex');
    expect(await resolvedHome(paths('refused'))).toBe('/home/alex');
    expect(await resolvedHome(paths('throws'))).toBe('/home/alex');
  });
});

import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import {
  type ProjectId,
  type ProjectInfo,
  projectCommonDirectories,
  projectOwningCommon,
  projectOwningFolder,
  repoCommonDirectories,
  repoIsIncomplete,
} from '../../contract/index.ts';

const AT = '2026-12-19T09:00:00.000Z' as Instant;
const make = (id: string, path: string, extra: Partial<ProjectInfo> = {}): ProjectInfo => ({
  id: id as ProjectId,
  name: path.split('/').pop() ?? path,
  path,
  source: 'existing-folder',
  createdAt: AT,
  ...extra,
});

const nitroso = make('11111111-1111-4111-8111-111111111111', '/work/nitroso', {
  git: { commonDirectory: '/work/nitroso/.git' },
  repos: [
    { path: 'argon', checkouts: 3, checkoutPaths: ['argon', 'argon-2', 'wt/argon-3'] },
    // A repository whose work tree points at a main checkout that lives outside the project folder.
    { path: 'zinc', commonDirectories: ['/main/zinc/.git'] },
  ],
  extraRepos: [{ path: '/elsewhere/tool', commonDirectory: '/elsewhere/tool/.git', addedAt: AT }],
});
const other = make('22222222-2222-4222-8222-222222222222', '/work/other');
const projects = [other, nitroso];

describe('the common directories a project owns', () => {
  test('a row stands for every clone it lists and every directory its scan recorded', () => {
    expect(repoCommonDirectories('/work/nitroso', nitroso.repos![0]!)).toEqual([
      '/work/nitroso/argon/.git',
      '/work/nitroso/argon-2/.git',
      '/work/nitroso/wt/argon-3/.git',
    ]);
    expect(repoCommonDirectories('/work/nitroso', nitroso.repos![1]!)).toEqual([
      '/work/nitroso/zinc/.git',
      '/main/zinc/.git',
    ]);
    // A row written before the scan recorded directories is its checkouts' own \`.git\`; a trailing slash is not a different directory.
    expect(repoCommonDirectories('/work/p/', { path: '.' })).toEqual(['/work/p/.git']);
  });

  test('a project owns its own repository, its rows, and the repositories from elsewhere', () => {
    expect([...projectCommonDirectories(nitroso)].toSorted()).toEqual(
      [
        '/work/nitroso/.git',
        '/work/nitroso/argon/.git',
        '/work/nitroso/argon-2/.git',
        '/work/nitroso/wt/argon-3/.git',
        '/work/nitroso/zinc/.git',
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
  test('a ferret in a repository from elsewhere is the project’s', () => {
    expect(projectOwningFolder(projects, '/elsewhere/tool/src', null)).toBe(nitroso);
  });

  test('a work tree of a repository from elsewhere, made anywhere on the disk, is the project’s', () => {
    expect(projectOwningFolder(projects, '/home/owner/scratch/tool-fix', '/elsewhere/tool/.git')).toBe(nitroso);
  });

  test('a second clone of a grouped repository, and a work tree of one, are the project’s', () => {
    expect(projectOwningFolder(projects, '/home/owner/scratch/a2', '/work/nitroso/argon-2/.git')).toBe(nitroso);
    expect(projectOwningFolder(projects, '/home/owner/scratch/a2', '/work/nitroso/wt/argon-3/.git/')).toBe(nitroso);
  });

  test('a work tree whose main checkout sits outside the project folder is the project’s', () => {
    expect(projectOwningFolder(projects, '/home/owner/scratch/zinc-fix', '/main/zinc/.git')).toBe(nitroso);
  });

  test('a folder the project holds is its own with no git at all, and the deepest holder wins', () => {
    expect(projectOwningFolder(projects, '/work/nitroso/docs', undefined)).toBe(nitroso);
    const inner = make('33333333-3333-4333-8333-333333333333', '/work/nitroso/argon');
    expect(projectOwningFolder([nitroso, inner], '/work/nitroso/argon/src', undefined)).toBe(inner);
  });

  test('a folder nobody holds or owns is nobody’s', () => {
    expect(projectOwningFolder(projects, '/home/owner/scratch/x', '/somewhere/else/.git')).toBeUndefined();
    expect(projectOwningFolder(projects, '/home/owner/scratch/x', null)).toBeUndefined();
    expect(projectOwningFolder(projects, '/home/owner/scratch/x', undefined)).toBeUndefined();
    expect(projectOwningCommon(projects, '')).toBeUndefined();
    expect(projectOwningCommon([], '/work/nitroso/.git')).toBeUndefined();
  });
});

describe('one answer when a project encloses another', () => {
  const home = make('44444444-4444-4444-8444-444444444444', '/home/k', {
    repos: [{ path: 'Workspace/x' }],
  });
  const inner = make('55555555-5555-4555-8555-555555555555', '/home/k/Workspace/x', {
    git: { commonDirectory: '/home/k/Workspace/x/.git' },
  });

  test('the project whose own repository it is owns the common directory, whatever the list order', () => {
    expect(projectOwningCommon([home, inner], '/home/k/Workspace/x/.git')).toBe(inner);
    expect(projectOwningCommon([inner, home], '/home/k/Workspace/x/.git')).toBe(inner);
  });

  test('without an own repository the deepest folder owns it, and the first listed only breaks an exact tie', () => {
    const shallow = make('66666666-6666-4666-8666-666666666666', '/home/k', { repos: [{ path: 'Workspace/y' }] });
    const deeper = make('77777777-7777-4777-8777-777777777777', '/home/k/Workspace', { repos: [{ path: 'y' }] });
    expect(projectOwningCommon([shallow, deeper], '/home/k/Workspace/y/.git')).toBe(deeper);
    expect(projectOwningCommon([deeper, shallow], '/home/k/Workspace/y/.git')).toBe(deeper);
    const twin = make('88888888-8888-4888-8888-888888888888', '/home/k', { repos: [{ path: 'Workspace/y' }] });
    expect(projectOwningCommon([shallow, twin], '/home/k/Workspace/y/.git')).toBe(shallow);
  });

  test('a folder in the inner project is the inner project’s, found by its folder or by its repository', () => {
    expect(projectOwningFolder([home, inner], '/home/k/Workspace/x/src', '/home/k/Workspace/x/.git')).toBe(inner);
    expect(projectOwningFolder([inner, home], '/srv/x-fix', '/home/k/Workspace/x/.git')).toBe(inner);
  });

  test('a work tree of B’s repository inside A’s folder is B’s: the project that holds the repository answers before one that only contains the folder', () => {
    const a = make('99999999-9999-4999-8999-999999999999', '/w/a');
    const b = make('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '/w/b', { git: { commonDirectory: '/w/b/.git' } });
    expect(projectOwningFolder([a, b], '/w/a/wt', '/w/b/.git')).toBe(b);
    expect(projectOwningFolder([b, a], '/w/a/wt', '/w/b/.git')).toBe(b);
  });

  test('a broad home project that lists B’s repository in its scan does not take B’s hand-made work tree either', () => {
    const broad = make('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '/home/k', { repos: [{ path: 'work/b' }] });
    const b = make('cccccccc-cccc-4ccc-8ccc-cccccccccccc', '/home/k/work/b', {
      git: { commonDirectory: '/home/k/work/b/.git' },
    });
    expect(projectOwningFolder([broad, b], '/home/k/scratch/b-fix', '/home/k/work/b/.git')).toBe(b);
    expect(projectOwningFolder([b, broad], '/home/k/scratch/b-fix', '/home/k/work/b/.git')).toBe(b);
  });

  test('a repository from elsewhere is held explicitly too, and a folder in no repository stays with the project that holds it', () => {
    const a = make('99999999-9999-4999-8999-999999999999', '/w/a');
    const c = make('dddddddd-dddd-4ddd-8ddd-dddddddddddd', '/w/c', {
      extraRepos: [{ path: '/elsewhere/c', commonDirectory: '/elsewhere/c/.git', addedAt: AT }],
    });
    expect(projectOwningFolder([a, c], '/w/a/wt', '/elsewhere/c/.git')).toBe(c);
    expect(projectOwningFolder([a, c], '/w/a/docs', null)).toBe(a);
  });

  describe('a repository found by a scan owns its work trees ahead of the folder they stand in', () => {
    const home = make('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', '/home/k');
    const box = make('ffffffff-ffff-4fff-8fff-ffffffffffff', '/srv/box', {
      repos: [{ path: 'demo', commonDirectories: ['/srv/box/demo/.git'] }],
    });
    const tree = '/home/k/wt/demo-x';

    test('a non-Git container B’s scan row beats the home project that contains the hand-made work tree', () => {
      expect(projectOwningFolder([home, box], tree, '/srv/box/demo/.git')).toBe(box);
      expect(projectOwningFolder([box, home], tree, '/srv/box/demo/.git')).toBe(box);
    });

    test('so does the one of two scans that lists it deepest, whether or not the home project lists the checkout too', () => {
      const homeToo = { ...home, repos: [{ path: 'wt/demo-x', commonDirectories: ['/srv/box/demo/.git'] }] };
      // The same rule Git accounts use (own repository, then the deepest folder): the answer never follows list order.
      for (const list of [
        [homeToo, box],
        [box, homeToo],
      ])
        expect(projectOwningFolder(list, tree, '/srv/box/demo/.git')).toBe(box);
      const deeper = { ...box, path: '/home/k/box' };
      for (const list of [
        [homeToo, deeper],
        [deeper, homeToo],
      ])
        expect(projectOwningFolder(list, tree, '/srv/box/demo/.git')).toBe(deeper);
    });

    test('the scan that holds the main checkout beats a broad scan that only lists a work tree of it, in either order', () => {
      // A home project lists a linked checkout under its own folder; a container OUTSIDE home lists the main checkout.
      const broad = make('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '/home/alex', {
        repos: [{ path: 'wt/app', commonDirectories: ['/srv/w/app/.git'] }],
      });
      const container = make('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '/srv/w', {
        repos: [{ path: 'app', commonDirectories: ['/srv/w/app/.git'] }],
      });
      for (const list of [
        [broad, container],
        [container, broad],
      ]) {
        expect(projectOwningCommon(list, '/srv/w/app/.git')).toBe(container);
        expect(projectOwningFolder(list, '/home/alex/wt/app', '/srv/w/app/.git')).toBe(container);
        expect(projectOwningFolder(list, '/srv/w/app/src', '/srv/w/app/.git')).toBe(container);
      }
      // Alone, the broad project still owns the work tree it lists (nobody else knows the repository).
      expect(projectOwningFolder([broad], '/home/alex/wt/app', '/srv/w/app/.git')).toBe(broad);
    });

    test('the ordinary cases stay: a plain checkout in its own project, the home project’s own repositories, and a folder in no scan', () => {
      const plain = make('0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a', '/home/k/plain', {
        git: { commonDirectory: '/home/k/plain/.git' },
      });
      expect(projectOwningFolder([home, plain], '/home/k/plain/src', '/home/k/plain/.git')).toBe(plain);
      const mine = { ...home, repos: [{ path: 'notes', commonDirectories: ['/home/k/notes/.git'] }] };
      expect(projectOwningFolder([mine, box], '/home/k/notes/src', '/home/k/notes/.git')).toBe(mine);
      expect(projectOwningFolder([mine, box], '/home/k/docs', '/home/k/other/.git')).toBe(mine);
      expect(projectOwningFolder([mine, box], '/home/k/docs', undefined)).toBe(mine);
    });
  });
});

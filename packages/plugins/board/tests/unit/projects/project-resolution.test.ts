import { describe, it } from 'bun:test';

import { UNFILED_PROJECT_ID } from '../../../contract/index.ts';
import should from 'should';
import { isUnderScratchRoot, resolveFerretProject } from '../../../daemon/lib/projects/index.ts';
import { DOCS_ID, FERRETRY_ID, project } from './support.ts';

const FERRETRY = project(FERRETRY_ID, '/work/ferretry', '/work/ferretry/.git');
const DOCS = project(DOCS_ID, '/work/docs');
const SCRATCH = ['/tmp', '/state/scratch'];

const resolve = (overrides: Partial<Parameters<typeof resolveFerretProject>[0]> = {}) =>
  resolveFerretProject({
    folder: '/elsewhere',
    projects: [FERRETRY, DOCS],
    commonDirectory: null,
    scratchRoots: SCRATCH,
    ...overrides,
  });

describe('isUnderScratchRoot', () => {
  it('should accept a root and anything inside it, and nothing else', () => {
    should(isUnderScratchRoot('/tmp', SCRATCH)).be.true();
    should(isUnderScratchRoot('/tmp/a/b', SCRATCH)).be.true();
    should(isUnderScratchRoot('/tmpfoo', SCRATCH)).be.false();
    should(isUnderScratchRoot('/work', [])).be.false();
  });
});

describe('resolveFerretProject', () => {
  it('should inherit the parent board when the folder is inside that project', () => {
    should(resolve({ folder: '/work/ferretry/packages/cli', parentProjectId: FERRETRY_ID })).deepEqual({
      projectId: FERRETRY_ID,
      via: 'parent',
    });
  });

  it('should inherit the parent board for a worktree of the parent project', () => {
    should(
      resolve({ folder: '/worktrees/feature', commonDirectory: '/work/ferretry/.git', parentProjectId: FERRETRY_ID }),
    ).deepEqual({ projectId: FERRETRY_ID, via: 'parent' });
  });

  it('should inherit the parent board in a scratch folder, whatever the parent board is', () => {
    should(resolve({ folder: '/tmp/try', parentProjectId: DOCS_ID })).deepEqual({ projectId: DOCS_ID, via: 'parent' });
    should(resolve({ folder: '/state/scratch/x', parentProjectId: UNFILED_PROJECT_ID })).deepEqual({
      projectId: UNFILED_PROJECT_ID,
      via: 'parent',
    });
  });

  it('should not inherit an unfiled parent outside a scratch folder', () => {
    should(resolve({ folder: '/work/docs/x', parentProjectId: UNFILED_PROJECT_ID })).deepEqual({
      projectId: DOCS_ID,
      via: 'path',
    });
  });

  it('should not inherit a parent board that is no longer registered', () => {
    should(resolve({ folder: '/elsewhere', parentProjectId: '33333333-3333-4333-8333-333333333333' })).deepEqual({
      projectId: UNFILED_PROJECT_ID,
      via: 'unfiled',
    });
  });

  it('should not inherit when the folder belongs to neither the parent project nor its repository', () => {
    should(resolve({ folder: '/work/docs/x', parentProjectId: FERRETRY_ID })).deepEqual({
      projectId: DOCS_ID,
      via: 'path',
    });
    should(resolve({ folder: '/elsewhere', commonDirectory: '/other/.git', parentProjectId: FERRETRY_ID })).deepEqual({
      projectId: UNFILED_PROJECT_ID,
      via: 'unfiled',
    });
  });

  it('should pick the project whose repository the folder belongs to', () => {
    should(resolve({ folder: '/worktrees/feature', commonDirectory: '/work/ferretry/.git' })).deepEqual({
      projectId: FERRETRY_ID,
      via: 'repository',
    });
  });

  it('should pick the longest registered path that contains the folder', () => {
    const nested = project(DOCS_ID, '/work/ferretry/docs');
    should(
      resolve({ folder: '/work/ferretry/docs/a', projects: [project(FERRETRY_ID, '/work/ferretry'), nested] }),
    ).deepEqual({ projectId: DOCS_ID, via: 'path' });
  });

  it('should fall to unfiled when nothing matches', () => {
    should(resolve({ commonDirectory: '/unknown/.git' })).deepEqual({ projectId: UNFILED_PROJECT_ID, via: 'unfiled' });
  });

  it('should file a folder under a project registered with a trailing slash, as the one resolver reads it everywhere', () => {
    should(resolve({ folder: '/work/docs', projects: [project(DOCS_ID, '/work/docs/')] })).deepEqual({
      projectId: DOCS_ID,
      via: 'path',
    });
  });
});

describe('resolveFerretProject: a folder belongs to its project the same way on every surface', () => {
  const owned = {
    ...project(FERRETRY_ID, '/work/ferretry', '/work/ferretry/.git'),
    repos: [
      { path: 'xenon', checkouts: 2, checkoutPaths: ['xenon', 'xenon-2'] },
      { path: 'iron', commonDirectories: ['/main/iron/.git'] },
    ],
    extraRepos: [{ path: '/srv/tool', commonDirectory: '/srv/tool/.git', addedAt: '2026-12-19T00:00:00.000Z' }],
  };
  const both = [owned, DOCS] as never;

  it('a ferret in a repository from elsewhere files under the project, not Unfiled', () => {
    should(resolve({ folder: '/srv/tool/src', projects: both })).deepEqual({ projectId: FERRETRY_ID, via: 'path' });
  });
  it('a ferret in a work tree of a repository from elsewhere, made anywhere, files under the project', () => {
    should(
      resolve({ folder: '/home/me/scratch/tool-fix', commonDirectory: '/srv/tool/.git', projects: both }),
    ).deepEqual({
      projectId: FERRETRY_ID,
      via: 'repository',
    });
  });
  it('a ferret in a second clone of a grouped repository, or a work tree of a nested repository, files under the project', () => {
    should(
      resolve({ folder: '/home/me/s/a2', commonDirectory: '/work/ferretry/xenon-2/.git', projects: both }),
    ).deepEqual({
      projectId: FERRETRY_ID,
      via: 'repository',
    });
    should(resolve({ folder: '/home/me/s/z', commonDirectory: '/main/iron/.git', projects: both })).deepEqual({
      projectId: FERRETRY_ID,
      via: 'repository',
    });
  });
  it('a parent’s board is inherited by a ferret in the parent project’s repository from elsewhere, or its work tree', () => {
    should(resolve({ folder: '/srv/tool', parentProjectId: FERRETRY_ID, projects: both })).deepEqual({
      projectId: FERRETRY_ID,
      via: 'parent',
    });
    should(
      resolve({
        folder: '/home/me/s/t',
        commonDirectory: '/srv/tool/.git',
        parentProjectId: FERRETRY_ID,
        projects: both,
      }),
    ).deepEqual({ projectId: FERRETRY_ID, via: 'parent' });
  });
  it('a folder no project holds or owns stays unfiled', () => {
    should(resolve({ folder: '/srv/other', commonDirectory: '/srv/other/.git', projects: both })).deepEqual({
      projectId: UNFILED_PROJECT_ID,
      via: 'unfiled',
    });
  });
});

describe('resolveFerretProject: a project that encloses another does not take its ferrets', () => {
  const HOME_ID = '44444444-4444-4444-8444-444444444444';
  const home = { ...project(HOME_ID, '/home/k'), repos: [{ path: 'Workspace/x' }] };
  const inner = project(DOCS_ID, '/home/k/Workspace/x', '/home/k/Workspace/x/.git');

  it('a ferret in the inner project files under it whichever was registered first', () => {
    for (const projects of [
      [home, inner],
      [inner, home],
    ] as never[])
      should(
        resolve({ folder: '/home/k/Workspace/x/src', commonDirectory: '/home/k/Workspace/x/.git', projects }),
      ).deepEqual({ projectId: DOCS_ID, via: 'path' });
  });
  it('a work tree of the inner repository, made outside both folders, files under the inner project', () => {
    for (const projects of [
      [home, inner],
      [inner, home],
    ] as never[])
      should(resolve({ folder: '/srv/x-fix', commonDirectory: '/home/k/Workspace/x/.git', projects })).deepEqual({
        projectId: DOCS_ID,
        via: 'repository',
      });
  });
  it('a work tree of B’s repository inside A’s folder files under B, the answer Pulls, Tools and the Git account give', () => {
    const a = project(FERRETRY_ID, '/w/a');
    const b = project(DOCS_ID, '/w/b', '/w/b/.git');
    should(resolve({ folder: '/w/a/wt', commonDirectory: '/w/b/.git', projects: [a, b] })).deepEqual({
      projectId: DOCS_ID,
      via: 'repository',
    });
  });

  describe('a child started in a hand-made work tree under the parent’s broad project', () => {
    const a = project(FERRETRY_ID, '/w/a');
    const b = project(DOCS_ID, '/w/b', '/w/b/.git');
    const viaParent = (projects: never[], over = {}) =>
      resolve({ folder: '/w/a/wt', commonDirectory: '/w/b/.git', parentProjectId: FERRETRY_ID, projects, ...over });

    it('files under the repository’s project, not the parent’s home board', () => {
      should(viaParent([a, b] as never[])).deepEqual({ projectId: DOCS_ID, via: 'repository' });
    });
    it('does so when the parent’s own scan lists the checkout', () => {
      const listing = { ...a, repos: [{ path: 'wt', commonDirectories: ['/w/b/.git'] }] };
      for (const projects of [
        [listing, b],
        [b, listing],
      ] as never[][])
        should(viaParent(projects)).deepEqual({ projectId: DOCS_ID, via: 'repository' });
    });
    it('does so when the repository is found by a scan of a non-Git container project', () => {
      const box = { ...project(DOCS_ID, '/w/box'), repos: [{ path: 'demo', commonDirectories: ['/w/box/demo/.git'] }] };
      should(viaParent([a, box] as never[], { commonDirectory: '/w/box/demo/.git' })).deepEqual({
        projectId: DOCS_ID,
        via: 'repository',
      });
    });
    it('keeps the parent’s board for its own repository, in a scratch folder, and with no repository at all', () => {
      const own = project(FERRETRY_ID, '/w/a', '/w/a/.git');
      should(viaParent([own, b] as never[], { commonDirectory: '/w/a/.git' })).deepEqual({
        projectId: FERRETRY_ID,
        via: 'parent',
      });
      should(viaParent([a, b] as never[], { folder: '/tmp/x' })).deepEqual({ projectId: FERRETRY_ID, via: 'parent' });
      should(viaParent([a, b] as never[], { commonDirectory: null })).deepEqual({
        projectId: FERRETRY_ID,
        via: 'parent',
      });
    });
  });
});

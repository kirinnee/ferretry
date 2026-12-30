import { describe, expect, test } from 'bun:test';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { repoOf } from '../../daemon/adapters/world.ts';

/** A project of two repositories: `api` (checked out twice, one a work tree whose common directory is the main checkout's) and `web`. */
const project = (repos: ProjectInfo['repos']): ProjectInfo =>
  ({ id: 'garden', path: '/work/garden', repos }) as ProjectInfo;
const TWO = project([
  { path: 'api', commonDirectories: ['/work/garden/api/.git'] },
  { path: 'web', commonDirectories: ['/work/garden/web/.git'] },
]);

describe('the repository row of a project that a folder belongs to', () => {
  test('each repository is found by the common directory of the folder', () => {
    expect(repoOf(TWO, '/work/garden/api/.git')).toBe('api');
    expect(repoOf(TWO, '/work/garden/web/.git')).toBe('web');
  });

  test('a work tree anywhere finds the main checkout’s row, because its common directory is the main checkout’s', () => {
    expect(repoOf(TWO, '/work/garden/api/.git')).toBe('api');
    const moved = project([{ path: 'api', commonDirectories: ['/work/garden/api/.git', '/elsewhere/api-tree/.git'] }]);
    expect(repoOf(moved, '/elsewhere/api-tree/.git')).toBe('api');
  });

  test('a row with no common directories kept has each checkout’s own .git; the project folder itself is "."', () => {
    expect(repoOf(project([{ path: 'api' }]), '/work/garden/api/.git')).toBe('api');
    expect(repoOf(project([{ path: '.' }]), '/work/garden/.git')).toBe('.');
  });

  test('no match is no row: nothing outside the project is chosen and no folder is walked up to', () => {
    expect(repoOf(TWO, '/other/place/.git')).toBeUndefined();
    expect(repoOf(TWO, undefined)).toBeUndefined();
    expect(repoOf(project(undefined), '/work/garden/api/.git')).toBeUndefined();
  });
});

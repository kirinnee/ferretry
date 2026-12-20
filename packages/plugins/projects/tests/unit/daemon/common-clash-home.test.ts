import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { type ProjectId, type ProjectInfo } from '../../../contract/index.ts';
import { commonClash, folderClash } from '../../../daemon/features/repos/common-clash.ts';

const HOME = '/work/home';
const AT = '2026-12-20T09:00:00.000Z' as Instant;
const make = (id: string, name: string, path: string, extra: Partial<ProjectInfo> = {}): ProjectInfo => ({
  id: id as ProjectId,
  name,
  path,
  source: 'existing-folder',
  createdAt: AT,
  ...extra,
});

describe('a clash is the project that owns the repository, not one whose folder merely encloses it', () => {
  const inner = '/work/home/x/.git';
  const home = make('11111111-1111-4111-8111-111111111111', 'home', '/work/home', {
    repos: [{ path: 'x', commonDirectories: [inner] }],
  });
  const mover = make('22222222-2222-4222-8222-222222222222', 'x', '/work/elsewhere');

  test('moving into a folder a confirmed home project’s scan lists is no clash with that home project', () => {
    expect(commonClash([home, mover], mover.id, inner, '/work/home/x', HOME)).toBeUndefined();
  });

  test('another project that owns the repository still clashes, whichever order they are listed in', () => {
    const holder = make('33333333-3333-4333-8333-333333333333', 'tool', '/work/tool', {
      extraRepos: [{ path: '/work/home/x', commonDirectory: inner, addedAt: AT }],
    });
    for (const projects of [
      [home, holder, mover],
      [holder, home, mover],
    ])
      expect(commonClash(projects, mover.id, inner, '/work/home/x', HOME)).toMatchObject({
        code: 'repo_clash',
        project: { id: holder.id, name: 'tool' },
      });
  });

  test('the enclosing project owns a checkout of its OWN repository, so a work tree of it still clashes', () => {
    const own = make(home.id, 'home', '/work/home', { git: { commonDirectory: '/work/home/.git/' } });
    expect(commonClash([own, mover], mover.id, '/work/home/.git', '/work/home/wt', HOME)).toMatchObject({
      project: { id: own.id, name: 'home' },
    });
  });

  test('a work tree outside the home project is no clash either: the home project lists, it does not own', () => {
    const outside = make(home.id, 'home', '/work/home', { repos: [{ path: 'x', commonDirectories: ['/srv/y/.git'] }] });
    expect(commonClash([outside, mover], mover.id, '/srv/y/.git', '/srv/y-wt', HOME)).toBeUndefined();
  });

  test('a folder named to add as a repository from elsewhere is judged the same way', async () => {
    const folders = {
      canonical: async (path: string) => path,
      gitCommonDirectory: async () => inner,
      home: async () => HOME,
    };
    expect(await folderClash([home, mover], mover.id, folders, '/work/home/x')).toBeUndefined();
  });
});

import { describe, expect, test } from 'bun:test';
import { MAX_GIT_TEXT, workBranchOf } from '../../daemon/lib/ferrets/work-branch.ts';

const files = (table: Readonly<Record<string, string>>) => async (path: string) => table[path];

describe('workBranchOf: the branch a work folder is on, read as text', () => {
  test('an ordinary checkout names its branch, found from a folder below the top', async () => {
    const read = files({ '/work/demo/.git/HEAD': 'ref: refs/heads/feat/x\n' });
    expect(await workBranchOf('/work/demo', read)).toEqual({ state: 'branch', branch: 'feat/x' });
    expect(await workBranchOf('/work/demo/src/deep', read)).toEqual({ state: 'branch', branch: 'feat/x' });
  });

  test('a linked worktree’s `.git` file is followed to its own HEAD, absolute or relative', async () => {
    const absolute = files({
      '/wt/a/.git': 'gitdir: /repo/.git/worktrees/a\n',
      '/repo/.git/worktrees/a/HEAD': 'ref: refs/heads/b1\n',
    });
    expect(await workBranchOf('/wt/a', absolute)).toEqual({ state: 'branch', branch: 'b1' });
    const relative = files({ '/wt/a/.git': 'gitdir: ../gd/a\n', '/wt/a/../gd/a/HEAD': 'ref: refs/heads/b2\n' });
    expect(await workBranchOf('/wt/a', relative)).toEqual({ state: 'branch', branch: 'b2' });
  });

  test('a detached head, a bare commit and an odd branch name are `detached`', async () => {
    expect(await workBranchOf('/w', files({ '/w/.git/HEAD': `${'a'.repeat(40)}\n` }))).toEqual({ state: 'detached' });
    expect(await workBranchOf('/w', files({ '/w/.git/HEAD': 'ref: refs/heads/has space\n' }))).toEqual({
      state: 'detached',
    });
  });

  test('no checkout, an unreadable HEAD or a HEAD that is not git text is `not-git`', async () => {
    expect(await workBranchOf('/w/x', files({}))).toEqual({ state: 'not-git' });
    expect(await workBranchOf('/w', files({ '/w/.git/HEAD': 'garbage' }))).toEqual({ state: 'not-git' });
    expect(await workBranchOf('/w', files({ '/w/.git': 'gitdir: /nowhere\n' }))).toEqual({ state: 'not-git' });
  });

  test('reads only the first 4 KiB of what it is handed', async () => {
    const long = `ref: refs/heads/${'a'.repeat(MAX_GIT_TEXT)}`;
    expect(await workBranchOf('/w', files({ '/w/.git/HEAD': long }))).toEqual({ state: 'detached' });
  });
});

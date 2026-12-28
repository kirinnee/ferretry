import { afterAll, describe, expect, it } from 'bun:test';
import { mkdir, rename, symlink } from 'node:fs/promises';
import path from 'node:path';
import { GitRepoWorktreeRows } from '../../../../daemon/adapters/worktrees/repo-git.ts';
import { KernelGitRunner } from '../../../../daemon/adapters/git/runner.ts';
import { worktreeRouteWorld } from '../../../support/daemon/worktree-world.ts';
import { cleanupTempDirectories, setupGit, tempDirectory } from '../support/repository.ts';

const REFUSED = { name: 'WorktreeError', code: 'invalid_common_directory' };

describe('the held repository and checkout access over the real roots', () => {
  afterAll(cleanupTempDirectories);

  it('refuses a repository whose commondir pointer is not a plain file', async () => {
    const world = await worktreeRouteWorld('repo-access-commondir-link');
    const commonDir = path.join(world.repository.root, '.git');
    await symlink(world.repository.root, path.join(commonDir, 'commondir'));

    await expect(world.io.repoAccess.repository(commonDir)).rejects.toMatchObject(REFUSED);
  });

  it('refuses a repository reached through a link, and one whose directory was replaced after it was held', async () => {
    const world = await worktreeRouteWorld('repo-access-replaced');
    const commonDir = path.join(world.repository.root, '.git');
    const aliased = path.join(await tempDirectory('repo-access-alias'), 'alias');
    await symlink(world.repository.root, aliased);

    await expect(world.io.repoAccess.repository(path.join(aliased, '.git'))).rejects.toMatchObject(REFUSED);

    const pin = await world.io.repoAccess.repository(commonDir);
    await pin.verify();
    await rename(commonDir, `${commonDir}-moved`);
    await mkdir(commonDir);
    await expect(pin.verify()).rejects.toMatchObject(REFUSED);
    await pin.close();
  });

  it('refuses a checkout with no .git of its own', async () => {
    const world = await worktreeRouteWorld('repo-access-no-git');
    const repository = await world.io.repoAccess.repository(path.join(world.repository.root, '.git'));
    const bare = path.join(world.repository.root, 'plain-folder');
    await mkdir(bare);

    await expect(world.io.repoAccess.checkout(bare, repository)).rejects.toMatchObject(REFUSED);
    await repository.close();
  });

  it('closes the pin it holds when a read of the rows is cancelled while the repository opens', async () => {
    const world = await worktreeRouteWorld('repo-access-cancelled');
    const controller = new AbortController();
    let closed = 0;
    const access = {
      ...world.io.repoAccess,
      repository: async (...args: Parameters<typeof world.io.repoAccess.repository>) => {
        const pin = await world.io.repoAccess.repository(...args);
        controller.abort(new Error('cancelled while opening'));
        return {
          ...pin,
          close: async () => {
            closed += 1;
            await pin.close();
          },
        };
      },
    };
    const rows = new GitRepoWorktreeRows(new KernelGitRunner(world.io.git), access);

    await expect(rows.rows(path.join(world.repository.root, '.git'), controller.signal)).rejects.toThrow(
      'cancelled while opening',
    );
    expect(closed).toBe(1);
  });

  it('says of a linked checkout what it is only to a caller who may read that folder; to others it is like one that is not there', async () => {
    const world = await worktreeRouteWorld('repo-access-two-folders');
    const at = (folder: string, ...rest: readonly string[]) => path.join(world.repository.root, folder, ...rest);
    // The daemon reaches both folders; this caller's only project is the first.
    for (const folder of ['mine', 'theirs'])
      await setupGit(world.repository.root, 'worktree', 'add', '-b', `feature/${folder}`, at(folder));
    const authorize = async (folder: string) => {
      if (folder !== at('mine') && !folder.startsWith(`${at('mine')}/`)) throw new Error('not one of your projects');
    };
    const answer = async (folder: string) =>
      await world.io.repoAccess.repository(at(folder, '.git'), authorize).then(
        () => undefined,
        ({ name, code, message }: Error & { code?: string }) => ({ name, code, message }),
      );
    expect((await answer('mine'))?.code).toBe('linked_checkout');
    const theirs = await answer('theirs');
    expect(theirs).toMatchObject(REFUSED);
    expect(theirs).toEqual(await answer('not-there'));
  });

  it('releases its pin when the authorization is withdrawn between holding the repository and proving it', async () => {
    const world = await worktreeRouteWorld('repo-access-withdrawn');
    let asked = 0;
    const authorize = async () => {
      asked += 1;
      if (asked > 1) throw new Error('authorization withdrawn');
    };

    await expect(
      world.io.repoAccess.repository(path.join(world.repository.root, '.git'), authorize),
    ).rejects.toMatchObject(REFUSED);
    expect(asked).toBe(2);
  });
});

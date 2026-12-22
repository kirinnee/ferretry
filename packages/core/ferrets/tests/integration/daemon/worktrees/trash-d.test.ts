import { afterAll, expect, test } from 'bun:test';
import { mkdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

const yes = answering(async () => true);

afterAll(cleanupTempDirectories);

test.concurrent('purge resumes after checkout deletion and after metadata deletion without touching a branch', async () => {
  for (const after of [false, true]) {
    const f = await fixture();
    await f.trash();
    f.clock.advance(7 * 24 * 60 * 60_000);
    const remove = f.io.fileSystem.removeTree;
    f.io.fileSystem.removeTree = async (...args) => {
      if (args[0] === f.row().gitDir) {
        if (after) await remove(...args);
        throw new Error('purge crash');
      }
      return await remove(...args);
    };
    await f.built.trash!.purge(yes);
    expect(f.row().trash!.identity.checkoutRemoved).toBe(true);
    f.io.fileSystem.removeTree = remove;
    await f.build().trash!.purge(yes);
    expect(f.row().removedAt).toBeString();
  }
});

test.concurrent('a reappeared quarantine after metadata deletion is preserved instead of treated as completed purge', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  const remove = f.io.fileSystem.removeTree;
  f.io.fileSystem.removeTree = async (...args) => {
    const result = await remove(...args);
    if (args[0] === f.row().gitDir) throw new Error('metadata removed before final save');
    return result;
  };
  await f.built.trash!.purge(yes);
  f.io.fileSystem.removeTree = remove;
  await mkdir(quarantinePath(f.row()));
  await Bun.write(path.join(quarantinePath(f.row()), 'new-owner'), 'keep');
  expect(f.row().trash!.phase).toBe('purging');
  expect(f.row().trash!.identity.metadataCleanupStarted).toBe(true);
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
  await f.build().trash!.purge(yes);
  expect(await readFile(path.join(quarantinePath(f.row()), 'new-owner'), 'utf8')).toBe('keep');
});

test.concurrent('restore detects replacement after rename and does not unlock a different checkout', async () => {
  const f = await fixture();
  await f.trash();
  const restore = f.io.fileSystem.restoreQuarantine!;
  f.io.fileSystem.restoreQuarantine = async (...args) => {
    await restore(...args);
    await rename(f.target, `${f.target}-kept`);
    await mkdir(f.target);
  };
  await expect(f.built.trash!.restore(f.target)).rejects.toThrow();
  expect(await f.io.fileSystem.type(path.join(f.row().gitDir, 'locked'))).toBe('file');
});

test.concurrent.each(['file', 'commit', 'branch'] as const)(
  'new %s work inside retained trash is never purged',
  async kind => {
    const f = await fixture();
    await f.trash();
    const trash = quarantinePath(f.row());
    if (kind === 'file') await Bun.write(path.join(trash, 'new-note'), 'keep');
    else if (kind === 'commit') {
      await Bun.write(path.join(trash, 'README.md'), 'new unpushed work');
      await setupGit(trash, 'add', 'README.md');
      await setupGit(trash, 'commit', '-qm', 'work after quarantine');
    } else await setupGit(trash, 'checkout', '-qb', 'work-after-quarantine');
    f.clock.advance(7 * 24 * 60 * 60_000);
    await f.built.trash!.purge(yes);
    expect(await f.io.fileSystem.type(trash)).toBe('directory');
    expect(f.row().removedAt).toBeUndefined();
  },
);

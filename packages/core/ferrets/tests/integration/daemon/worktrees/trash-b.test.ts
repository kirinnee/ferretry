import { afterAll, expect, test } from 'bun:test';
import path from 'node:path';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

const yes = answering(async () => true);

afterAll(cleanupTempDirectories);

test.concurrent('a crash after rename settles as held; a crash before rename restores the original registration', async () => {
  for (const after of [false, true]) {
    const f = await fixture();
    const move = f.io.fileSystem.quarantineRename;
    f.io.fileSystem.quarantineRename = async (...args) => {
      if (after) await move(...args);
      throw new Error('crash');
    };
    await expect(f.trash()).rejects.toThrow();
    expect(f.row().trash!.phase).toBe('moving');
    f.io.fileSystem.quarantineRename = move;
    const restart = f.build();
    expect((await restart.trash!.list())[0]!.phase).toBe('moving');
    await restart.trash!.purge(yes);
    const listed = await restart.trash!.list();
    expect(listed).toHaveLength(after ? 1 : 0);
    if (after) {
      expect(listed[0]!.phase).toBe('held');
      await f.build().trash!.restore(f.target);
    }
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
  }
});

test.concurrent('readable process inside retained quarantine defers purge and keeps its journal', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  f.setProcess(true);
  await f.built.trash!.purge(yes);
  expect(f.row().trash!.phase).toBe('held');
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
  f.setProcess(false);
  await f.build().trash!.purge(yes);
  expect(f.row().removedAt).toBeString();
});

test.concurrent('neither normal reconciliation nor a second trash call deletes a retained quarantine', async () => {
  const f = await fixture();
  const request = await f.request();
  await f.built.trash!.trash(request, yes);
  expect((await f.build().trash!.trash(request, yes)).phase).toBe('held');
  await f.build().service.records();
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
  expect((await f.built.routes['GET /v1/worktrees/trash']({} as never)).status).toBe(200);
});

test.concurrent.each(['staged', 'unstaged', 'untracked', 'unpushed', 'detached', 'locked', 'submodule'] as const)(
  'automatic trash refuses %s work',
  async kind => {
    const f = await fixture();
    const request = await f.request();
    if (kind === 'untracked') await Bun.write(path.join(f.target, 'note'), 'keep');
    else if (kind === 'staged' || kind === 'unstaged' || kind === 'unpushed') {
      await Bun.write(path.join(f.target, 'README.md'), 'keep changes');
      if (kind !== 'unstaged') await setupGit(f.target, 'add', 'README.md');
      if (kind === 'unpushed') await setupGit(f.target, 'commit', '-qm', 'not published');
    } else if (kind === 'detached') await setupGit(f.target, 'checkout', '--detach', '--quiet');
    else if (kind === 'locked') await setupGit(f.repository.root, 'worktree', 'lock', f.target);
    else await setupGit(f.target, 'update-index', '--add', '--cacheinfo', `160000,${request.expectedHead},submodule`);
    await expect(f.built.trash!.trash(request, yes)).rejects.toThrow();
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
    expect(f.row().trash).toBeUndefined();
  },
);

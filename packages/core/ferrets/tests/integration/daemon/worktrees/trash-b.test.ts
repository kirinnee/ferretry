import { afterAll, expect, test } from 'bun:test';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

test('a crash after rename settles as held; a crash before rename restores the original registration', async () => {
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
    await restart.trash!.purge();
    const listed = await restart.trash!.list();
    expect(listed).toHaveLength(after ? 1 : 0);
    if (after) {
      expect(listed[0]!.phase).toBe('held');
      await f.build().trash!.restore(f.target);
    }
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
  }
});

test('readable process inside retained quarantine defers purge and keeps its journal', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  f.setProcess(true);
  await f.built.trash!.purge();
  expect(f.row().trash!.phase).toBe('held');
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
  f.setProcess(false);
  await f.build().trash!.purge();
  expect(f.row().removedAt).toBeString();
});

test('neither normal reconciliation nor a second trash call deletes a retained quarantine', async () => {
  const f = await fixture();
  const request = await f.request();
  await f.built.trash!.trash(request);
  expect((await f.build().trash!.trash(request)).phase).toBe('held');
  await f.build().service.records();
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
  expect((await f.built.routes['GET /v1/worktrees/trash']({} as never)).status).toBe(200);
});

test('automatic trash keeps Git operation or lock index.lock, MERGE_HEAD and rebase-merge', async () => {
  const f = await fixture();
  const request = await f.request();
  for (const name of ['index.lock', 'MERGE_HEAD', 'rebase-merge']) {
    const marker = path.join(f.row().gitDir, name);
    if (name === 'rebase-merge') await mkdir(marker);
    else await Bun.write(marker, 'busy');
    await expect(f.built.trash!.trash(request), name).rejects.toThrow();
    expect(f.row().trash, name).toBeUndefined();
    // Out of the way, so the next marker is the only reason for ITS refusal.
    await rm(marker, { recursive: true, force: true });
  }
  // Positive control: nothing in the way, the same review: the checkout IS trashed.
  await f.built.trash!.trash(request);
  expect(f.row().trash).toBeDefined();
});

test.each(['staged', 'unstaged', 'untracked', 'unpushed', 'detached', 'locked', 'submodule'] as const)(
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
    await expect(f.built.trash!.trash(request)).rejects.toThrow();
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
    expect(f.row().trash).toBeUndefined();
  },
);

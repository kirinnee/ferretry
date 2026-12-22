import { afterAll, expect, test } from 'bun:test';
import { cp, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { WorktreesFile } from '../../../../contract/index.ts';
import { buildWorktrees } from '../../../../daemon/modules/worktrees.ts';
import {
  quarantinePath,
  recoverQuarantine,
  removalIdentity,
  removeRecordedMetadata,
  verifyRemovalMetadata,
} from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { worktreeRouteWorld } from '../../../support/daemon/worktree-world.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';

afterAll(cleanupTempDirectories);

async function fixture(adopted: boolean) {
  const world = await worktreeRouteWorld(`quarantine-${adopted}`);
  let target: string;
  if (adopted) {
    target = path.join(world.repository.root, 'hand-made');
    await setupGit(world.repository.root, 'worktree', 'add', '-b', 'adopt/me', target);
    expect((await world.call('POST /v1/worktrees/adopt', { body: { path: target } })).status).toBe(200);
  } else {
    const created = await world.call('POST /v1/worktrees', {
      body: { sourcePath: world.repository.root, branch: 'managed/remove', sessionId: 'session-1' },
    });
    expect(created.status).toBe(200);
    target = JSON.parse(world.state.raw(WorktreesFile)!).worktrees[0].path;
  }
  const record = () => JSON.parse(world.state.raw(WorktreesFile)!).worktrees[0];
  const remove = async () =>
    await world.call('POST /v1/worktrees/remove', {
      body: { path: target, overrides: ['accept_unpushed_commits'], deleteBranch: false, confirmations: [] },
    });
  const restart = () =>
    buildWorktrees({
      state: world.state.port([WorktreesFile]),
      clock: world.clock,
      io: world.io,
      sessions: async () => [],
      terminalRoots: async () => [],
      stateHomeHolding: async () => undefined,
      newId: () => 'next-owner-token',
    }).service;
  return { ...world, target, record, remove, restart };
}

for (const replace of ['quarantine', 'repository'] as const) {
  test(`recovery preserves the checkout when the ${replace} identity changed`, async () => {
    const f = await fixture(true);
    const removeTree = f.io.fileSystem.removeTree;
    f.io.fileSystem.removeTree = async () => {
      throw new Error('synthetic crash');
    };
    expect(await f.remove()).toMatchObject({
      status: 409,
      json: { error: expect.stringContaining('synthetic crash') },
    });
    const quarantine = quarantinePath(f.record());
    if (replace === 'quarantine') {
      await rename(quarantine, `${quarantine}-original`);
      await mkdir(quarantine);
      await Bun.write(path.join(quarantine, 'keep'), 'foreign');
    } else {
      const common = f.record().commonDir;
      await rename(common, `${common}-original`);
      await cp(`${common}-original`, common, { recursive: true });
    }
    f.io.fileSystem.removeTree = removeTree;
    await f.restart().records();
    expect(await f.io.fileSystem.type(quarantine)).toBe('directory');
    expect(f.record().removedAt).toBeUndefined();
    expect(f.record().removalStartedAt).toBeString();
    if (replace === 'quarantine') expect(await Bun.file(path.join(quarantine, 'keep')).text()).toBe('foreign');
  });
}

test('removal preserves an unrelated stale Git metadata entry', async () => {
  const f = await fixture(false);
  const other = path.join(f.repository.root, 'unrelated');
  await setupGit(f.repository.root, 'worktree', 'add', '-b', 'unrelated/keep', other);
  const metadata = (await setupGit(other, 'rev-parse', '--absolute-git-dir')).trim();
  await rename(other, `${other}-moved`);
  const identity = await f.io.fileSystem.directoryIdentity(metadata);
  expect((await f.remove()).status).toBe(200);
  expect(await f.io.fileSystem.directoryIdentity(metadata)).toBe(identity);
  expect(await f.io.fileSystem.type(f.record().gitDir)).toBe('missing');
});

for (const adopted of [false, true]) {
  const label = adopted ? 'adopted' : 'managed';

  test(`no removal identity is taken of a worktree with a directory missing (${label})`, async () => {
    const f = await fixture(adopted);
    expect(await removalIdentity(f.io.fileSystem, f.record())).toMatchObject({ checkout: expect.any(String) });
    await rm(f.target, { recursive: true, force: true });
    expect(await removalIdentity(f.io.fileSystem, f.record())).toBeUndefined();
  });

  test(`removal refuses metadata whose backlink names another checkout (${label})`, async () => {
    const f = await fixture(adopted);
    const identity = (await removalIdentity(f.io.fileSystem, f.record()))!;
    await Bun.write(path.join(f.record().gitDir, 'gitdir'), `${path.join(f.repository.root, 'elsewhere', '.git')}\n`);
    await expect(verifyRemovalMetadata(f.io.fileSystem, f.record(), identity)).rejects.toThrow(
      'points to a different checkout',
    );
  });

  test(`metadata removal that leaves the metadata in place is not taken as done (${label})`, async () => {
    const f = await fixture(adopted);
    const identity = (await removalIdentity(f.io.fileSystem, f.record()))!;
    const files = { ...f.io.fileSystem, removeTree: async () => 'deleted' as const };
    await expect(
      removeRecordedMetadata(files as typeof f.io.fileSystem, f.record(), { ...identity, checkoutRemoved: true }),
    ).rejects.toThrow('metadata removal could not be proved');
    expect(await f.io.fileSystem.type(f.record().gitDir)).toBe('directory');
  });

  test(`recovery only writes the tombstone once every trace is gone, and not for a replaced repository (${label})`, async () => {
    const f = await fixture(adopted);
    const identity = (await removalIdentity(f.io.fileSystem, f.record()))!;
    const entry = { ...f.record(), removalIdentity: { ...identity, checkoutRemoved: true as const } };
    await rm(f.target, { recursive: true, force: true });
    await rm(entry.gitDir, { recursive: true, force: true });

    expect(await recoverQuarantine(f.io.fileSystem, entry)).toEqual({ kind: 'absent' });

    const replaced = { ...entry, removalIdentity: { ...entry.removalIdentity, commonDirectory: 'not-the-repository' } };
    await expect(recoverQuarantine(f.io.fileSystem, replaced)).rejects.toThrow('the recorded repository was replaced');
  });

  test(`recovery has nothing to do when the removal never began and the checkout is untouched (${label})`, async () => {
    const f = await fixture(adopted);
    const identity = (await removalIdentity(f.io.fileSystem, f.record()))!;
    const entry = { ...f.record(), removalIdentity: identity };

    expect(await recoverQuarantine(f.io.fileSystem, entry)).toBeUndefined();
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
  });
}

import { afterAll, expect, test } from 'bun:test';
import { rename } from 'node:fs/promises';
import path from 'node:path';
import { WorktreesFile } from '../../../../contract/index.ts';
import { buildWorktrees } from '../../../../daemon/modules/worktrees.ts';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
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

for (const adopted of [false, true]) {
  test(`recovery keeps a quarantine when its metadata is missing (${adopted ? 'adopted' : 'managed'})`, async () => {
    const f = await fixture(adopted);
    const removeTree = f.io.fileSystem.removeTree;
    f.io.fileSystem.removeTree = async () => {
      throw new Error('synthetic crash');
    };
    expect((await f.remove()).status).toBe(409);
    const before = f.record();
    const quarantine = quarantinePath(before);
    await rename(before.gitDir, `${before.gitDir}-original`);
    f.io.fileSystem.removeTree = removeTree;
    await f.restart().records();
    expect(await f.io.fileSystem.type(quarantine)).toBe('directory');
    expect(f.record()).toEqual(before);
  });

  for (const boundary of ['quarantine', 'delete'] as const) {
    test(`a late lock preserves the checkout before ${boundary} (${adopted ? 'adopted' : 'managed'})`, async () => {
      const f = await fixture(adopted);
      const quarantineRename = f.io.fileSystem.quarantineRename;
      if (boundary === 'delete') {
        f.io.fileSystem.quarantineRename = async (...args) => {
          await quarantineRename(...args);
          await Bun.write(path.join(f.record().gitDir, 'locked'), 'synthetic late lock');
        };
      } else {
        const type = f.io.fileSystem.type;
        let installed = false;
        // The durable identity is recorded after the final Git/status checks.
        const statePort = f.state.port([WorktreesFile]);
        const update = statePort.update;
        statePort.update = async (...args) => {
          const result = await update(...args);
          if (!installed && f.record().removalIdentity !== undefined) {
            installed = true;
            await Bun.write(path.join(f.record().gitDir, 'locked'), 'synthetic late lock');
          }
          return result;
        };
        // A lifecycle rebuilt on this port exercises the durable-write boundary.
        const service = buildWorktrees({
          state: statePort,
          clock: f.clock,
          io: f.io,
          sessions: async () => [],
          terminalRoots: async () => [],
          stateHomeHolding: async () => undefined,
          newId: () => 'next-owner-token',
        }).service;
        await expect(
          service.remove({
            path: f.target,
            overrides: ['accept_unpushed_commits'],
            deleteBranch: false,
            confirmations: [],
          }),
        ).rejects.toThrow();
        expect(installed).toBe(true);
        expect(await type(f.target)).toBe('directory');
        return;
      }
      expect((await f.remove()).status).toBe(409);
      const quarantine = quarantinePath(f.record());
      expect(await f.io.fileSystem.type(quarantine)).toBe('directory');
      expect(f.record().removalStartedAt).toBeString();
      await f.restart().records();
      expect(await f.io.fileSystem.type(quarantine)).toBe('directory');
      expect(f.record().removedAt).toBeUndefined();
    });
  }
}

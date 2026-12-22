import { afterAll, expect, test } from 'bun:test';
import { mkdir, rename, rm, unlink } from 'node:fs/promises';
import path from 'node:path';
import { WorktreesFile } from '../../../../contract/index.ts';
import { withFolderMoved } from '../../../../daemon/lib/worktrees/registry.ts';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

const yes = answering(async () => true);

afterAll(cleanupTempDirectories);

test.concurrent('a crash after the owner marker unlink finishes metadata by its recorded directory identity', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  const remove = f.io.fileSystem.removeTree;
  f.io.fileSystem.removeTree = async (...args) => {
    if (args[0] === f.row().gitDir) {
      await args[2]?.();
      await unlink(path.join(f.row().gitDir, 'worktree-owner'));
      throw new Error('metadata crash');
    }
    return await remove(...args);
  };
  await f.built.trash!.purge(yes);
  expect(f.row().trash!.identity.metadataCleanupStarted).toBe(true);
  f.io.fileSystem.removeTree = remove;
  await f.build().trash!.purge(yes);
  expect(f.row().removedAt).toBeString();
  expect((await setupGit(f.repository.root, 'branch', '--list', 'finished')).trim()).toBe('finished');
});

test.concurrent('an occupied original name leaves restore held, and listing never retries its refusal', async () => {
  const f = await fixture();
  await f.trash();
  await mkdir(f.target);
  await expect(f.built.trash!.restore(f.target)).rejects.toThrow();
  expect(f.row().trash!.phase).toBe('held');
  expect((await f.build().trash!.list())[0]!.phase).toBe('held');
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
});

test.concurrent('moving only a project repository preserves trash and tells restore where the bytes remain', async () => {
  const f = await fixture();
  await f.trash();
  const before = f.row(),
    held = quarantinePath(before),
    moved = f.repository.root + '-moved';
  const state = JSON.parse(f.state.raw(WorktreesFile)!);
  const carried = withFolderMoved(state, f.repository.root, moved);
  f.state.plant(WorktreesFile, JSON.stringify({ ...state, ...carried }));
  await rename(f.repository.root, moved);
  try {
    f.clock.advance(7 * 86400000);
    await f.build().trash!.purge(yes);
    expect(await f.io.fileSystem.type(held)).toBe('directory');
    await expect(f.build().trash!.restore(f.target)).rejects.toThrow(held);
    expect(f.row().removedAt).toBeUndefined();
  } finally {
    await rename(moved, f.repository.root);
  }
});

test.concurrent('an original name occupied at the inverse rename leaves a held refusal instead of a deferred restore', async () => {
  const f = await fixture();
  await f.trash();
  const restore = f.io.fileSystem.restoreQuarantine;
  f.io.fileSystem.restoreQuarantine = async (...args) => {
    await mkdir(f.target);
    await restore(...args);
  };
  await expect(f.built.trash!.restore(f.target)).rejects.toThrow();
  expect(f.row().trash!.phase).toBe('held');
  await rm(f.target, { recursive: true });
  await f.build().trash!.purge(yes);
  expect(f.row().trash!.phase).toBe('held');
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
});

test.concurrent.each(['ferret', 'terminal'] as const)(
  'a %s arriving between one-second deletion samples stops a purge',
  async kind => {
    let elapsed = 0;
    const f = await fixture({ elapsedMs: () => elapsed });
    await f.trash();
    f.clock.advance(7 * 86400000);
    // Isolate the one-second sampler; the chunk tests separately prove closing and reacquisition.
    const exclusive = f.built.service.runExclusive.bind(f.built.service);
    f.built.service.runExclusive = act => exclusive(async () => await act());
    const held = quarantinePath(f.row()),
      remove = f.io.fileSystem.removeTree;
    f.io.fileSystem.removeTree = async (...args) => {
      if (args[0] === held) {
        await args[2]?.();
        if (kind === 'ferret') f.setSessions([{ id: 'visitor', cwd: held, status: 'running' }]);
        else f.setTerminals([held]);
        elapsed += 1000;
        await args[2]?.();
        throw new Error('second deletion veto did not refuse');
      }
      return await remove(...args);
    };
    await f.built.trash!.purge(yes);
    expect(f.kept.at(-1)).toContain(kind === 'ferret' ? 'a ferret is inside' : 'a live terminal is inside');
    expect(await f.io.fileSystem.type(held)).toBe('directory');
  },
);

test.concurrent('purge samples occupancy once per monotonic second while every delete veto still runs', async () => {
  let elapsed = 0;
  const f = await fixture({ elapsedMs: () => elapsed });
  await f.trash();
  f.clock.advance(7 * 86400000);
  f.terminalSamples.length = 0;
  const exclusive = f.built.service.runExclusive.bind(f.built.service);
  f.built.service.runExclusive = act => exclusive(async () => await act());
  const held = quarantinePath(f.row()),
    remove = f.io.fileSystem.removeTree;
  let vetoes = 0;
  f.io.fileSystem.removeTree = async (...args) => {
    if (args[0] === held)
      for (const at of [0, 100, 999, 1000, 1100, 2000]) {
        elapsed = at;
        await args[2]?.();
        vetoes++;
      }
    return await remove(...args);
  };
  await f.built.trash!.purge(yes);
  expect(vetoes).toBe(6);
  expect(f.terminalSamples).toEqual([0, 1000, 2000]);
  expect(f.row().removedAt).toBeString();
});

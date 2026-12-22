import { afterAll, expect, test } from 'bun:test';
import { mkdir, readFile, rename } from 'node:fs/promises';
import path from 'node:path';
import { WorktreesFile } from '../../../../contract/index.ts';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

const yes = answering(async () => true);

afterAll(cleanupTempDirectories);

test.concurrent('full metadata proof is sampled between ordinary unlinks and repeated at .git and the root', async () => {
  let elapsed = 0;
  const f = await fixture({ elapsedMs: () => elapsed });
  await f.trash();
  f.clock.advance(7 * 86400000);
  const held = quarantinePath(f.row()),
    remove = f.io.fileSystem.removeTree,
    read = f.io.fileSystem.readText;
  let lockedReads = 0,
    ownerReads = 0;
  f.io.fileSystem.readText = async target => {
    if (target.endsWith('/locked')) lockedReads++;
    if (target.endsWith('/worktree-owner')) ownerReads++;
    return await read(target);
  };
  const exclusive = f.built.service.runExclusive.bind(f.built.service);
  f.built.service.runExclusive = act => exclusive(async () => await act());
  f.io.fileSystem.removeTree = async (...args) => {
    if (args[0] === held) {
      await args[2]?.('node_modules/first');
      const first = lockedReads,
        owner = ownerReads;
      await args[2]?.('node_modules/second');
      expect(lockedReads).toBe(first);
      expect(ownerReads).toBe(owner);
      for (let i = 0; i < 254; i++) await args[2]?.('node_modules/ordinary');
      expect(ownerReads).toBe(owner);
      await args[2]?.('node_modules/entry-limit');
      expect(ownerReads).toBe(owner + 1);
      elapsed = 1000;
      await args[2]?.('node_modules/time-limit');
      expect(ownerReads).toBe(owner + 2);
      await args[2]?.('.git');
      expect(lockedReads).toBeGreaterThan(first);
      expect(ownerReads).toBe(owner + 3);
      const last = lockedReads;
      await args[2]?.('');
      expect(lockedReads).toBeGreaterThan(last);
      expect(ownerReads).toBe(owner + 4);
    }
    return await remove(...args);
  };
  await f.built.trash!.purge(yes);
  expect(f.kept).toEqual([]);
  expect(f.row().removedAt).toBeString();
});

test.concurrent.each(['.git', ''])('the final %j boundary rechecks a lock and the owner token', async relative => {
  for (const changed of ['locked', 'worktree-owner']) {
    const f = await fixture({ elapsedMs: () => 0 });
    await f.trash();
    f.clock.advance(7 * 86400000);
    const held = quarantinePath(f.row()),
      remove = f.io.fileSystem.removeTree;
    f.io.fileSystem.removeTree = async (...args) => {
      if (args[0] === held) {
        await args[2]?.('node_modules/first');
        await Bun.write(path.join(f.row().gitDir, changed), 'changed');
        await args[2]?.(relative);
        throw new Error('final boundary failed to refuse');
      }
      return await remove(...args);
    };
    await f.built.trash!.purge(yes);
    expect(f.kept.at(-1)).toContain(changed === 'locked' ? 'locked' : 'recorded trash identity');
    expect(await f.io.fileSystem.type(held)).toBe('directory');
  }
});

test.concurrent.each(['entries', 'elapsed'] as const)(
  'a purge hands off its queue by %s only after closing the native walk',
  async kind => {
    let elapsed = 0;
    const f = await fixture({ elapsedMs: () => elapsed });
    await f.trash();
    f.clock.advance(7 * 86400000);
    const held = quarantinePath(f.row()),
      remove = f.io.fileSystem.removeTree;
    let other: Promise<unknown> | undefined,
      ran = false,
      walks = 0,
      walking = false;
    f.io.fileSystem.removeTree = async (...args) => {
      if (args[0] !== held) return await remove(...args);
      walks += 1;
      walking = true;
      try {
        if (walks === 1) {
          await args[2]?.('cache/first');
          other = f.built.service.runExclusive(async () => {
            expect(walking).toBe(false);
            ran = true;
          });
          if (kind === 'elapsed') elapsed = 250;
          for (let entry = 0; entry < 256; entry += 1) await args[2]?.('cache/next');
        }
        return await remove(...args);
      } finally {
        walking = false;
      }
    };
    await f.built.trash!.purge(yes);
    await other;
    expect(ran).toBe(true);
    expect(f.kept).toEqual([]);
    expect(walks).toBe(2);
    expect(f.row().removedAt).toBeString();
  },
);

test.concurrent('after a purge queue handoff the registry is rechecked before the next unlink', async () => {
  let elapsed = 0;
  const f = await fixture({ elapsedMs: () => elapsed });
  await f.trash();
  f.clock.advance(7 * 86400000);
  const held = quarantinePath(f.row()),
    remove = f.io.fileSystem.removeTree;
  let other: Promise<unknown> | undefined;
  f.io.fileSystem.removeTree = async (...args) => {
    if (args[0] === held) {
      await args[2]?.();
      other = f.built.service.runExclusive(async () => {
        const state = await f.state.port([WorktreesFile]).read(WorktreesFile);
        expect(state.ok).toBe(true);
        if (state.ok && state.value)
          await f.state.port([WorktreesFile]).write(WorktreesFile, {
            ...state.value,
            worktrees: state.value.worktrees.map(row => ({ ...row, ownershipToken: 'replaced' })),
          });
      });
      elapsed = 250;
      await args[2]?.();
      throw new Error('registry change did not refuse');
    }
    return await remove(...args);
  };
  await f.built.trash!.purge(yes);
  await other;
  expect(f.kept.at(-1)).toContain('registry row changed');
  expect(await f.io.fileSystem.type(held)).toBe('directory');
});

test.concurrent('a subtree moved outside during a handoff is never reached by the reopened walk', async () => {
  let elapsed = 0;
  const f = await fixture({ elapsedMs: () => elapsed });
  await mkdir(path.join(f.target, 'node_modules', 'cache'), { recursive: true });
  await Bun.write(path.join(f.target, 'node_modules', 'cache', 'a'), 'first');
  await Bun.write(path.join(f.target, 'node_modules', 'cache', 'b'), 'must remain outside');
  await f.trash();
  f.clock.advance(7 * 86400000);
  const held = quarantinePath(f.row()),
    remove = f.io.fileSystem.removeTree;
  const outside = path.join(f.parent, 'moved-out-cache');
  let moved: Promise<unknown> | undefined,
    walks = 0;
  f.io.fileSystem.removeTree = async (target, identity, veto, resumed, permit, receipt) => {
    if (target === held) walks += 1;
    return await remove(
      target,
      identity,
      async relative => {
        await veto?.(relative);
        if (target === held && relative === path.join('node_modules', 'cache', 'a') && moved === undefined) {
          moved = f.built.service.runExclusive(
            async () => await rename(path.join(held, 'node_modules', 'cache'), outside),
          );
          elapsed = 250;
        }
      },
      resumed,
      permit,
      receipt,
    );
  };
  await f.built.trash!.purge(yes);
  await moved;
  expect(walks).toBeGreaterThan(1);
  expect(await readFile(path.join(outside, 'b'), 'utf8')).toBe('must remain outside');
  expect(f.kept).toEqual([]);
  expect(f.row().removedAt).toBeString();
});

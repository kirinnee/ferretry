import { afterAll, expect, test } from 'bun:test';
import path from 'node:path';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

const yes = answering(async () => true);

afterAll(cleanupTempDirectories);

test('full metadata proof is sampled between ordinary unlinks and repeated at .git and the root', async () => {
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

test.each(['.git', ''])('the final %j boundary rechecks a lock and the owner token', async relative => {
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

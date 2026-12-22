import { afterAll, expect, test } from 'bun:test';
import { mkdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

const yes = answering(async () => true);

afterAll(cleanupTempDirectories);

test.concurrent('a new occupant of the original path holds purge as well as restore', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  await mkdir(f.target);
  await f.built.trash!.purge(yes);
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
});

test.concurrent('trash cannot adopt a missing journal identity or a changed ownership marker', async () => {
  const { RetainedQuarantine } = await import('../../../../daemon/adapters/worktrees/retained-quarantine.ts');
  const f = await fixture();
  await f.trash();
  const adapter = new RetainedQuarantine(
    f.io.fileSystem,
    async () => false,
    async () => {},
    async () => {},
  );
  await expect(adapter.location({ ...f.row(), trash: undefined }, async () => {})).rejects.toThrow();
  await Bun.write(path.join(f.row().gitDir, 'worktree-owner'), 'somebody else');
  await expect(adapter.location(f.row(), async () => {})).rejects.toThrow();
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
});

test.concurrent('a crash before Git creates its prune lock is abandoned without moving anything', async () => {
  const f = await fixture();
  const run = f.io.git.runBytes;
  f.io.git.runBytes = async (program, args, options) => {
    if (args.includes('lock')) throw new Error('crash before Git lock');
    return await run(program, args, options);
  };
  await expect(f.trash()).rejects.toThrow();
  expect(f.row().trash!.phase).toBe('moving');
  f.io.git.runBytes = run;
  const restart = f.build();
  expect((await restart.trash!.list())[0]!.phase).toBe('moving');
  await restart.trash!.purge(yes);
  expect(await restart.trash!.list()).toEqual([]);
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
});

test.concurrent('purge resumes its authorized deletion after a crash removes the checkout Git backlink', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  const held = quarantinePath(f.row());
  const remove = f.io.fileSystem.removeTree;
  f.io.fileSystem.removeTree = async (...args) => {
    if (args[0] === held) {
      await args[2]?.();
      // The kernel asks its permission immediately before every delete; this stand-in deletes, so it asks too.
      args[4]?.();
      await unlink(path.join(held, '.git'));
      await args[5]?.('.git');
      await unlink(path.join(held, 'README.md'));
      await args[5]?.('README.md');
      throw new Error('partial checkout deletion');
    }
    return await remove(...args);
  };
  await f.built.trash!.purge(yes);
  expect(f.row().trash!.phase).toBe('purging');
  expect(await f.io.fileSystem.type(path.join(held, '.git'))).toBe('missing');
  expect(await f.io.fileSystem.type(held)).toBe('directory');
  f.io.fileSystem.removeTree = remove;
  await f.build().trash!.purge(yes);
  expect(f.row().removedAt).toBeString();
  expect((await setupGit(f.repository.root, 'branch', '--list', 'finished')).trim()).toBe('finished');
});

import { afterAll, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

const yes = answering(async () => true);

afterAll(cleanupTempDirectories);

test.concurrent('automatic trash refuses malformed Git metadata before recording any move', async () => {
  const f = await fixture();
  const request = await f.request();
  const run = f.io.git.runBytes;
  let statusRead = false;
  f.io.git.runBytes = async (program, args, options) => {
    const result = await run(program, args, options);
    if (args.includes('status')) statusRead = true;
    if (statusRead && args.includes('--absolute-git-dir') && args.includes('--git-common-dir'))
      return { ...result, stdout: new TextEncoder().encode('malformed\n') };
    return result;
  };
  await expect(f.built.trash!.trash(request, yes)).rejects.toThrow();
  expect(f.row().trash).toBeUndefined();
});

test.concurrent('the next hourly purge settles a real rename interrupted before its held record', async () => {
  const f = await fixture();
  const move = f.io.fileSystem.quarantineRename;
  f.io.fileSystem.quarantineRename = async (...args) => {
    await move(...args);
    throw new Error('daemon stopped after rename');
  };
  await expect(f.trash()).rejects.toThrow('daemon stopped');
  expect(f.row().trash!.phase).toBe('moving');
  f.io.fileSystem.quarantineRename = move;
  f.clock.advance(7 * 24 * 60 * 60_000);
  await f.build().trash!.purge(yes);
  expect(f.row().removedAt).toBeString();
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('missing');
});

test.concurrent.each(
  (['--assume-unchanged', '--skip-worktree'] as const).flatMap(flag =>
    (['move', 'purge'] as const).map(stage => [flag, stage] as const),
  ),
)('index flag %s keeps a hidden edit at %s', async (flag, stage) => {
  const f = await fixture();
  const request = await f.request();
  if (stage === 'purge') await f.built.trash!.trash(request, yes);
  const folder = stage === 'move' ? f.target : quarantinePath(f.row());
  await setupGit(folder, 'update-index', flag, 'README.md');
  await Bun.write(path.join(folder, 'README.md'), 'hidden work');
  expect((await setupGit(folder, 'status', '--porcelain')).trim()).toBe('');
  if (stage === 'move') await expect(f.built.trash!.trash(request, yes)).rejects.toThrow();
  else {
    f.clock.advance(7 * 86400000);
    await f.build().trash!.purge(yes);
  }
  expect(await readFile(path.join(folder, 'README.md'), 'utf8')).toBe('hidden work');
  expect(f.row().removedAt).toBeUndefined();
});

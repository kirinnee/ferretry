import { afterAll, expect, test } from 'bun:test';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

const yes = answering(async () => true);

test.each(['commit', 'file'] as const)(
  'a %s that lands after the last look but before the rename is found after it and the checkout goes back',
  async kind => {
    const f = await fixture();
    const reviewed = await f.request();
    const move = f.io.fileSystem.quarantineRename;
    f.io.fileSystem.quarantineRename = async (from, to, identity, veto, ...rest) => {
      // The veto is the last look before the rename; what lands after it is only visible to the look after the rename.
      await move(
        from,
        to,
        identity,
        async () => {
          await veto?.();
          await Bun.write(path.join(f.target, 'late.txt'), 'late work');
          if (kind === 'commit') {
            await setupGit(f.target, 'add', 'late.txt');
            await setupGit(f.target, 'commit', '-qm', 'landed late');
          }
        },
        ...rest,
      );
    };
    await expect(f.built.trash!.trash(reviewed, yes)).rejects.toThrow('put back');
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
    expect(await readFile(path.join(f.target, 'late.txt'), 'utf8')).toBe('late work');
    expect(f.row().trash).toBeUndefined();
    expect(await f.io.fileSystem.type(path.join(f.row().gitDir, 'locked'))).toBe('missing');
    expect(await f.built.trash!.list()).toEqual([]);
  },
);

test.each(['error', 'truncated'] as const)('automatic trash refuses a Git status %s', async kind => {
  const f = await fixture();
  const request = await f.request();
  const run = f.io.git.runBytes;
  f.io.git.runBytes = async (program, args, options) => {
    if (!args.includes('status')) return await run(program, args, options);
    if (kind === 'error') throw new Error('Git cannot answer');
    return { ...(await run(program, args, options)), stdoutTruncated: true };
  };
  await expect(f.built.trash!.trash(request, yes)).rejects.toThrow();
  expect(f.row().trash).toBeUndefined();
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
  // Positive control: with Git answering again, the same review IS trashed.
  f.io.git.runBytes = run;
  await f.built.trash!.trash(request, yes);
  expect(f.row().trash).toBeDefined();
});

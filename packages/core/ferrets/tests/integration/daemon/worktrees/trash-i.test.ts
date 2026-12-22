import { afterAll, expect, test } from 'bun:test';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

const yes = answering(async () => true);

afterAll(cleanupTempDirectories);

test.concurrent('a crash preserves .gitignore until its ignored siblings are gone', async () => {
  const f = await fixture();
  await mkdir(path.join(f.target, 'node_modules'));
  await Bun.write(path.join(f.target, 'node_modules', 'a'), 'first');
  await Bun.write(path.join(f.target, 'node_modules', 'b'), 'remaining');
  await f.trash();
  const row = f.row(),
    held = quarantinePath(row),
    remove = f.io.fileSystem.removeTree;
  f.clock.advance(7 * 86400000);
  f.io.fileSystem.removeTree = async (target, identity, veto, resumed, permit, receipt) =>
    await remove(
      target,
      identity,
      async relative => {
        await veto?.(relative);
        if (target === held && relative === path.join('node_modules', 'b')) throw new Error('simulated crash');
      },
      resumed,
      permit,
      receipt,
    );
  await f.built.trash!.purge(yes);
  expect(await readFile(path.join(held, 'node_modules', 'b'), 'utf8')).toBe('remaining');
  expect(await readFile(path.join(held, '.gitignore'), 'utf8')).toContain('node_modules/');
  expect(
    (
      await setupGit(
        f.repository.root,
        `--git-dir=${row.gitDir}`,
        `--work-tree=${held}`,
        'check-ignore',
        'node_modules/b',
      )
    ).trim(),
  ).toBe('node_modules/b');
  f.io.fileSystem.removeTree = remove;
  await f.build().trash!.purge(yes);
  expect(f.row().removedAt).toBeString();
});

test.concurrent.each(['edited', 'staged', 'untracked', '--assume-unchanged', '--skip-worktree'] as const)(
  'a resumed purge keeps %s work even after .git was unlinked',
  async kind => {
    const f = await fixture();
    await f.trash();
    f.clock.advance(7 * 86400000);
    const held = quarantinePath(f.row()),
      remove = f.io.fileSystem.removeTree;
    f.io.fileSystem.removeTree = async (...args) => {
      if (args[0] === held) {
        await args[2]?.();
        // The kernel asks its permission immediately before every delete; this stand-in deletes, so it asks too.
        args[4]?.();
        await unlink(path.join(held, '.git'));
        await args[5]?.('.git');
        throw new Error('crash');
      }
      return await remove(...args);
    };
    await f.built.trash!.purge(yes);
    expect(f.row().trash!.phase).toBe('purging');
    f.io.fileSystem.removeTree = remove;
    const git = (...args: string[]) => setupGit(held, '--git-dir=' + f.row().gitDir, '--work-tree=.', ...args);
    if (kind === '--assume-unchanged' || kind === '--skip-worktree') await git('update-index', kind, 'README.md');
    const name = kind === 'untracked' ? 'new-note' : 'README.md';
    await Bun.write(path.join(held, name), 'new work after crash');
    if (kind === 'staged') await git('add', name);
    await f.build().trash!.purge(yes);
    expect(await readFile(path.join(held, name), 'utf8')).toBe('new work after crash');
    expect(f.row().removedAt).toBeUndefined();
    expect(f.kept.length).toBeGreaterThan(1);
  },
);

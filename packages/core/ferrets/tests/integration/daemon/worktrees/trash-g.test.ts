import { afterAll, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

const yes = answering(async () => true);

afterAll(cleanupTempDirectories);

test.concurrent.each([
  'ferret',
  'terminal',
  'unknown-roster',
  'unknown-terminals',
  '--assume-unchanged',
  '--skip-worktree',
] as const)('the rename veto repeats the final %s proof', async kind => {
  const f = await fixture();
  const request = await f.request();
  const move = f.io.fileSystem.quarantineRename;
  f.io.fileSystem.quarantineRename = async (...args) => {
    if (kind === 'ferret') f.setSessions([{ id: 'visitor', cwd: f.target, status: 'running' }]);
    if (kind === 'terminal') f.setTerminals([path.join(f.target, 'nested')]);
    if (kind === 'unknown-roster') f.setSessions(undefined);
    if (kind === 'unknown-terminals') f.setTerminals(undefined);
    if (kind === '--assume-unchanged' || kind === '--skip-worktree') {
      await setupGit(f.target, 'update-index', kind, 'README.md');
      await Bun.write(path.join(f.target, 'README.md'), 'late hidden work');
    }
    await move(...args);
  };
  await expect(f.built.trash!.trash(request, yes)).rejects.toThrow();
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
});

test.concurrent('worktree-local refs keep automatic trash restorable instead of deleting its metadata', async () => {
  const f = await fixture();
  await f.trash();
  const row = f.row(),
    held = quarantinePath(row);
  await setupGit(f.repository.root, `--git-dir=${row.gitDir}`, 'update-ref', 'refs/worktree/retained', row.trash!.head);
  f.clock.advance(7 * 86400000);
  await f.build().trash!.purge(yes);
  expect(await f.io.fileSystem.type(held)).toBe('directory');
  expect(f.row().trash!.phase).toBe('held');
  expect(
    (await setupGit(f.repository.root, `--git-dir=${row.gitDir}`, 'rev-parse', 'refs/worktree/retained')).trim(),
  ).toBe(row.trash!.head);
  await f.build().trash!.restore(f.target);
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
});

test.concurrent('a private packed-ref file also preserves the checkout and metadata', async () => {
  const f = await fixture();
  await f.trash();
  const row = f.row();
  const packed = path.join(row.gitDir, 'packed-refs');
  await Bun.write(packed, `${row.trash!.head} refs/worktree/retained\n`);
  f.clock.advance(7 * 86400000);
  await f.built.trash!.purge(yes);
  expect(f.row().trash!.phase).toBe('held');
  expect(await readFile(packed, 'utf8')).toContain('refs/worktree/retained');
  await f.built.trash!.restore(f.target);
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
});

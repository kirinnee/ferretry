import { afterAll, expect, test } from 'bun:test';
import { mkdir, readFile, rename, rm, symlink, unlink } from 'node:fs/promises';
import path from 'node:path';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import { worktreeProcessInUse } from '../../../../daemon/adapters/worktrees/process-use.ts';
import { nodeHostFacts } from '../../../../../kernel/host/adapters/host-facts.ts';
import { fixture } from '../support/trash-world.ts';

const yes = answering(async () => true);

afterAll(cleanupTempDirectories);

test.concurrent('real process cwd facts hold only a containing folder and unreadable facts give the declared opinion', async () => {
  const real = nodeHostFacts({ platform: 'linux' });
  const cwd = await real.procWorkingDirectory(process.pid);
  expect(cwd).toBeString();
  const facts = { ...real, pids: async () => [2147483647, process.pid] };
  expect(await worktreeProcessInUse(facts, cwd!)).toBe(true);
  expect(await worktreeProcessInUse(facts, `${cwd!}-neighbor`)).toBe(false);
  expect(await worktreeProcessInUse(nodeHostFacts({ platform: 'darwin' }), cwd!)).toBe(false);
  expect(
    await worktreeProcessInUse(
      {
        ...facts,
        pids: async () => {
          throw new Error('unreadable process listing');
        },
      },
      cwd!,
    ),
  ).toBeUndefined();
});

test.concurrent('trash locks registration, retains ignored bytes, survives prune, and one command restores everything', async () => {
  const f = await fixture();
  const move = f.io.fileSystem.quarantineRename;
  f.io.fileSystem.quarantineRename = async (...args) => {
    expect(args[4]).toBe(true);
    await move(...args);
  };
  await mkdir(path.join(f.target, 'node_modules'));
  await Bun.write(path.join(f.target, 'node_modules', 'retained'), 'all bytes');
  const before = f.row();
  expect((await f.trash()).phase).toBe('held');
  const held = quarantinePath(before);
  expect(await readFile(path.join(held, 'node_modules', 'retained'), 'utf8')).toBe('all bytes');
  expect(await f.io.fileSystem.type(f.target)).toBe('missing');
  await setupGit(f.repository.root, 'worktree', 'prune', '--expire=now');
  expect(await f.io.fileSystem.type(before.gitDir)).toBe('directory');
  const restart = f.build();
  expect((await restart.trash!.list())[0]!.phase).toBe('held');
  expect((await restart.service.list()).worktrees).toHaveLength(1);
  await expect(
    restart.service.remove({ path: f.target, overrides: [], deleteBranch: false, confirmations: [] }),
  ).rejects.toThrow();
  expect(
    (
      await f.built.routes['POST /v1/worktrees/restore']({
        request: { text: async () => JSON.stringify({ path: f.target }) },
      } as never)
    ).status,
  ).toBe(200);
  expect(await readFile(path.join(f.target, 'node_modules', 'retained'), 'utf8')).toBe('all bytes');
  expect((await setupGit(f.target, 'symbolic-ref', '--short', 'HEAD')).trim()).toBe('finished');
  expect(await f.io.fileSystem.type(path.join(before.gitDir, 'locked'))).toBe('missing');
  expect(await restart.trash!.list()).toEqual([]);
  await expect(restart.trash!.restore(f.target)).rejects.toThrow();
});

test.concurrent.each(['.env', 'notes/private'])('valuable ignored %s and its name are preserved', async name => {
  const f = await fixture();
  await mkdir(path.dirname(path.join(f.target, name)), { recursive: true });
  await Bun.write(path.join(f.target, name), 'valuable');
  const verdict = await f.built.service.checkRemoval(f.target, undefined, true, true);
  expect(verdict.removable).toBe(false);
  expect(JSON.stringify(verdict)).toContain(name.split('/')[0]!);
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
});

test.concurrent('a repository stash survives both retaining and purging a clean checkout', async () => {
  const f = await fixture();
  await Bun.write(path.join(f.target, 'README.md'), 'private change');
  await setupGit(f.target, 'stash', 'push', '-qm', 'keep me');
  const stash = await setupGit(f.repository.root, 'rev-parse', 'refs/stash');
  await f.trash();
  expect(await setupGit(f.repository.root, 'rev-parse', 'refs/stash')).toBe(stash);
  f.clock.advance(7 * 24 * 60 * 60_000);
  await f.built.trash!.purge(yes);
  expect(await setupGit(f.repository.root, 'rev-parse', 'refs/stash')).toBe(stash);
});

test.concurrent('a taken original path refuses restore and purge never traverses a replaced trash link', async () => {
  const f = await fixture();
  await f.trash();
  await mkdir(f.target);
  await expect(f.built.trash!.restore(f.target)).rejects.toThrow();
  await rm(f.target, { recursive: true });
  const held = quarantinePath(f.row());
  const preserved = `${held}-preserved`;
  await rename(held, preserved);
  await symlink(f.repository.root, held);
  await expect(f.built.trash!.restore(f.target)).rejects.toThrow();
  expect(await readFile(path.join(f.repository.root, 'README.md'), 'utf8')).toBe('# fixture\n');
  await unlink(held);
  await rename(preserved, held);
  await f.built.trash!.restore(f.target);
});

test.concurrent('seven-day purge is identity bound, removes only its quarantine and metadata, and retains branch', async () => {
  const f = await fixture();
  await f.trash();
  await f.built.trash!.purge(yes);
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
  f.clock.advance(7 * 24 * 60 * 60_000);
  await f.built.trash!.purge(yes);
  expect(f.row().removedAt).toBeString();
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('missing');
  expect(await f.io.fileSystem.type(f.row().gitDir)).toBe('missing');
  expect((await setupGit(f.repository.root, 'show-ref', '--verify', 'refs/heads/finished')).trim()).not.toBe('');
  expect(await f.built.trash!.list()).toEqual([]);
  await f.built.trash!.purge(yes);
});

import { afterAll, expect, test } from 'bun:test';
import { mkdir, readFile, rename, rm, symlink, unlink } from 'node:fs/promises';
import path from 'node:path';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import type { WorktreeSessionFact } from '../../../../daemon/lib/worktrees/service.ts';
import { worktreeProcessInUse } from '../../../../daemon/adapters/worktrees/process-use.ts';
import { nodeHostFacts } from '../../../../../kernel/host/adapters/host-facts.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

test('real process cwd facts hold only a containing folder and unreadable facts give the declared opinion', async () => {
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

test('trash locks registration, retains ignored bytes, survives prune, and one command restores everything', async () => {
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

test.each(['.env', 'notes/private'])('valuable ignored %s and its name are preserved', async name => {
  const f = await fixture();
  await mkdir(path.dirname(path.join(f.target, name)), { recursive: true });
  await Bun.write(path.join(f.target, name), 'valuable');
  const verdict = await f.built.service.checkRemoval(f.target, undefined, true, true);
  expect(verdict.removable).toBe(false);
  expect(JSON.stringify(verdict)).toContain(name.split('/')[0]!);
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
});

// Sequential on purpose: each case runs ~100 real Git processes, and twenty at once starve each other past the 120 s timeout.
// One world for every row below that only varies an injected fact: each is refused before anything moves (the registry row
// stays untrashed), so the next row meets the same untouched checkout.
test('unknown or positive process use refuses before intent', async () => {
  const f = await fixture();
  for (const use of [true, undefined]) {
    f.setProcess(use);
    await expect(f.trash()).rejects.toThrow('process use');
    expect(f.row().trash).toBeUndefined();
  }
  // Positive control: with the fact reset the same world IS trashed, so each refusal above was its own row's.
  f.setProcess(false);
  await f.trash();
  expect(f.row().trash).toBeDefined();
});

test('keeps a live, shared, recent, missing or unknown ferret checkout', async () => {
  const f = await fixture();
  // Reviewed once, while the ferret is as the fixture made it: every row then tries to trash THAT review.
  const reviewed = await f.request();
  const owner: WorktreeSessionFact = {
    id: 'ended',
    cwd: f.target,
    status: 'stopped',
    finishedAt: '2026-11-01T00:00:00.000Z',
    mode: 'auto',
    birth: 'agent',
  };
  for (const kind of ['live', 'shared', 'recent', 'missing', 'unknown'] as const) {
    f.setSessions(
      kind === 'unknown'
        ? undefined
        : kind === 'missing'
          ? []
          : kind === 'shared'
            ? [owner, { ...owner, id: 'second', status: 'running' }]
            : [
                {
                  ...owner,
                  ...(kind === 'live' ? { status: 'running' as const } : {}),
                  ...(kind === 'recent' ? { finishedAt: '2026-11-16T00:00:00.000Z' } : {}),
                },
              ],
    );
    await expect(f.built.trash!.trash(reviewed), kind).rejects.toThrow();
    expect(f.row().trash, kind).toBeUndefined();
  }
  // Positive control: the ended owner alone, the same review: the checkout IS trashed.
  f.setSessions([owner]);
  await f.built.trash!.trash(reviewed);
  expect(f.row().trash).toBeDefined();
});

test('a repository stash survives both retaining and purging a clean checkout', async () => {
  const f = await fixture();
  await Bun.write(path.join(f.target, 'README.md'), 'private change');
  await setupGit(f.target, 'stash', 'push', '-qm', 'keep me');
  const stash = await setupGit(f.repository.root, 'rev-parse', 'refs/stash');
  await f.trash();
  expect(await setupGit(f.repository.root, 'rev-parse', 'refs/stash')).toBe(stash);
  f.clock.advance(7 * 24 * 60 * 60_000);
  await f.built.trash!.purge();
  expect(await setupGit(f.repository.root, 'rev-parse', 'refs/stash')).toBe(stash);
});

test('a taken original path refuses restore and purge never traverses a replaced trash link', async () => {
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

test('seven-day purge is identity bound, removes only its quarantine and metadata, and retains branch', async () => {
  const f = await fixture();
  await f.trash();
  await f.built.trash!.purge();
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
  f.clock.advance(7 * 24 * 60 * 60_000);
  await f.built.trash!.purge();
  expect(f.row().removedAt).toBeString();
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('missing');
  expect(await f.io.fileSystem.type(f.row().gitDir)).toBe('missing');
  expect((await setupGit(f.repository.root, 'show-ref', '--verify', 'refs/heads/finished')).trim()).not.toBe('');
  expect(await f.built.trash!.list()).toEqual([]);
  await f.built.trash!.purge();
});

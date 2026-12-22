import { afterAll, expect, test } from 'bun:test';
import { mkdir, readFile, rename, rm, symlink, unlink } from 'node:fs/promises';
import path from 'node:path';
import { WorktreesFile } from '../../../../contract/index.ts';
import { buildWorktrees } from '../../../../daemon/modules/worktrees.ts';
import { withFolderMoved } from '../../../../daemon/lib/worktrees/registry.ts';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { worktreeRouteWorld } from '../../../support/daemon/worktree-world.ts';
import { cleanupTempDirectories, setupGit, tempRepositoryWithOrigin } from '../support/repository.ts';
import type { WorktreeSessionFact } from '../../../../daemon/lib/worktrees/service.ts';
import type { ManagedWorktree } from '../../../../daemon/lib/worktrees/types.ts';
import { worktreeProcessInUse } from '../../../../daemon/adapters/worktrees/process-use.ts';
import { nodeHostFacts } from '../../../../../kernel/host/adapters/host-facts.ts';
import { FerretFolderGuard } from '../../../../daemon/lib/worktrees/ferret-folders.ts';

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

const IGNORED = 'node_modules/\n.direnv/\ncoverage/\ndist/\n.env\nnotes/\n';

async function fixture(monotonic?: { elapsedMs(): number }, withLease = true) {
  const w = await worktreeRouteWorld('retained-trash', undefined, undefined, {
    repository: label => tempRepositoryWithOrigin(label, IGNORED),
  });
  const made = await w.call('POST /v1/worktrees', {
    body: { sourcePath: w.repository.root, branch: 'finished', sessionId: 'ended' },
  });
  expect(made.status).toBe(200);
  const row = (): ManagedWorktree => JSON.parse(w.state.raw(WorktreesFile)!).worktrees[0];
  const target = row().path;
  await setupGit(target, 'branch', '--set-upstream-to=origin/main');
  let sessions: readonly WorktreeSessionFact[] | undefined = [
    {
      id: 'ended',
      cwd: target,
      status: 'stopped',
      finishedAt: '2026-11-01T00:00:00.000Z',
      mode: 'auto',
      birth: 'agent',
    },
  ];
  let processUse: boolean | undefined = false;
  let terminals: readonly string[] | undefined = [];
  const terminalSamples: number[] = [];
  const kept: string[] = [];
  const folders = new FerretFolderGuard();
  const build = () =>
    buildWorktrees({
      state: w.state.port([WorktreesFile]),
      clock: w.clock,
      io: w.io,
      sessions: async () => sessions,
      monotonic,
      terminalRoots: async () => {
        terminalSamples.push(monotonic?.elapsedMs() ?? 0);
        return terminals;
      },
      trashKept: (_path, reason) => kept.push(reason),
      stateHomeHolding: async () => undefined,
      processInUse: async () => processUse,
      newId: () => 'unused-token',
      ...(withLease
        ? { withFerretMove: async <T>(folder: string, move: () => Promise<T>) => await folders.move(folder, move) }
        : {}),
    });
  const built = build();
  const request = async () => {
    const verdict = await built.service.checkRemoval(target, undefined, true, true);
    expect(verdict.reviewedIdentity).toBeDefined();
    return { path: target, expectedHead: verdict.head!, expectedIdentity: verdict.reviewedIdentity! };
  };
  const trash = async () => await built.trash!.trash(await request());
  return {
    ...w,
    row,
    target,
    built,
    build,
    request,
    trash,
    setSessions: (value: typeof sessions) => {
      sessions = value;
    },
    kept,
    terminalSamples,
    folders,
    setTerminals: (value: typeof terminals) => {
      terminals = value;
    },
    setProcess: (value: typeof processUse) => {
      processUse = value;
    },
  };
}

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

test('a crash after rename settles as held; a crash before rename restores the original registration', async () => {
  for (const after of [false, true]) {
    const f = await fixture();
    const move = f.io.fileSystem.quarantineRename;
    f.io.fileSystem.quarantineRename = async (...args) => {
      if (after) await move(...args);
      throw new Error('crash');
    };
    await expect(f.trash()).rejects.toThrow();
    expect(f.row().trash!.phase).toBe('moving');
    f.io.fileSystem.quarantineRename = move;
    const restart = f.build();
    expect((await restart.trash!.list())[0]!.phase).toBe('moving');
    await restart.trash!.purge();
    const listed = await restart.trash!.list();
    expect(listed).toHaveLength(after ? 1 : 0);
    if (after) {
      expect(listed[0]!.phase).toBe('held');
      await f.build().trash!.restore(f.target);
    }
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
  }
});

test('readable process inside retained quarantine defers purge and keeps its journal', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  f.setProcess(true);
  await f.built.trash!.purge();
  expect(f.row().trash!.phase).toBe('held');
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
  f.setProcess(false);
  await f.build().trash!.purge();
  expect(f.row().removedAt).toBeString();
});

test('neither normal reconciliation nor a second trash call deletes a retained quarantine', async () => {
  const f = await fixture();
  const request = await f.request();
  await f.built.trash!.trash(request);
  expect((await f.build().trash!.trash(request)).phase).toBe('held');
  await f.build().service.records();
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
  expect((await f.built.routes['GET /v1/worktrees/trash']({} as never)).status).toBe(200);
});

test('automatic trash keeps Git operation or lock index.lock, MERGE_HEAD and rebase-merge', async () => {
  const f = await fixture();
  const request = await f.request();
  for (const name of ['index.lock', 'MERGE_HEAD', 'rebase-merge']) {
    const marker = path.join(f.row().gitDir, name);
    if (name === 'rebase-merge') await mkdir(marker);
    else await Bun.write(marker, 'busy');
    await expect(f.built.trash!.trash(request), name).rejects.toThrow();
    expect(f.row().trash, name).toBeUndefined();
    // Out of the way, so the next marker is the only reason for ITS refusal.
    await rm(marker, { recursive: true, force: true });
  }
  // Positive control: nothing in the way, the same review: the checkout IS trashed.
  await f.built.trash!.trash(request);
  expect(f.row().trash).toBeDefined();
});

test.each(['staged', 'unstaged', 'untracked', 'unpushed', 'detached', 'locked', 'submodule'] as const)(
  'automatic trash refuses %s work',
  async kind => {
    const f = await fixture();
    const request = await f.request();
    if (kind === 'untracked') await Bun.write(path.join(f.target, 'note'), 'keep');
    else if (kind === 'staged' || kind === 'unstaged' || kind === 'unpushed') {
      await Bun.write(path.join(f.target, 'README.md'), 'keep changes');
      if (kind !== 'unstaged') await setupGit(f.target, 'add', 'README.md');
      if (kind === 'unpushed') await setupGit(f.target, 'commit', '-qm', 'not published');
    } else if (kind === 'detached') await setupGit(f.target, 'checkout', '--detach', '--quiet');
    else if (kind === 'locked') await setupGit(f.repository.root, 'worktree', 'lock', f.target);
    else await setupGit(f.target, 'update-index', '--add', '--cacheinfo', `160000,${request.expectedHead},submodule`);
    await expect(f.built.trash!.trash(request)).rejects.toThrow();
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
    expect(f.row().trash).toBeUndefined();
  },
);

test('a new occupant of the original path holds purge as well as restore', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  await mkdir(f.target);
  await f.built.trash!.purge();
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
});

test('trash cannot adopt a missing journal identity or a changed ownership marker', async () => {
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

test('a crash before Git creates its prune lock is abandoned without moving anything', async () => {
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
  await restart.trash!.purge();
  expect(await restart.trash!.list()).toEqual([]);
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
});

test('purge resumes its authorized deletion after a crash removes the checkout Git backlink', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  const held = quarantinePath(f.row());
  const remove = f.io.fileSystem.removeTree;
  f.io.fileSystem.removeTree = async (...args) => {
    if (args[0] === held) {
      await args[2]?.();
      await unlink(path.join(held, '.git'));
      await unlink(path.join(held, 'README.md'));
      throw new Error('partial checkout deletion');
    }
    return await remove(...args);
  };
  await f.built.trash!.purge();
  expect(f.row().trash!.phase).toBe('purging');
  expect(await f.io.fileSystem.type(path.join(held, '.git'))).toBe('missing');
  expect(await f.io.fileSystem.type(held)).toBe('directory');
  f.io.fileSystem.removeTree = remove;
  await f.build().trash!.purge();
  expect(f.row().removedAt).toBeString();
  expect((await setupGit(f.repository.root, 'branch', '--list', 'finished')).trim()).toBe('finished');
});

test('purge resumes after checkout deletion and after metadata deletion without touching a branch', async () => {
  for (const after of [false, true]) {
    const f = await fixture();
    await f.trash();
    f.clock.advance(7 * 24 * 60 * 60_000);
    const remove = f.io.fileSystem.removeTree;
    f.io.fileSystem.removeTree = async (...args) => {
      if (args[0] === f.row().gitDir) {
        if (after) await remove(...args);
        throw new Error('purge crash');
      }
      return await remove(...args);
    };
    await f.built.trash!.purge();
    expect(f.row().trash!.identity.checkoutRemoved).toBe(true);
    f.io.fileSystem.removeTree = remove;
    await f.build().trash!.purge();
    expect(f.row().removedAt).toBeString();
  }
});

test('a reappeared quarantine after metadata deletion is preserved instead of treated as completed purge', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  const remove = f.io.fileSystem.removeTree;
  f.io.fileSystem.removeTree = async (...args) => {
    const result = await remove(...args);
    if (args[0] === f.row().gitDir) throw new Error('metadata removed before final save');
    return result;
  };
  await f.built.trash!.purge();
  f.io.fileSystem.removeTree = remove;
  await mkdir(quarantinePath(f.row()));
  await Bun.write(path.join(quarantinePath(f.row()), 'new-owner'), 'keep');
  expect(f.row().trash!.phase).toBe('purging');
  expect(f.row().trash!.identity.metadataCleanupStarted).toBe(true);
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
  await f.build().trash!.purge();
  expect(await readFile(path.join(quarantinePath(f.row()), 'new-owner'), 'utf8')).toBe('keep');
});

test('restore detects replacement after rename and does not unlock a different checkout', async () => {
  const f = await fixture();
  await f.trash();
  const restore = f.io.fileSystem.restoreQuarantine!;
  f.io.fileSystem.restoreQuarantine = async (...args) => {
    await restore(...args);
    await rename(f.target, `${f.target}-kept`);
    await mkdir(f.target);
  };
  await expect(f.built.trash!.restore(f.target)).rejects.toThrow();
  expect(await f.io.fileSystem.type(path.join(f.row().gitDir, 'locked'))).toBe('file');
});

test.each(['file', 'commit', 'branch'] as const)('new %s work inside retained trash is never purged', async kind => {
  const f = await fixture();
  await f.trash();
  const trash = quarantinePath(f.row());
  if (kind === 'file') await Bun.write(path.join(trash, 'new-note'), 'keep');
  else if (kind === 'commit') {
    await Bun.write(path.join(trash, 'README.md'), 'new unpushed work');
    await setupGit(trash, 'add', 'README.md');
    await setupGit(trash, 'commit', '-qm', 'work after quarantine');
  } else await setupGit(trash, 'checkout', '-qb', 'work-after-quarantine');
  f.clock.advance(7 * 24 * 60 * 60_000);
  await f.built.trash!.purge();
  expect(await f.io.fileSystem.type(trash)).toBe('directory');
  expect(f.row().removedAt).toBeUndefined();
});

// One trashed world: a refused purge deletes nothing, and only the pinner it is handed differs between the rows.
test('purge refuses a changed checkout, git, common or string metadata pin', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  const pin = f.io.pinner.pin;
  for (const kind of ['checkout', 'git', 'common', 'string'] as const) {
    let closed = 0;
    f.io.pinner.pin = async folder => {
      const held = await pin(folder);
      return {
        ...held,
        identity:
          kind === 'checkout' ||
          (kind === 'git' && folder === f.row().gitDir) ||
          (kind === 'common' && folder === f.row().commonDir)
            ? '0:0'
            : held.identity,
        ...(kind === 'string' && folder === f.row().gitDir ? { policyCwd: folder } : {}),
        close: async () => {
          closed++;
          await held.close();
        },
      };
    };
    await f.built.trash!.purge();
    expect(closed, kind).toBe(kind === 'checkout' ? 1 : 3);
    expect(await f.io.fileSystem.type(quarantinePath(f.row())), kind).toBe('directory');
  }
  f.io.pinner.pin = pin;
  // Positive control: with the real pinner the same purge removes what it refused above.
  await f.built.trash!.purge();
  expect(f.row().removedAt).toBeString();
});

test('automatic trash refuses a Git status that errors or is truncated', async () => {
  const f = await fixture();
  const request = await f.request();
  const run = f.io.git.runBytes;
  for (const kind of ['error', 'truncated'] as const) {
    f.io.git.runBytes = async (program, args, options) => {
      if (!args.includes('status')) return await run(program, args, options);
      if (kind === 'error') throw new Error('Git cannot answer');
      return { ...(await run(program, args, options)), stdoutTruncated: true };
    };
    await expect(f.built.trash!.trash(request), kind).rejects.toThrow();
  }
  f.io.git.runBytes = run;
  expect(f.row().trash).toBeUndefined();
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
  // Positive control: with Git answering again, the same review IS trashed.
  await f.built.trash!.trash(request);
  expect(f.row().trash).toBeDefined();
});

test('a failed checkout identity read releases both the child and held directory descriptors', async () => {
  const { createKernelWorktreeHostIo } = await import('../../../../daemon/adapters/worktrees/kernel-host-io.ts');
  for (const broken of ['open', 'identity'] as const) {
    let heldClosed = 0;
    let childClosed = 0;
    const root = {
      resolve: (name: string) => ({ ok: true, value: name === '.' ? '/managed' : name }),
      pin: async () => ({
        rootReal: '/managed/tree',
        policyCwd: '/managed/tree',
        close: async () => {
          heldClosed++;
        },
        open: async () => {
          if (broken === 'open') throw new Error('open failed');
          return {
            metadata: { type: 'dir' },
            identities: [],
            close: async () => {
              childClosed++;
            },
          };
        },
      }),
    };
    const io = createKernelWorktreeHostIo({
      worktrees: root,
      work: () => root,
      ferrets: () => [],
      spawn: {},
    } as unknown as Parameters<typeof createKernelWorktreeHostIo>[0])!;
    await expect(io.pinner.pin('/managed/tree')).rejects.toThrow();
    expect(heldClosed).toBe(1);
    expect(childClosed).toBe(broken === 'open' ? 0 : 1);
  }
  let identityRead = 0;
  let vetoes = 0;
  const changed = {
    resolve: (name: string) => ({ ok: true, value: name === '.' ? '/managed' : name }),
    lstat: async () => ({ kind: 'file' }),
    fileIdentity: async () => ({ device: 1n, inode: BigInt(++identityRead) }),
    remove: async (_name: string, options: { beforeDelete: () => Promise<void> }) => {
      await options.beforeDelete();
    },
  };
  const io = createKernelWorktreeHostIo({
    worktrees: changed,
    work: () => changed,
    ferrets: () => [],
    spawn: {},
  } as unknown as Parameters<typeof createKernelWorktreeHostIo>[0])!;
  await expect(
    io.fileSystem.removeFile!('/managed/locked', async () => {
      vetoes++;
    }),
  ).rejects.toThrow('metadata file changed');
  expect(vetoes).toBe(0);
});

test('automatic trash refuses malformed Git metadata before recording any move', async () => {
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
  await expect(f.built.trash!.trash(request)).rejects.toThrow();
  expect(f.row().trash).toBeUndefined();
});

test('the next hourly purge settles a real rename interrupted before its held record', async () => {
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
  await f.build().trash!.purge();
  expect(f.row().removedAt).toBeString();
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('missing');
});

test.each(
  (['--assume-unchanged', '--skip-worktree'] as const).flatMap(flag =>
    (['move', 'purge'] as const).map(stage => [flag, stage] as const),
  ),
)('index flag %s keeps a hidden edit at %s', async (flag, stage) => {
  const f = await fixture();
  const request = await f.request();
  if (stage === 'purge') await f.built.trash!.trash(request);
  const folder = stage === 'move' ? f.target : quarantinePath(f.row());
  await setupGit(folder, 'update-index', flag, 'README.md');
  await Bun.write(path.join(folder, 'README.md'), 'hidden work');
  expect((await setupGit(folder, 'status', '--porcelain')).trim()).toBe('');
  if (stage === 'move') await expect(f.built.trash!.trash(request)).rejects.toThrow();
  else {
    f.clock.advance(7 * 86400000);
    await f.build().trash!.purge();
  }
  expect(await readFile(path.join(folder, 'README.md'), 'utf8')).toBe('hidden work');
  expect(f.row().removedAt).toBeUndefined();
});

test.each([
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
  await expect(f.built.trash!.trash(request)).rejects.toThrow();
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
});

// One trashed world per phase: each kind only changes what the purge is TOLD (the roster, the terminals), and a refused purge
// deletes nothing, so the next kind meets the same held folder. (The held phase is restored once, at the end.)
test.each(['held', 'purging'] as const)('a %s purge rechecks every held-folder fact', async phase => {
  const f = await fixture();
  await f.trash();
  const row = f.row(),
    held = quarantinePath(row);
  if (phase === 'purging') {
    const state = JSON.parse(f.state.raw(WorktreesFile)!);
    state.worktrees[0].trash.phase = 'purging';
    f.state.plant(WorktreesFile, JSON.stringify(state));
  }
  f.clock.advance(7 * 86400000);
  for (const kind of ['ferret', 'terminal', 'unknown-roster', 'unknown-terminals'] as const) {
    f.setSessions([]);
    f.setTerminals([]);
    if (kind === 'ferret') f.setSessions([{ id: 'visitor', cwd: path.join(held, 'inside'), status: 'running' }]);
    if (kind === 'terminal') f.setTerminals([path.join(held, 'inside')]);
    if (kind === 'unknown-roster') f.setSessions(undefined);
    if (kind === 'unknown-terminals') f.setTerminals(undefined);
    const keptBefore = f.kept.length;
    await f.build().trash!.purge();
    expect(await f.io.fileSystem.type(held), kind).toBe('directory');
    expect(f.row().removedAt, kind).toBeUndefined();
    expect(f.kept.length, kind).toBeGreaterThan(keptBefore);
    expect(f.row().trash!.phase, kind).toBe(phase);
  }
  f.setSessions([]);
  f.setTerminals([]);
  if (phase === 'held') {
    await f.build().trash!.restore(f.target);
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
  } else {
    // Positive control: with the facts reset the same purging folder IS purged.
    await f.build().trash!.purge();
    expect(f.row().removedAt).toBeString();
  }
});

test('worktree-local refs keep automatic trash restorable instead of deleting its metadata', async () => {
  const f = await fixture();
  await f.trash();
  const row = f.row(),
    held = quarantinePath(row);
  await setupGit(f.repository.root, `--git-dir=${row.gitDir}`, 'update-ref', 'refs/worktree/retained', row.trash!.head);
  f.clock.advance(7 * 86400000);
  await f.build().trash!.purge();
  expect(await f.io.fileSystem.type(held)).toBe('directory');
  expect(f.row().trash!.phase).toBe('held');
  expect(
    (await setupGit(f.repository.root, `--git-dir=${row.gitDir}`, 'rev-parse', 'refs/worktree/retained')).trim(),
  ).toBe(row.trash!.head);
  await f.build().trash!.restore(f.target);
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
});

test('a private packed-ref file also preserves the checkout and metadata', async () => {
  const f = await fixture();
  await f.trash();
  const row = f.row();
  const packed = path.join(row.gitDir, 'packed-refs');
  await Bun.write(packed, `${row.trash!.head} refs/worktree/retained\n`);
  f.clock.advance(7 * 86400000);
  await f.built.trash!.purge();
  expect(f.row().trash!.phase).toBe('held');
  expect(await readFile(packed, 'utf8')).toContain('refs/worktree/retained');
  await f.built.trash!.restore(f.target);
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
});

test.each(['unreadable', 'long-list', 'unsafe-name', 'endless-directories', 'outward-link'] as const)(
  'unknown private-ref evidence %s keeps trash restorable',
  async kind => {
    const f = await fixture();
    await f.trash();
    const row = f.row(),
      refs = path.join(row.gitDir, 'refs');
    await mkdir(refs, { recursive: true });
    const list = f.io.fileSystem.listDirectory.bind(f.io.fileSystem),
      type = f.io.fileSystem.type.bind(f.io.fileSystem);
    f.io.fileSystem.listDirectory = async folder => {
      if (folder === refs && kind === 'unreadable') throw new Error('private refs unreadable');
      if (folder === refs && kind === 'long-list') return Array.from({ length: 5000 }, () => 'unknown');
      if (folder === refs && kind === 'unsafe-name') return ['../outside'];
      if (folder.startsWith(refs) && kind === 'endless-directories') return ['nested'];
      return await list(folder);
    };
    if (kind === 'endless-directories')
      f.io.fileSystem.type = async folder => (folder.startsWith(refs) ? 'directory' : await type(folder));
    if (kind === 'outward-link') {
      const outside = path.join(f.parent, 'valuable-ref');
      await Bun.write(outside, 'kept');
      await symlink(outside, path.join(refs, 'retained'));
    }
    f.clock.advance(7 * 86400000);
    await f.built.trash!.purge();
    expect(f.row().trash!.phase).toBe('held');
    expect(await f.io.fileSystem.type(quarantinePath(row))).toBe('directory');
    await f.built.trash!.restore(f.target);
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
    if (kind === 'outward-link') expect(await readFile(path.join(f.parent, 'valuable-ref'), 'utf8')).toBe('kept');
  },
);

test('each purge chunk excludes a new ferret launch in the held checkout', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  const held = quarantinePath(f.row()),
    remove = f.io.fileSystem.removeTree;
  let attempts = 0;
  f.io.fileSystem.removeTree = async (target, identity, veto) =>
    await remove(target, identity, async relative => {
      await veto?.(relative);
      if (target === held) {
        attempts += 1;
        expect(
          await f.folders.launch(
            path.join(held, 'inside'),
            () => 'refused',
            async () => 'launched',
          ),
        ).toBe('refused');
      }
    });
  await f.built.trash!.purge();
  expect(attempts).toBeGreaterThan(0);
  expect(f.kept).toEqual([]);
  expect(f.row().removedAt).toBeString();
});

test('missing launch exclusion keeps a held checkout restorable', async () => {
  const f = await fixture(undefined, false);
  await f.trash();
  f.clock.advance(7 * 86400000);
  await f.built.trash!.purge();
  expect(f.row().trash!.phase).toBe('held');
  expect(f.kept.at(-1)).toContain('launch exclusion unavailable');
  await f.built.trash!.restore(f.target);
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
});

test('a crash preserves .gitignore until its ignored siblings are gone', async () => {
  const f = await fixture();
  await mkdir(path.join(f.target, 'node_modules'));
  await Bun.write(path.join(f.target, 'node_modules', 'a'), 'first');
  await Bun.write(path.join(f.target, 'node_modules', 'b'), 'remaining');
  await f.trash();
  const row = f.row(),
    held = quarantinePath(row),
    remove = f.io.fileSystem.removeTree;
  f.clock.advance(7 * 86400000);
  f.io.fileSystem.removeTree = async (target, identity, veto) =>
    await remove(target, identity, async relative => {
      await veto?.(relative);
      if (target === held && relative === path.join('node_modules', 'b')) throw new Error('simulated crash');
    });
  await f.built.trash!.purge();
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
  await f.build().trash!.purge();
  expect(f.row().removedAt).toBeString();
});

test.each(['edited', 'staged', 'untracked', '--assume-unchanged', '--skip-worktree'] as const)(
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
        await unlink(path.join(held, '.git'));
        throw new Error('crash');
      }
      return await remove(...args);
    };
    await f.built.trash!.purge();
    expect(f.row().trash!.phase).toBe('purging');
    f.io.fileSystem.removeTree = remove;
    const git = (...args: string[]) => setupGit(held, '--git-dir=' + f.row().gitDir, '--work-tree=.', ...args);
    if (kind === '--assume-unchanged' || kind === '--skip-worktree') await git('update-index', kind, 'README.md');
    const name = kind === 'untracked' ? 'new-note' : 'README.md';
    await Bun.write(path.join(held, name), 'new work after crash');
    if (kind === 'staged') await git('add', name);
    await f.build().trash!.purge();
    expect(await readFile(path.join(held, name), 'utf8')).toBe('new work after crash');
    expect(f.row().removedAt).toBeUndefined();
    expect(f.kept.length).toBeGreaterThan(1);
  },
);

test('a crash after checkout deletion but before its flag still finishes only the recorded metadata', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  const held = quarantinePath(f.row()),
    remove = f.io.fileSystem.removeTree;
  f.io.fileSystem.removeTree = async (...args) => {
    const result = await remove(...args);
    if (args[0] === held) throw new Error('crash before checkoutRemoved');
    return result;
  };
  await f.built.trash!.purge();
  expect(f.row().trash!.phase).toBe('purging');
  expect(f.row().trash!.identity.checkoutRemoved).not.toBe(true);
  expect(await f.io.fileSystem.type(held)).toBe('missing');
  f.io.fileSystem.removeTree = remove;
  await f.build().trash!.purge();
  expect(f.row().removedAt).toBeString();
  expect(await f.io.fileSystem.type(f.row().gitDir)).toBe('missing');
});

test('a crash after the owner marker unlink finishes metadata by its recorded directory identity', async () => {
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
  await f.built.trash!.purge();
  expect(f.row().trash!.identity.metadataCleanupStarted).toBe(true);
  f.io.fileSystem.removeTree = remove;
  await f.build().trash!.purge();
  expect(f.row().removedAt).toBeString();
  expect((await setupGit(f.repository.root, 'branch', '--list', 'finished')).trim()).toBe('finished');
});

test('an occupied original name leaves restore held, and listing never retries its refusal', async () => {
  const f = await fixture();
  await f.trash();
  await mkdir(f.target);
  await expect(f.built.trash!.restore(f.target)).rejects.toThrow();
  expect(f.row().trash!.phase).toBe('held');
  expect((await f.build().trash!.list())[0]!.phase).toBe('held');
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
});

test('moving only a project repository preserves trash and tells restore where the bytes remain', async () => {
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
    await f.build().trash!.purge();
    expect(await f.io.fileSystem.type(held)).toBe('directory');
    await expect(f.build().trash!.restore(f.target)).rejects.toThrow(held);
    expect(f.row().removedAt).toBeUndefined();
  } finally {
    await rename(moved, f.repository.root);
  }
});

test('an original name occupied at the inverse rename leaves a held refusal instead of a deferred restore', async () => {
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
  await f.build().trash!.purge();
  expect(f.row().trash!.phase).toBe('held');
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
});

test.each(['ferret', 'terminal'] as const)(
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
    await f.built.trash!.purge();
    expect(f.kept.at(-1)).toContain(kind === 'ferret' ? 'a ferret is inside' : 'a live terminal is inside');
    expect(await f.io.fileSystem.type(held)).toBe('directory');
  },
);

test('purge samples occupancy once per monotonic second while every delete veto still runs', async () => {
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
  await f.built.trash!.purge();
  expect(vetoes).toBe(6);
  expect(f.terminalSamples).toEqual([0, 1000, 2000]);
  expect(f.row().removedAt).toBeString();
});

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
  await f.built.trash!.purge();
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
    await f.built.trash!.purge();
    expect(f.kept.at(-1)).toContain(changed === 'locked' ? 'locked' : 'recorded trash identity');
    expect(await f.io.fileSystem.type(held)).toBe('directory');
  }
});

test.each(['entries', 'elapsed'] as const)(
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
    await f.built.trash!.purge();
    await other;
    expect(ran).toBe(true);
    expect(f.kept).toEqual([]);
    expect(walks).toBe(2);
    expect(f.row().removedAt).toBeString();
  },
);

test('after a purge queue handoff the registry is rechecked before the next unlink', async () => {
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
  await f.built.trash!.purge();
  await other;
  expect(f.kept.at(-1)).toContain('registry row changed');
  expect(await f.io.fileSystem.type(held)).toBe('directory');
});

test('a subtree moved outside during a handoff is never reached by the reopened walk', async () => {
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
  f.io.fileSystem.removeTree = async (target, identity, veto) => {
    if (target === held) walks += 1;
    return await remove(target, identity, async relative => {
      await veto?.(relative);
      if (target === held && relative === path.join('node_modules', 'cache', 'a') && moved === undefined) {
        moved = f.built.service.runExclusive(
          async () => await rename(path.join(held, 'node_modules', 'cache'), outside),
        );
        elapsed = 250;
      }
    });
  };
  await f.built.trash!.purge();
  await moved;
  expect(walks).toBeGreaterThan(1);
  expect(await readFile(path.join(outside, 'b'), 'utf8')).toBe('must remain outside');
  expect(f.kept).toEqual([]);
  expect(f.row().removedAt).toBeString();
});

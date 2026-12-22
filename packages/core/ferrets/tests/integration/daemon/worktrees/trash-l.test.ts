import { afterAll, expect, test } from 'bun:test';
import { mkdir, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { WorktreesFile } from '../../../../contract/index.ts';
import { buildWorktrees } from '../../../../daemon/modules/worktrees.ts';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering, saying } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
import type { WorktreeSessionFact } from '../../../../daemon/lib/worktrees/service.ts';
import type { ManagedWorktree } from '../../../../daemon/lib/worktrees/types.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

const yes = answering(async () => true);

function withJournalProbe(f: Awaited<ReturnType<typeof fixture>>, inspect: (row: ManagedWorktree) => void) {
  const port = f.state.port([WorktreesFile]);
  const wrapped = Object.create(port) as typeof port;
  wrapped.update = (async (file: Parameters<typeof port.update>[0], change: (current: never) => unknown) =>
    await port.update(file, ((current: never) => {
      const next = change(current) as { worktrees: readonly ManagedWorktree[] };
      inspect(next.worktrees[0]!);
      return next;
    }) as never)) as typeof port.update;
  return buildWorktrees({
    state: wrapped,
    clock: f.clock,
    io: f.io,
    sessions: async () => [],
    terminalRoots: async () => [],
    trashKept: (_path, reason) => f.kept.push(reason),
    stateHomeHolding: async () => undefined,
    processInUse: async () => false,
    newId: () => 'unused-token',
    withFerretMove: async <T>(folder: string, move: () => Promise<T>) => await f.folders.move(folder, move),
  });
}

test('r6 probe 1: a failed journal after the first real unlink cannot restore an incomplete checkout', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  let failed = false;
  const service = withJournalProbe(f, row => {
    if (row.trash?.phase === 'purging') {
      failed = true;
      throw new Error('disk full recording first unlink');
    }
  });
  await service.trash!.purge(yes);
  const held = quarantinePath(f.row());
  expect(failed).toBe(true);
  expect(existsSync(path.join(held, '.git'))).toBe(false);
  expect(f.row().trash?.phase).toBe('purge-pending');
  const response = await f
    .build()
    .routes['POST /v1/worktrees/restore']({
      request: { text: async () => JSON.stringify({ path: f.target }) },
    } as never)
    .catch((error: { status: number; message: string }) => {
      expect(error.message).toContain('may be incomplete');
      return { status: error.status };
    });
  expect(response.status).toBe(409);
  expect(f.row().trash?.phase).toBe('purge-pending');
  expect(existsSync(held)).toBe(true);
  expect(existsSync(f.target)).toBe(false);
});

test('r6 probe 2: a moved intact pending checkout keeps its live Git metadata', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  let allowed = true;
  const service = withJournalProbe(f, row => {
    if (row.trash?.phase === 'purge-pending') allowed = false;
  });
  await service.trash!.purge(saying(() => allowed));
  expect(allowed).toBe(false);
  expect(f.row().trash?.phase).toBe('purge-pending');
  const held = quarantinePath(f.row()),
    moved = `${held}-still-live`;
  await rename(held, moved);
  const head = await setupGit(moved, 'rev-parse', 'HEAD');
  expect(head.trim()).toBe(f.row().trash!.head);
  await f.build().trash!.purge(yes);
  expect(existsSync(f.row().gitDir)).toBe(true);
  expect(f.row().removedAt).toBeUndefined();
  expect(f.row().trash?.phase).toBe('purge-pending');
  expect(await setupGit(moved, 'rev-parse', 'HEAD')).toBe(head);
  expect(f.kept.length).toBeGreaterThan(0);
});

test.each(['edited', 'staged', 'untracked'] as const)(
  'pending restore preserves %s work after proving readable Git status',
  async kind => {
    const f = await fixture();
    await f.trash();
    f.clock.advance(7 * 86400000);
    let allowed = true;
    await withJournalProbe(f, row => {
      if (row.trash?.phase === 'purge-pending') allowed = false;
    }).trash!.purge(saying(() => allowed));
    const held = quarantinePath(f.row());
    const name = kind === 'untracked' ? 'new-note' : 'README.md';
    await Bun.write(path.join(held, name), 'valuable uncommitted work');
    if (kind === 'staged') await setupGit(held, 'add', name);
    await f.build().trash!.restore(f.target);
    expect(await readFile(path.join(f.target, name), 'utf8')).toBe('valuable uncommitted work');
    expect(f.row().trash).toBeUndefined();
    expect((await setupGit(f.target, 'status', '--porcelain')).trim()).not.toBe('');
  },
);

test('a failed root-removal receipt preserves metadata even after a durable first-unlink receipt', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  let failed = false;
  await withJournalProbe(f, row => {
    if (row.trash?.identity.checkoutRemoved) {
      failed = true;
      throw new Error('disk full recording root removal');
    }
  }).trash!.purge(yes);
  expect(failed).toBe(true);
  expect(f.row().trash?.identity.firstUnlinkDone).toBe(f.row().trash?.identity.checkout);
  expect(f.row().trash?.identity.checkoutRemoved).toBeUndefined();
  expect(existsSync(quarantinePath(f.row()))).toBe(false);
  await f.build().trash!.purge(yes);
  expect(existsSync(f.row().gitDir)).toBe(true);
  expect(f.row().removedAt).toBeUndefined();
});

test('a failed first unlink produces no deletion receipt and still permits an intact pending restore', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  const held = quarantinePath(f.row()),
    remove = f.io.fileSystem.removeTree;
  f.io.fileSystem.removeTree = async (...args) => {
    if (args[0] === held) {
      await args[2]?.('.git');
      args[4]?.();
      throw new Error('unlink refused by filesystem');
    }
    return await remove(...args);
  };
  await f.built.trash!.purge(yes);
  expect(f.row().trash?.phase).toBe('purge-pending');
  expect(f.row().trash?.identity.firstUnlinkDone).toBeUndefined();
  await f.build().trash!.restore(f.target);
  expect((await setupGit(f.target, 'status', '--porcelain')).trim()).toBe('');
});

test.each([
  ['checkoutRemoved', undefined],
  ['checkoutRemoved', '1:2'],
  ['metadataCleanupStarted', undefined],
] as const)('a journal with %s but firstUnlinkDone %j refuses and keeps the metadata', async (flag, receipt) => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  const port = f.state.port([WorktreesFile]);
  const state = await port.read(WorktreesFile);
  expect(state.ok).toBe(true);
  if (!state.ok || !state.value) return;
  await port.write(WorktreesFile, {
    ...state.value,
    worktrees: state.value.worktrees.map(row => ({
      ...row,
      trash: {
        ...row.trash!,
        identity: {
          ...row.trash!.identity,
          [flag]: true,
          ...(receipt === undefined ? {} : { firstUnlinkDone: receipt }),
        },
      },
    })),
  });
  await f.build().trash!.purge(yes);
  expect(existsSync(f.row().gitDir)).toBe(true);
  expect(f.row().removedAt).toBeUndefined();
  expect(f.row().trash).toBeDefined();
});

test('a pending restore whose checkout identity changed at the pin refuses as incomplete', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  let allowed = true;
  await withJournalProbe(f, row => {
    if (row.trash?.phase === 'purge-pending') allowed = false;
  }).trash!.purge(saying(() => allowed));
  expect(f.row().trash?.phase).toBe('purge-pending');
  const pin = f.io.pinner.pin;
  f.io.pinner.pin = async folder => ({ ...(await pin(folder)), identity: '0:0' });
  await expect(f.build().trash!.restore(f.target)).rejects.toThrow('may be incomplete');
  expect(f.row().trash?.phase).toBe('purge-pending');
  expect(existsSync(f.target)).toBe(false);
});

test.each([true, undefined])('unknown or positive process use %s refuses before intent', async use => {
  const f = await fixture();
  f.setProcess(use);
  await expect(f.trash()).rejects.toThrow('process use');
  expect(f.row().trash).toBeUndefined();
});

test.each(['live', 'shared', 'recent', 'missing', 'unknown'] as const)('keeps a %s ferret checkout', async kind => {
  const f = await fixture();
  const owner: WorktreeSessionFact = {
    id: 'ended',
    cwd: f.target,
    status: 'stopped',
    finishedAt: '2026-11-01T00:00:00.000Z',
    mode: 'auto',
    birth: 'agent',
  };
  const reviewed = await f.request();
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
  await expect(f.built.trash!.trash(reviewed, yes)).rejects.toThrow();
  expect(f.row().trash).toBeUndefined();
});

test.each(['index.lock', 'MERGE_HEAD', 'rebase-merge'])(
  'automatic trash keeps Git operation or lock %s',
  async name => {
    const f = await fixture();
    const request = await f.request();
    if (name === 'rebase-merge') await mkdir(path.join(f.row().gitDir, name));
    else await Bun.write(path.join(f.row().gitDir, name), 'busy');
    await expect(f.built.trash!.trash(request, yes)).rejects.toThrow();
    expect(f.row().trash).toBeUndefined();
  },
);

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

test.each(['checkout', 'git', 'common', 'string'] as const)('purge refuses a changed %s metadata pin', async kind => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  const pin = f.io.pinner.pin;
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
  await f.built.trash!.purge(yes);
  expect(closed).toBe(kind === 'checkout' ? 1 : 3);
  expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('directory');
});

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
});

test.each(
  (['held', 'purging'] as const).flatMap(phase =>
    (['ferret', 'terminal', 'unknown-roster', 'unknown-terminals'] as const).map(kind => [phase, kind] as const),
  ),
)('a %s purge rechecks held-folder %s', async (phase, kind) => {
  const f = await fixture();
  await f.trash();
  const row = f.row(),
    held = quarantinePath(row);
  if (phase === 'purging') {
    const state = JSON.parse(f.state.raw(WorktreesFile)!);
    state.worktrees[0].trash.phase = 'purging';
    f.state.plant(WorktreesFile, JSON.stringify(state));
  }
  if (kind === 'ferret') f.setSessions([{ id: 'visitor', cwd: path.join(held, 'inside'), status: 'running' }]);
  if (kind === 'terminal') f.setTerminals([path.join(held, 'inside')]);
  if (kind === 'unknown-roster') f.setSessions(undefined);
  if (kind === 'unknown-terminals') f.setTerminals(undefined);
  f.clock.advance(7 * 86400000);
  await f.build().trash!.purge(yes);
  expect(await f.io.fileSystem.type(held)).toBe('directory');
  expect(f.row().removedAt).toBeUndefined();
  expect(f.kept.length).toBeGreaterThan(0);
  expect(f.row().trash!.phase).toBe(phase);
  if (phase === 'held') {
    f.setSessions([]);
    f.setTerminals([]);
    await f.build().trash!.restore(f.target);
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
  }
});

test('a crash after the durable root-removal receipt still finishes only the recorded metadata', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  const held = quarantinePath(f.row()),
    remove = f.io.fileSystem.removeTree;
  f.io.fileSystem.removeTree = async (...args) => {
    const result = await remove(...args);
    if (args[0] === held) throw new Error('crash after the receipts');
    return result;
  };
  await f.built.trash!.purge(yes);
  expect(f.row().trash!.phase).toBe('purging');
  expect(f.row().trash!.identity.firstUnlinkDone).toBe(f.row().trash!.identity.checkout);
  expect(f.row().trash!.identity.checkoutRemoved).toBe(true);
  expect(await f.io.fileSystem.type(held)).toBe('missing');
  f.io.fileSystem.removeTree = remove;
  await f.build().trash!.purge(yes);
  expect(f.row().removedAt).toBeString();
  expect(await f.io.fileSystem.type(f.row().gitDir)).toBe('missing');
});

test('a purge whose authorization turns to no deletes nothing more', async () => {
  const f = await fixture();
  await mkdir(path.join(f.target, 'node_modules'));
  for (let at = 0; at < 600; at++) await Bun.write(path.join(f.target, 'node_modules', `m${at}`), 'x');
  await f.trash();
  f.clock.advance(7 * 86400000);
  const held = quarantinePath(f.row());
  let asked = 0;
  // Yes to the admission and the first proofs of the first chunk, then no: the second chunk's first proof refuses.
  await f.built.trash!.purge(answering(async () => ++asked <= 4));
  expect(asked).toBeGreaterThan(4);
  expect(f.row().removedAt).toBeUndefined();
  expect(f.row().trash).toBeDefined();
  expect(await f.io.fileSystem.type(held)).toBe('directory');
  // Off from the start: nothing is even read.
  const none = await fixture();
  await none.trash();
  none.clock.advance(7 * 86400000);
  await none.built.trash!.purge(answering(async () => false));
  expect(none.row().trash).toBeDefined();
  expect(await none.io.fileSystem.type(quarantinePath(none.row()))).toBe('directory');
});

test('only the first walk of a long purge inspects the whole tree; every reopened walk continues it', async () => {
  const f = await fixture();
  await mkdir(path.join(f.target, 'node_modules'));
  for (let at = 0; at < 600; at++) await Bun.write(path.join(f.target, 'node_modules', `m${at}`), 'x');
  await f.trash();
  f.clock.advance(7 * 86400000);
  const held = quarantinePath(f.row()),
    remove = f.io.fileSystem.removeTree,
    resumed: (true | undefined)[] = [];
  f.io.fileSystem.removeTree = async (...args) => {
    if (args[0] === held) resumed.push(args[3]);
    return await remove(...args);
  };
  await f.built.trash!.purge(yes);
  expect(f.row().removedAt).toBeDefined();
  expect(resumed.length).toBeGreaterThan(2);
  expect(resumed[0]).toBeUndefined();
  expect(resumed.slice(1).every(value => value === true)).toBe(true);
});

test('probe 1 move: permission revoked during any terminal read leaves the checkout in place', async () => {
  const clean = await fixture();
  const request = await clean.request();
  const before = clean.terminalSamples.length;
  await clean.built.trash!.trash(request, yes);
  const reads = clean.terminalSamples.length - before;
  for (let at = 1; at <= reads; at++) {
    const f = await fixture();
    const wanted = await f.request();
    const start = f.terminalSamples.length;
    let allowed = true;
    f.atTerminalRead(read => {
      if (read - start === at) allowed = false;
    });
    await f.built
      .trash!.trash(
        wanted,
        saying(() => allowed),
      )
      .catch(() => undefined);
    if (!allowed) expect([at, await f.io.fileSystem.type(f.target)]).toEqual([at, 'directory']);
  }
}, 120_000);

test('probe 1 purge: permission revoked during any terminal read unlinks nothing more', async () => {
  const setup = async () => {
    const f = await fixture();
    await mkdir(path.join(f.target, 'node_modules'));
    for (let n = 0; n < 5; n++) await Bun.write(path.join(f.target, 'node_modules', `f${n}`), 'x');
    await f.trash();
    f.clock.advance(7 * 24 * 60 * 60_000);
    return f;
  };
  const files = async (f: Awaited<ReturnType<typeof setup>>) =>
    [0, 1, 2, 3, 4].filter(n => existsSync(path.join(quarantinePath(f.row()), 'node_modules', `f${n}`))).length;
  const clean = await setup();
  const before = clean.terminalSamples.length;
  await clean.build().trash!.purge(yes);
  const reads = clean.terminalSamples.length - before;
  expect(reads).toBeGreaterThan(0);
  for (let at = 1; at <= reads; at++) {
    const f = await setup();
    const start = f.terminalSamples.length;
    let allowed = true;
    f.atTerminalRead(read => {
      if (read - start === at) allowed = false;
    });
    await f.build().trash!.purge(saying(() => allowed));
    // Nothing unlinked, and the checkout can still be restored: the irreversible journal phase was never written.
    if (!allowed) expect([at, await files(f), f.row().trash?.phase]).toEqual([at, 5, 'held']);
  }
}, 120_000);

test('a chunk runs at least as long as the pass that opened its walk, so looking at everything again stays linear', async () => {
  let elapsed = 0;
  const walks = async (pass: number) => {
    const f = await fixture({ elapsedMs: () => elapsed });
    await mkdir(path.join(f.target, 'node_modules'));
    for (let at = 0; at < 600; at++) await Bun.write(path.join(f.target, 'node_modules', `m${at}`), 'x');
    await f.trash();
    f.clock.advance(7 * 86400000);
    const held = quarantinePath(f.row()),
      remove = f.io.fileSystem.removeTree;
    let count = 0;
    f.io.fileSystem.removeTree = async (target, expected, veto, resumed, permit, receipt) => {
      if (target !== held) return await remove(target, expected, veto, resumed, permit, receipt);
      count++;
      let first = true;
      return await remove(
        target,
        expected,
        async relative => {
          // The kernel's pass over the tree takes `pass` before its first delete; each delete then takes one.
          elapsed += first ? pass : 1;
          first = false;
          await veto?.(relative);
        },
        resumed,
        permit,
        receipt,
      );
    };
    await f.built.trash!.purge(yes);
    expect(f.row().removedAt).toBeDefined();
    return count;
  };
  expect(await walks(0)).toBeGreaterThan(2);
  // A pass as slow as the whole tree's deletes: the one chunk takes them all.
  expect(await walks(10_000)).toBe(1);
}, 120_000);

test('probe: permission revoked while the purge journal write is in flight leaves the checkout restorable', async () => {
  const f = await fixture();
  await mkdir(path.join(f.target, 'node_modules'));
  for (let n = 0; n < 5; n++) await Bun.write(path.join(f.target, 'node_modules', `f${n}`), 'x');
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  const held = quarantinePath(f.row());
  const inside = (n: number) => path.join(held, 'node_modules', `f${n}`);
  let allowed = true;
  let journalWrites = 0;
  const port = f.state.port([WorktreesFile]);
  const wrapped = Object.create(port) as typeof port;
  // Real Git, real files: the permission is revoked as the journal update ENTERS the state port, before it applies.
  wrapped.update = (async (file: Parameters<typeof port.update>[0], change: (current: never) => unknown) =>
    await port.update(file, ((current: never) => {
      const next = change(current) as { worktrees: readonly ManagedWorktree[] };
      const trash = next.worktrees[0]?.trash;
      if (trash !== undefined && (trash.phase === 'purging' || trash.phase === 'purge-pending')) {
        journalWrites += 1;
        allowed = false;
      }
      return next;
    }) as never)) as typeof port.update;
  const service = buildWorktrees({
    state: wrapped,
    clock: f.clock,
    io: f.io,
    sessions: async () => [],
    terminalRoots: async () => [],
    trashKept: (_path, reason) => f.kept.push(reason),
    stateHomeHolding: async () => undefined,
    processInUse: async () => false,
    newId: () => 'unused-token',
    withFerretMove: async <T>(folder: string, move: () => Promise<T>) => await f.folders.move(folder, move),
  });
  await service.trash!.purge(saying(() => allowed));
  expect(journalWrites).toBeGreaterThan(0);
  expect(allowed).toBe(false);
  // Nothing was deleted, and the checkout is restorable: the row never says it is being purged.
  expect([0, 1, 2, 3, 4].filter(n => existsSync(inside(n))).length).toBe(5);
  expect(f.row().trash?.phase).toBe('purge-pending');
  // A pending outcome is exposed honestly; it must prove integrity to restore.
  expect((await f.build().trash!.list())[0]!.phase).toBe('purge-pending');
  await f.build().trash!.restore(f.target);
  expect(existsSync(path.join(f.target, 'node_modules', 'f0'))).toBe(true);
  expect(f.row().trash).toBeUndefined();
});

test('a purge that finds its journal still pending carries on, and flips to purging at its first delete', async () => {
  const f = await fixture();
  await mkdir(path.join(f.target, 'node_modules'));
  for (let n = 0; n < 3; n++) await Bun.write(path.join(f.target, 'node_modules', `f${n}`), 'x');
  await f.trash();
  f.clock.advance(7 * 24 * 60 * 60_000);
  // Revoked right after the journal landed: pending, nothing deleted.
  let allowed = true;
  const first = f.build();
  const held = quarantinePath(f.row());
  const remove = f.io.fileSystem.removeTree;
  f.io.fileSystem.removeTree = async (...args) =>
    args[0] === held
      ? await remove(
          args[0],
          args[1],
          async relative => {
            await args[2]?.(relative);
            if (f.row().trash?.phase === 'purge-pending') allowed = false;
          },
          args[3],
          args[4],
          args[5],
        )
      : await remove(...args);
  await first.trash!.purge(saying(() => allowed));
  expect(f.row().trash?.phase).toBe('purge-pending');
  f.io.fileSystem.removeTree = remove;
  const seen: string[] = [];
  f.io.fileSystem.removeTree = async (...args) => {
    if (args[0] === held)
      return await remove(
        args[0],
        args[1],
        async relative => {
          seen.push(f.row().trash?.phase ?? 'none');
          await args[2]?.(relative);
        },
        args[3],
        args[4],
        args[5],
      );
    return await remove(...args);
  };
  await f.build().trash!.purge(yes);
  // The row said pending until the first delete had run, and purging for every later one.
  expect(seen[0]).toBe('purge-pending');
  expect(seen.at(-1)).toBe('purging');
  expect(f.row().removedAt).toBeString();
});

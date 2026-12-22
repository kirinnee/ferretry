import { afterAll, expect, test } from 'bun:test';
import path from 'node:path';
import { readFile, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { WorktreesFile } from '../../../../contract/index.ts';
import { buildWorktrees } from '../../../../daemon/modules/worktrees.ts';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering, saying } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories, setupGit } from '../support/repository.ts';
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

test.concurrent('r6 probe 1: a failed journal after the first real unlink cannot restore an incomplete checkout', async () => {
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

test.concurrent('r6 probe 2: a moved intact pending checkout keeps its live Git metadata', async () => {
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

test.concurrent('pending restore preserves edited, staged and untracked work after proving readable Git status', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  let allowed = true;
  await withJournalProbe(f, row => {
    if (row.trash?.phase === 'purge-pending') allowed = false;
  }).trash!.purge(saying(() => allowed));
  const held = quarantinePath(f.row());
  const names = ['README.md', 'staged-note', 'new-note'];
  for (const name of names) await Bun.write(path.join(held, name), 'valuable uncommitted work');
  await setupGit(held, 'add', 'staged-note');
  await f.build().trash!.restore(f.target);
  for (const name of names) expect(await readFile(path.join(f.target, name), 'utf8')).toBe('valuable uncommitted work');
  expect(f.row().trash).toBeUndefined();
  expect((await setupGit(f.target, 'status', '--porcelain')).trim()).not.toBe('');
});

test.concurrent('a failed root-removal receipt preserves metadata even after a durable first-unlink receipt', async () => {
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

test.concurrent('a failed first unlink produces no deletion receipt and still permits an intact pending restore', async () => {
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

// One trashed world: each refused purge keeps everything, so the next row meets the same journal.
test.concurrent('a journal with checkoutRemoved or metadataCleanupStarted but no matching firstUnlinkDone refuses and keeps the metadata', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  const port = f.state.port([WorktreesFile]);
  const original = f.row().trash!.identity;
  for (const [flag, receipt] of [
    ['checkoutRemoved', undefined],
    ['checkoutRemoved', '1:2'],
    ['metadataCleanupStarted', undefined],
  ] as const) {
    const state = await port.read(WorktreesFile);
    expect(state.ok).toBe(true);
    if (!state.ok || !state.value) return;
    await port.write(WorktreesFile, {
      ...state.value,
      worktrees: state.value.worktrees.map(row => ({
        ...row,
        trash: {
          ...row.trash!,
          identity: { ...original, [flag]: true, ...(receipt === undefined ? {} : { firstUnlinkDone: receipt }) },
        },
      })),
    });
    await f.build().trash!.purge(yes);
    expect(existsSync(f.row().gitDir), `${flag} ${receipt}`).toBe(true);
    expect(f.row().removedAt).toBeUndefined();
    expect(f.row().trash).toBeDefined();
  }
});

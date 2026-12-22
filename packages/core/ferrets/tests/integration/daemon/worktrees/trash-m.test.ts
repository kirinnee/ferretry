import { afterAll, expect, test } from 'bun:test';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { WorktreesFile } from '../../../../contract/index.ts';
import { buildWorktrees } from '../../../../daemon/modules/worktrees.ts';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering, saying } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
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

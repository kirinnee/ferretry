import { afterAll, expect, test } from 'bun:test';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

const yes = answering(async () => true);

test('only the first walk of a long purge inspects the whole tree; every reopened walk continues it', async () => {
  // The chunk's length is read from the monotonic clock, so the test owns that clock: every delete takes one tick and the
  // purge slices itself the same way on a busy disk as on a quiet one.
  let elapsed = 0;
  const f = await fixture({ elapsedMs: () => elapsed });
  await mkdir(path.join(f.target, 'node_modules'));
  for (let at = 0; at < 600; at++) await Bun.write(path.join(f.target, 'node_modules', `m${at}`), 'x');
  await f.trash();
  f.clock.advance(7 * 86400000);
  const held = quarantinePath(f.row()),
    remove = f.io.fileSystem.removeTree,
    resumed: (true | undefined)[] = [];
  f.io.fileSystem.removeTree = async (target, expected, veto, resumedWalk, permit, receipt) => {
    if (target !== held) return await remove(target, expected, veto, resumedWalk, permit, receipt);
    resumed.push(resumedWalk);
    return await remove(
      target,
      expected,
      async relative => {
        elapsed += 1;
        await veto?.(relative);
      },
      resumedWalk,
      permit,
      receipt,
    );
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

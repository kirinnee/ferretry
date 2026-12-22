import { afterAll, expect, test } from 'bun:test';
import { mkdir, readFile, symlink } from 'node:fs/promises';
import path from 'node:path';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

const yes = answering(async () => true);

afterAll(cleanupTempDirectories);

test.concurrent.each(['unreadable', 'long-list', 'unsafe-name', 'endless-directories', 'outward-link'] as const)(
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
    await f.built.trash!.purge(yes);
    expect(f.row().trash!.phase).toBe('held');
    expect(await f.io.fileSystem.type(quarantinePath(row))).toBe('directory');
    await f.built.trash!.restore(f.target);
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
    if (kind === 'outward-link') expect(await readFile(path.join(f.parent, 'valuable-ref'), 'utf8')).toBe('kept');
  },
);

test.concurrent('each purge chunk excludes a new ferret launch in the held checkout', async () => {
  const f = await fixture();
  await f.trash();
  f.clock.advance(7 * 86400000);
  const held = quarantinePath(f.row()),
    remove = f.io.fileSystem.removeTree;
  let attempts = 0;
  f.io.fileSystem.removeTree = async (target, identity, veto, resumed, permit, receipt) =>
    await remove(
      target,
      identity,
      async relative => {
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
      },
      resumed,
      permit,
      receipt,
    );
  await f.built.trash!.purge(yes);
  expect(attempts).toBeGreaterThan(0);
  expect(f.kept).toEqual([]);
  expect(f.row().removedAt).toBeString();
});

test.concurrent('missing launch exclusion keeps a held checkout restorable', async () => {
  const f = await fixture(undefined, false);
  await f.trash();
  f.clock.advance(7 * 86400000);
  await f.built.trash!.purge(yes);
  expect(f.row().trash!.phase).toBe('held');
  expect(f.kept.at(-1)).toContain('launch exclusion unavailable');
  await f.built.trash!.restore(f.target);
  expect(await f.io.fileSystem.type(f.target)).toBe('directory');
});

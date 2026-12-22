import { afterAll, expect, test } from 'bun:test';
import path from 'node:path';
import { mkdir, rm } from 'node:fs/promises';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

const yes = answering(async () => true);

test.each(['index.lock', 'MERGE_HEAD', 'rebase-merge'])(
  'automatic trash keeps Git operation or lock %s',
  async name => {
    const f = await fixture();
    const request = await f.request();
    if (name === 'rebase-merge') await mkdir(path.join(f.row().gitDir, name));
    else await Bun.write(path.join(f.row().gitDir, name), 'busy');
    await expect(f.built.trash!.trash(request, yes)).rejects.toThrow();
    expect(f.row().trash).toBeUndefined();
    // Positive control: nothing in the way, the same review: the checkout IS trashed.
    await rm(path.join(f.row().gitDir, name), { recursive: true });
    await f.built.trash!.trash(request, yes);
    expect(f.row().trash).toBeDefined();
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
  // Positive control: with the real pinner the same purge removes what it refused above.
  f.io.pinner.pin = pin;
  await f.built.trash!.purge(yes);
  expect(f.row().removedAt).toBeString();
});

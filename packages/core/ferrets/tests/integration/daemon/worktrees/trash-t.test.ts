import { afterAll, expect, test } from 'bun:test';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

const yes = answering(async () => true);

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

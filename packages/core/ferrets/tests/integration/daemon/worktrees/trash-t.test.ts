import { afterAll, expect, test } from 'bun:test';
import path from 'node:path';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

const yes = answering(async () => true);

// One trashed world: a refused purge deletes nothing, and only the pinner it is handed differs between the rows.
test.concurrent('purge refuses a changed checkout, git, common or string metadata pin', async () => {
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
    await f.built.trash!.purge(yes);
    expect(closed, kind).toBe(kind === 'checkout' ? 1 : 3);
    expect(await f.io.fileSystem.type(quarantinePath(f.row())), kind).toBe('directory');
  }
  // Positive control: with the real pinner the same purge removes what it refused above.
  f.io.pinner.pin = pin;
  await f.built.trash!.purge(yes);
  expect(f.row().removedAt).toBeString();
});

// shard-1 keeps one refusal for a Git operation in flight, so git-gateway's throw for it stays covered in the group that owns the adapter.
test.concurrent('automatic trash keeps a Git operation in flight', async () => {
  const f = await fixture();
  const request = await f.request();
  await Bun.write(path.join(f.row().gitDir, 'MERGE_HEAD'), 'busy');
  await expect(f.built.trash!.trash(request, yes)).rejects.toThrow('Git operation or lock MERGE_HEAD');
  expect(f.row().trash).toBeUndefined();
});

import { afterAll, expect, test } from 'bun:test';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

test('a move whose authorization turns to no at any step leaves the checkout exactly where it was', async () => {
  let asked = 0;
  const full = await fixture();
  await full.built.trash!.trash(
    await full.request(),
    answering(async () => {
      asked++;
      return true;
    }),
  );
  // The queue admission, before the identity is recorded, and immediately before the rename.
  expect(asked).toBeGreaterThanOrEqual(3);
  for (let allowed = 0; allowed < asked; allowed++) {
    const f = await fixture();
    let calls = 0;
    await expect(
      f.built.trash!.trash(
        await f.request(),
        answering(async () => ++calls <= allowed),
      ),
    ).rejects.toThrow('no longer authorized');
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
    expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('missing');
    // Even a refusal after the journal (just before the rename) is settled at once: no row left moving, no git lock left on.
    expect(f.row().trash).toBeUndefined();
    expect((await f.trash()).phase).toBe('held');
  }
  // An answer that throws is a no, never a yes.
  const throwing = await fixture();
  await expect(
    throwing.built.trash!.trash(
      await throwing.request(),
      answering(async () => {
        throw new Error('blessings unreadable');
      }),
    ),
  ).rejects.toThrow('no longer authorized');
  expect(await throwing.io.fileSystem.type(throwing.target)).toBe('directory');
});

import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kernelCheckout } from '../../daemon/lib/checkout.ts';
import { kernelWorkingTree } from '../../daemon/lib/git-bundle.ts';
import { realKernel } from '../support/real-git.ts';
import { bytes, hostile } from '../support/hostile.ts';
import { targetWorld } from '../support/target.ts';
import { world } from '../support/world.ts';
import { FERRET } from '../support/fake-ferrets.ts';
import { FIRST_COMMIT, makeMemoryRepository, runOnMemoryGit } from '../support/memory-git.ts';

runOnMemoryGit();

test('the checkout adapter itself refuses file transport and removes only the quarantine it claimed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relocate-refusal-'));
  const folder = join(root, 'quarantine');
  await expect(kernelCheckout(realKernel()).prepare({ remote: 'file:///tmp/hostile.git' }, folder)).rejects.toThrow(
    'only an approved https or ssh',
  );
  expect(existsSync(folder)).toBe(false);
});

test('failed quarantine preparation reports a failed identity-bound cleanup and keeps the directory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relocate-cleanup-'));
  const folder = join(root, 'quarantine');
  const kernel = realKernel();
  let quarantine = '';
  const checkout = kernelCheckout({
    ...kernel,
    roots: {
      ...kernel.roots,
      root: (name, options) => ({
        ...kernel.roots.root(name, options),
        createDirectory: async path => {
          quarantine = path;
          const create = kernel.roots.root(name, options).createDirectory;
          if (create === undefined) throw new Error('missing creating handle');
          return await create(path);
        },
        remove: async () => {
          throw new Error('injected cleanup failure');
        },
      }),
    },
  });
  await expect(checkout.prepare({ remote: 'file:///tmp/hostile.git' }, folder)).rejects.toThrow('cleanup failed');
  expect(existsSync(quarantine)).toBe(true);
});

for (const unavailable of ['missing-inspector', 'unreadable-vault'] as const)
  test(`export refuses ${unavailable}, masks the diagnosis and recovers the stopped source`, async () => {
    const w = await world({
      redaction: {
        read: async work => {
          if (unavailable === 'unreadable-vault') throw new Error('private diagnostic must not leave');
          return await work({ text: text => text, cells: grid => grid, lines: lines => lines });
        },
      },
    });
    await expect(w.relocation.export(FERRET, (await w.offer()).offer)).rejects.toMatchObject({
      code: 'secret_check_failed',
      message: 'the daemon could not inspect the move for known secret values',
    });
    expect(w.ferrets.calls).toEqual(['stop:polite', 'resume']);
  });

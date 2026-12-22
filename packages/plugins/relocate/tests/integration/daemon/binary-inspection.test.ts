import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { kernelCheckout } from '../../../daemon/lib/checkout.ts';
import { kernelWorkingTree } from '../../../daemon/lib/git-bundle.ts';
import { git, makeRepository, realKernel } from '../../support/real-git.ts';

// The malformed-delta, mismatched-name and framing cases of the scanner itself are tests/unit/binary-patch.test.ts.

test('the decoded-patch scanner refuses when its read deadline expires during expansion', async () => {
  const fixture = makeRepository();
  const path = join(fixture.folder, 'asset.bin');
  writeFileSync(path, Buffer.alloc(64));
  git(fixture.folder, 'add', 'asset.bin');
  git(fixture.folder, 'commit', '-q', '-m', 'binary base');
  writeFileSync(path, Buffer.concat([Buffer.from([0]), Buffer.from('harmless binary edit')]));
  const real = realKernel();
  const original = kernelWorkingTree(real, fixture.folder);
  const changes = await original.changes(1024 * 1024);
  let afterBlob = 0;
  const tree = kernelWorkingTree(
    {
      ...real,
      clock: { ...real.clock, nowMs: () => (afterBlob === 0 || afterBlob++ === 1 ? 0 : 10_001) },
      spawn: {
        ...real.spawn,
        runBytes: async (program, args, options) => {
          const done = await real.spawn.runBytes(program, args, options);
          if (args.includes('blob')) afterBlob = 1;
          return done;
        },
      },
    },
    fixture.folder,
  );
  await expect(tree.inspect(() => {}, changes)).rejects.toThrow('expanded move exceeded its inspection limits');
});

test('checkout refuses a host without descriptor-bound directory creation before creating a quarantine', async () => {
  const fixture = makeRepository();
  const real = realKernel();
  const checkout = kernelCheckout({
    ...real,
    roots: {
      ...real.roots,
      root: (name, options) => ({ ...real.roots.root(name, options), createDirectory: undefined }),
    },
  });
  await expect(checkout.prepare({ repo: fixture.folder }, join(fixture.folder, '..', 'move'))).rejects.toThrow(
    'cannot be created with a bound identity',
  );
});

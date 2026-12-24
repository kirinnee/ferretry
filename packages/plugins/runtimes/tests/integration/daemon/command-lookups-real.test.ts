/**
 * The command lookups over REAL executables in a temp folder: the cache answers from what was looked up, forgets the least
 * recently used past its limit, looks again on a refresh; and the harness-aware lookup finds a harness in the folders an
 * installer writes to when the daemon's PATH never listed them.
 */
import { afterEach, describe, it } from 'bun:test';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { CommandCache } from '../../../daemon/adapters/command-cache.ts';
import { harnessAwareWhich } from '../../../daemon/adapters/harness-lookup.ts';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function folder(): Promise<string> {
  const root = await realpath(await mkdtemp(`${tmpdir()}/fy-lookups-`));
  roots.push(root);
  return root;
}

async function program(directory: string, name: string): Promise<string> {
  await mkdir(directory, { recursive: true });
  const file = join(directory, name);
  await writeFile(file, '#!/bin/sh\nexit 0\n');
  await chmod(file, 0o755);
  return file;
}

/** The kernel's `paths.which` shape over the real disk: the given directories first, then `path`. */
const whichIn =
  (path: string) =>
  async (name: string, options?: { readonly directories?: readonly string[] }): Promise<string | undefined> =>
    Bun.which(name, { PATH: [...(options?.directories ?? []), path].join(':') }) ?? undefined;

describe('the command cache over real executables', () => {
  it('should answer only what was primed, and see a tool installed since only after a refresh', async () => {
    // Arrange
    const bin = await folder();
    const cache = new CommandCache({ which: whichIn(bin) }, () => 1_000);
    await cache.prime(['later']);
    should(cache.which('later')).be.undefined();

    // Act
    const placed = await program(bin, 'later');
    await cache.prime(['later']);
    const stillCached = cache.which('later');
    await cache.refresh(['later']);

    // Assert
    should(stillCached).be.undefined();
    should(cache.which('later')).equal(placed);
    should(cache.which('never-primed')).be.undefined();
  });

  it('should forget the least recently used lookup past its limit', async () => {
    // Arrange
    const bin = await folder();
    const first = await program(bin, 'tool-0');
    const last = await program(bin, 'tool-299');
    const cache = new CommandCache({ which: whichIn(bin) }, () => 1_000);

    // Act: 300 names, more than it keeps.
    await cache.prime(Array.from({ length: 300 }, (_, index) => `tool-${index}`));

    // Assert: the oldest is forgotten (so no longer found); the newest is kept.
    should(cache.which('tool-0')).be.undefined();
    should(cache.which('tool-299')).equal(last);
    await cache.refresh(['tool-0']);
    should(cache.which('tool-0')).equal(first);
  });
});

describe('the harness-aware lookup over real folders', () => {
  it('should find a harness an installer wrote outside PATH, once PATH has missed', async () => {
    // Arrange
    const home = await folder();
    const onPath = await folder();
    const installed = await program(join(home, '.local', 'bin'), 'claude');
    let primed = 0;
    const which = harnessAwareWhich({
      which: whichIn(onPath),
      home: () => home,
      platform: {
        name: () => 'linux',
        prime: async () => {
          primed += 1;
        },
      },
    });

    // Act / Assert
    should(await which('claude')).equal(installed);
    should(primed).equal(1);
    should(await which('not-a-harness')).be.undefined();
    should(primed).equal(1);
  });

  it('should prefer the pinned copy, and give no answer, never the copy on PATH, when the look for it fails', async () => {
    // Arrange
    const home = await folder();
    const onPath = await folder();
    await program(onPath, 'claude');
    const pinned = await program(join(home, 'downloads'), 'claude');
    const make = (pin: (name: string) => Promise<string | undefined> | undefined) =>
      harnessAwareWhich({
        which: whichIn(onPath),
        home: () => home,
        platform: { name: () => 'linux', prime: async () => undefined },
        pinned: pin,
      });

    // Act / Assert
    should(await make(async () => pinned)('claude')).equal(pinned);
    const broken = make(() => {
      throw new Error('the pinned lookup broke');
    });
    await should(broken('claude')).be.rejectedWith('the pinned lookup broke');
    const cache = new CommandCache({ which: broken }, () => 1);
    await cache.prime(['claude']);
    should(cache.which('claude')).equal(undefined);
    should(cache.silent('claude')).equal('failed');
  });
});

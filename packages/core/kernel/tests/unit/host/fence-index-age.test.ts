import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { type FileIdentity, type HostFs, nodeFs } from '../../../host/adapters/node-fs.ts';
import { privateIndexOf } from '../../../host/fence-index.ts';

/**
 * A bind mount over one pinned file changes the inode behind its name without moving its folder's stamp, so a kept
 * child identity would stay wrong for as long as the folder stood still. A kept child identity therefore lives at most
 * 60 s from when it was read (the wall clock is injected: no case waits), and within that minute nothing is read again.
 */

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const REAL = nodeFs(() => 'age');
const INPUT = { pins: () => [], private: ['state/logins/credentials'] };
const MINUTE = 60_000;

/** An injected wall clock an hour past the disk's stamps (no folder is racy), FROZEN: it moves only when a case says so, forward or back. */
const clock = (): { readonly wall: () => bigint; readonly pass: (ms: number) => void } => {
  let ms = Date.now() + 3_600_000;
  return { wall: () => BigInt(ms) * 1_000_000n, pass: by => (ms += by) };
};

async function world() {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-fence-age-`));
  parents.push(parent);
  const home = `${parent}/home`;
  const file = `${home}/state/logins/credentials/L1/auth.json`;
  await mkdir(`${home}/state/logins/credentials/L1`, { recursive: true });
  await writeFile(file, 'private');
  const swapped = new Map<string, FileIdentity>();
  const reads = new Map<string, number>();
  const fs: HostFs = {
    ...REAL,
    identity: async path => {
      reads.set(path, (reads.get(path) ?? 0) + 1);
      return swapped.get(path) ?? (await REAL.identity(path));
    },
  };
  return {
    home,
    file,
    fs,
    reads: (path: string) => reads.get(path) ?? 0,
    /** The name now reaches another inode, as under a bind mount: the folder's own stamp does not move. */
    swap: async (path: string) => {
      const was = await REAL.identity(path);
      if (was === undefined) throw new Error('fixture file missing');
      swapped.set(path, { ...was, inode: was.inode + 1_000_000n });
    },
  };
}

const keyAt = async (index: ReturnType<typeof privateIndexOf>, file: string): Promise<string | undefined> =>
  (await index.snapshot()).places.find(place => place.path === file)?.key;

describe('FI-age a kept child identity is read again after a minute', () => {
  test('FI-age an inode swapped under an unchanged folder stamp is recognised after 60 s', async () => {
    const w = await world();
    const time = clock();
    const index = privateIndexOf(w.fs, await realpath(w.home), INPUT, { wall: time.wall });
    const before = await keyAt(index, w.file);
    expect(before).toBeDefined();
    await w.swap(w.file);

    time.pass(MINUTE + 1);
    const after = await keyAt(index, w.file);
    expect(after).toBeDefined();
    expect(after).not.toBe(before);
  });

  test('FI-age within the minute nothing is read again: the swap is not seen yet, and no identity is read', async () => {
    const w = await world();
    const time = clock();
    const index = privateIndexOf(w.fs, await realpath(w.home), INPUT, { wall: time.wall });
    const before = await keyAt(index, w.file);
    const read = w.reads(w.file);
    await w.swap(w.file);

    for (let step = 0; step < 5; step += 1) {
      time.pass(10_000);
      expect(await keyAt(index, w.file)).toBe(before);
    }
    expect(w.reads(w.file)).toBe(read);
  });

  test('FI-age after the read the minute starts again: one more read, then quiet for the next minute', async () => {
    const w = await world();
    const time = clock();
    const index = privateIndexOf(w.fs, await realpath(w.home), INPUT, { wall: time.wall });
    await keyAt(index, w.file);
    const first = w.reads(w.file);
    time.pass(MINUTE + 1);
    await keyAt(index, w.file);
    expect(w.reads(w.file)).toBe(first + 1);
    time.pass(30_000);
    await keyAt(index, w.file);
    expect(w.reads(w.file)).toBe(first + 1);
    time.pass(MINUTE);
    await keyAt(index, w.file);
    expect(w.reads(w.file)).toBe(first + 2);
  });
});

describe('FI-age a clock stepped back', () => {
  test('FI-age a step back of 30 minutes reads the kept identity again, and an inode swapped meanwhile is recognised', async () => {
    const w = await world();
    const time = clock();
    const index = privateIndexOf(w.fs, await realpath(w.home), INPUT, { wall: time.wall });
    const before = await keyAt(index, w.file);
    const read = w.reads(w.file);
    await w.swap(w.file);
    time.pass(-30 * MINUTE);
    expect(await keyAt(index, w.file)).not.toBe(before);
    expect(w.reads(w.file)).toBe(read + 1);
    // The minute starts again from the stepped-back time: quiet inside it.
    time.pass(30_000);
    await keyAt(index, w.file);
    expect(w.reads(w.file)).toBe(read + 1);
  });
});

describe('FI-age the same for a file kept in a member folder of a `*` collection', () => {
  test('FI-age a swapped inode in a member folder that is not resting is recognised after 60 s, and not before', async () => {
    const w = await world();
    const member = `${w.home}/state/ferrets/sessions/S1`;
    const file = `${member}/environment.json`;
    await mkdir(member, { recursive: true });
    await writeFile(file, 'private');
    const time = clock();
    const index = privateIndexOf(
      w.fs,
      await realpath(w.home),
      { pins: () => [], private: ['state/ferrets/sessions/*/environment.json'] },
      // The folder rests only after an hour here, so it is looked at on every look and its kept child ages.
      { wall: time.wall, bounds: { depth: 3, limit: 4096, coldAfterMs: 10 * 3_600_000 } },
    );
    const before = await keyAt(index, file);
    expect(before).toBeDefined();
    await w.swap(file);
    time.pass(MINUTE - 1);
    expect(await keyAt(index, file)).toBe(before);
    time.pass(1);
    expect(await keyAt(index, file)).not.toBe(before);
  });
});

describe('FI-age a resting member folder is read again when its slice comes round', () => {
  test('FI-age a swapped inode in a resting folder is recognised in its slice once the kept identity is 60 s old', async () => {
    const w = await world();
    const member = `${w.home}/state/ferrets/sessions/S1`;
    const file = `${member}/environment.json`;
    await mkdir(member, { recursive: true });
    await writeFile(file, 'private');
    const time = clock();
    // The default rest time (60 s) has long passed on this clock: the folder rests and is looked at only in its slice.
    const index = privateIndexOf(
      w.fs,
      await realpath(w.home),
      { pins: () => [], private: ['state/ferrets/sessions/*/environment.json'] },
      { wall: time.wall },
    );
    const before = await keyAt(index, file);
    await w.swap(file);
    time.pass(MINUTE - 1);
    expect(await keyAt(index, file)).toBe(before);
    time.pass(1);
    expect(await keyAt(index, file)).not.toBe(before);
  });
});

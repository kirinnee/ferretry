import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, openSync, renameSync, unlinkSync } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { err, ok } from '@ferretry/std';
import type { FencedPath, WorkFolders } from '../../../contract/bound.ts';
import type { RootHandle } from '../../../contract/ports.ts';
import { type HostFs, nodeFs } from '../../../host/adapters/node-fs.ts';
import { type DescriptorCalls, isSingleName } from '../../../host/adapters/pinned/descriptor-calls.ts';
import { RootError, rootsPortFor } from '../../../host/roots.ts';

/**
 * A file written in pieces (`RootHandle.pieces`): begin, write at offsets, hold what is there after a restart, finish
 * (check, move onto the name, sync), give up. The disk is real; the adapter seam is wrapped only to make a step fail.
 */

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const real = nodeFs(() => 'r');
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const sha = (value: Uint8Array): string => createHash('sha256').update(value).digest('hex');

interface World {
  readonly parent: string;
  readonly folder: string;
  readonly open: (change?: (disk: HostFs) => HostFs) => RootHandle;
  /** A root that is not the sessions one. */
  readonly other: (name: 'downloads' | 'fleet') => RootHandle;
}

/** The descriptor calls over `/proc/self/fd`, standing in for the C library's `openat`, `renameat`, … where no path reaches an open folder (macOS). */
const descriptorStandIn = (): DescriptorCalls => {
  const through = (fd: number, name: string): string => {
    if (!isSingleName(name)) throw Object.assign(new Error('EINVAL: name'), { code: 'EINVAL' });
    return `/proc/self/fd/${String(fd)}/${name}`;
  };
  return {
    openat: (fd, name, flags, mode) => openSync(through(fd, name), flags, mode),
    renameat: (from, fromName, to, toName) => renameSync(through(from, fromName), through(to, toName)),
    linkat: (from, fromName, to, toName) => linkSync(through(from, fromName), through(to, toName)),
    unlinkat: (fd, name) => unlinkSync(through(fd, name)),
    mkdirat: (fd, name, mode) => mkdirSync(through(fd, name), { mode }),
  };
};

/** A host that reaches no open folder by a path but has the descriptor calls: what macOS is, spelled on Linux. */
const macOsLike = (): HostFs =>
  nodeFs(() => 'r', { descriptorFolder: '/nonexistent-descriptor-folder', descriptorCalls: descriptorStandIn });

async function world(): Promise<World> {
  const parent = await mkdtemp(`${tmpdir()}/fy-root-pieces-`);
  parents.push(parent);
  // The sessions root, scoped to one ferret's own folder: the ONLY root that takes a file in pieces.
  const folder = `${parent}/home/state/ferrets/sessions/f1`;
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await mkdir(`${parent}/home/state/vault`, { recursive: true });
  await writeFile(`${parent}/home/state/vault/vault.key`, 'protected-fixture');
  const folders: WorkFolders = {
    folderOf: () => folder as FencedPath,
    check: (_ferret, path) => (path.startsWith(folder) ? ok(path as FencedPath) : err('outside')),
  };
  let counter = 0;
  const open = (change: (disk: HostFs) => HostFs = disk => disk): RootHandle =>
    rootsPortFor(
      change(real),
      { home: `${parent}/home`, plugin: 'ferrets', worktrees: `${parent}/worktrees` },
      ['sessions', 'downloads', 'fleet'],
      () => folders,
      {
        random: () => {
          counter += 1;
          return `t${String(counter)}`;
        },
      },
    ).root('sessions', { subfolder: 'f1' });
  const other = (name: 'downloads' | 'fleet'): RootHandle =>
    rootsPortFor(
      real,
      // The fleet root belongs to the runtimes plugin, the downloads root is free: each is held by a plugin that may.
      { home: `${parent}/home`, plugin: name === 'fleet' ? 'runtimes' : 'ferrets', worktrees: `${parent}/worktrees` },
      [name],
      () => folders,
    ).root(name);
  return { parent, folder, open, other };
}

const named = (root: RootHandle, relative: string): FencedPath => {
  const found = root.resolve(relative);
  if (!found.ok) throw new Error(`could not name ${relative}`);
  return found.value;
};

const pieces = (root: RootHandle) => {
  if (root.pieces === undefined) throw new Error('this root has no pieces');
  return root.pieces;
};

const refusal = async (run: () => Promise<unknown>): Promise<string | undefined> => {
  try {
    await run();
    return undefined;
  } catch (error) {
    return error instanceof RootError ? error.refusal : `other: ${String(error)}`;
  }
};

describe('only the sessions root takes a file in pieces', () => {
  test('a downloads root and a fleet root refuse begin, write, held, finish and abandon with read_only; sessions takes them', async () => {
    const { other, open } = await world();
    for (const name of ['downloads', 'fleet'] as const) {
      const root = other(name);
      const part = named(root, '.uploads/u1.part');
      const to = named(root, 'large/att_x/clip.mov');
      const check = { size: 1, sha256: sha(bytes('x')) };
      expect(await refusal(async () => await pieces(root).begin(part))).toBe('read_only');
      expect(await refusal(async () => await pieces(root).write(part, 0, bytes('x')))).toBe('read_only');
      expect(await refusal(async () => await pieces(root).held(part))).toBe('read_only');
      expect(await refusal(async () => await pieces(root).finish(part, to, check))).toBe('read_only');
      expect(await refusal(async () => await pieces(root).abandon(part))).toBe('read_only');
    }
    const sessions = open();
    expect(await pieces(sessions).begin(named(sessions, '.uploads/u1.part'))).toEqual({ outcome: 'begun' });
  });
});

describe('a file written in pieces', () => {
  test('begins private, takes pieces and finishes onto its name with nothing left behind', async () => {
    const { open, folder } = await world();
    const root = open();
    const part = named(root, '.uploads/u1.part');
    const to = named(root, 'large/att_x/clip.mov');
    expect(await pieces(root).begin(part)).toEqual({ outcome: 'begun' });
    expect(((await lstat(`${folder}/.uploads/u1.part`)).mode & 0o777).toString(8)).toBe('600');
    expect(await pieces(root).write(part, 0, bytes('hello '))).toEqual({ size: 6 });
    expect(await pieces(root).write(part, 6, bytes('world'))).toEqual({ size: 11 });
    const whole = bytes('hello world');
    expect(await pieces(root).finish(part, to, { size: 11, sha256: sha(whole) })).toEqual({ outcome: 'published' });
    expect(await readFile(`${folder}/large/att_x/clip.mov`, 'utf8')).toBe('hello world');
    expect(await readdir(`${folder}/.uploads`)).toEqual([]);
    expect(await pieces(root).held(part)).toBeUndefined();
  });

  test('a piece sent twice changes nothing', async () => {
    const { open, folder } = await world();
    const root = open();
    const part = named(root, '.uploads/u1.part');
    await pieces(root).begin(part);
    await pieces(root).write(part, 0, bytes('abc'));
    expect(await pieces(root).write(part, 0, bytes('abc'))).toEqual({ size: 3 });
    await pieces(root).write(part, 3, bytes('def'));
    expect(await pieces(root).write(part, 3, bytes('def'))).toEqual({ size: 6 });
    expect(await pieces(root).write(part, 0, bytes('abc'))).toEqual({ size: 6 });
    expect(await readFile(`${folder}/.uploads/u1.part`, 'utf8')).toBe('abcdef');
  });

  test('a piece at the wrong place leaves a gap and is refused, the file untouched', async () => {
    const { open, folder } = await world();
    const root = open();
    const part = named(root, '.uploads/u1.part');
    await pieces(root).begin(part);
    await pieces(root).write(part, 0, bytes('abc'));
    expect(await refusal(async () => await pieces(root).write(part, 5, bytes('zz')))).toBe('changed');
    expect(await refusal(async () => await pieces(root).write(part, -1, bytes('zz')))).toBe('outside');
    expect(await readFile(`${folder}/.uploads/u1.part`, 'utf8')).toBe('abc');
  });

  test('after a restart the new root holds what was written and goes on', async () => {
    const { open } = await world();
    const first = open();
    const part = named(first, '.uploads/u1.part');
    await pieces(first).begin(part);
    await pieces(first).write(part, 0, bytes('abc'));
    const second = open();
    expect(await pieces(second).held(part)).toEqual({ size: 3 });
    await pieces(second).write(part, 3, bytes('def'));
    const to = named(second, 'large/att_y/a.txt');
    expect(await pieces(second).finish(part, to, { size: 6, sha256: sha(bytes('abcdef')) })).toEqual({
      outcome: 'published',
    });
  });

  test('finish refuses a wrong size or hash and keeps the temp for another try', async () => {
    const { open, folder } = await world();
    const root = open();
    const part = named(root, '.uploads/u1.part');
    const to = named(root, 'large/att_z/a.txt');
    await pieces(root).begin(part);
    await pieces(root).write(part, 0, bytes('abc'));
    expect(await refusal(async () => await pieces(root).finish(part, to, { size: 4, sha256: sha(bytes('abc')) }))).toBe(
      'changed',
    );
    expect(await refusal(async () => await pieces(root).finish(part, to, { size: 3, sha256: sha(bytes('abd')) }))).toBe(
      'changed',
    );
    expect(await readFile(`${folder}/.uploads/u1.part`, 'utf8')).toBe('abc');
    await expect(lstat(`${folder}/large/att_z/a.txt`)).rejects.toThrow();
    expect(await pieces(root).finish(part, to, { size: 3, sha256: sha(bytes('abc')) })).toEqual({
      outcome: 'published',
    });
  });

  test('finish never replaces a file that is already there', async () => {
    const { open, folder } = await world();
    const root = open();
    const to = named(root, 'large/att_q/a.txt');
    await mkdir(`${folder}/large/att_q`, { recursive: true, mode: 0o700 });
    await writeFile(`${folder}/large/att_q/a.txt`, 'older');
    const part = named(root, '.uploads/u1.part');
    await pieces(root).begin(part);
    await pieces(root).write(part, 0, bytes('abc'));
    expect(await pieces(root).finish(part, to, { size: 3, sha256: sha(bytes('abc')) })).toEqual({ outcome: 'exists' });
    expect(await readFile(`${folder}/large/att_q/a.txt`, 'utf8')).toBe('older');
    expect(await pieces(root).held(part)).toEqual({ size: 3 });
  });

  test('begin twice says the name is taken; abandon removes and may be repeated', async () => {
    const { open, folder } = await world();
    const root = open();
    const part = named(root, '.uploads/u1.part');
    expect(await pieces(root).begin(part)).toEqual({ outcome: 'begun' });
    expect(await pieces(root).begin(part)).toEqual({ outcome: 'exists' });
    await pieces(root).abandon(part);
    await pieces(root).abandon(part);
    expect(await readdir(`${folder}/.uploads`)).toEqual([]);
    expect(await pieces(root).held(part)).toBeUndefined();
    expect(await pieces(root).held(named(root, 'nowhere/u2.part'))).toBeUndefined();
    await pieces(root).abandon(named(root, 'nowhere/u2.part'));
  });

  test('a link at the temp name is never followed', async () => {
    const { open, folder, parent } = await world();
    const root = open();
    await writeFile(`${parent}/outside.txt`, 'keep');
    await mkdir(`${folder}/.uploads`, { recursive: true, mode: 0o700 });
    await symlink(`${parent}/outside.txt`, `${folder}/.uploads/u1.part`);
    const part = named(root, '.uploads/u1.part');
    expect(await refusal(async () => await pieces(root).write(part, 0, bytes('overwritten')))).not.toBeUndefined();
    expect(await readFile(`${parent}/outside.txt`, 'utf8')).toBe('keep');
  });

  test('a temp with a second name is refused', async () => {
    const { open, folder, parent } = await world();
    const root = open();
    const part = named(root, '.uploads/u1.part');
    await pieces(root).begin(part);
    await link(`${folder}/.uploads/u1.part`, `${parent}/second-name`);
    expect(await refusal(async () => await pieces(root).write(part, 0, bytes('x')))).toBe('changed');
    expect(await refusal(async () => await pieces(root).held(part))).toBe('changed');
  });

  test('a full disk in the middle fails that piece only; the file is as it was and goes on after', async () => {
    const { open, folder } = await world();
    let full = false;
    const root = open(disk => ({
      ...disk,
      openDirectory: async path => {
        const opened = await disk.openDirectory(path);
        const openPiece = opened.openPiece;
        if (openPiece === undefined) return opened;
        return {
          ...opened,
          openPiece: async leaf => {
            const file = await openPiece(leaf);
            return {
              ...file,
              writeAt: async (offset, data) => {
                if (full) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
                await file.writeAt(offset, data);
              },
            };
          },
        };
      },
    }));
    const part = named(root, '.uploads/u1.part');
    await pieces(root).begin(part);
    await pieces(root).write(part, 0, bytes('abc'));
    full = true;
    await expect(pieces(root).write(part, 3, bytes('def'))).rejects.toThrow('ENOSPC');
    expect(await pieces(root).held(part)).toEqual({ size: 3 });
    full = false;
    await pieces(root).write(part, 3, bytes('def'));
    expect(await readFile(`${folder}/.uploads/u1.part`, 'utf8')).toBe('abcdef');
  });

  test('a host that reaches no open folder by a path refuses and writes nothing', async () => {
    const { open, folder } = await world();
    const begun = open();
    const part = named(begun, '.uploads/u1.part');
    await pieces(begun).begin(part);
    const root = open(disk => ({
      ...disk,
      openDirectory: async path => ({ ...(await disk.openDirectory(path)), openPiece: undefined }),
    }));
    expect(await refusal(async () => await pieces(root).write(part, 0, bytes('x')))).toBe('no_descriptor_reach');
    expect(await readFile(`${folder}/.uploads/u1.part`, 'utf8')).toBe('');
  });

  test('a read-only root offers no write', async () => {
    const { parent } = await world();
    const folders: WorkFolders = { folderOf: () => parent as FencedPath, check: () => err('outside') };
    const root = rootsPortFor(
      real,
      { home: `${parent}/home`, plugin: 'ferrets', worktrees: `${parent}/worktrees` },
      ['harness-history'],
      () => folders,
      {},
    ).root('harness-history', { subfolder: parent });
    const part = named(root, 'u1.part');
    expect(await refusal(async () => await pieces(root).begin(part))).toBe('read_only');
  });
});

describe('on a host that reaches no open folder by a path (macOS), the part is opened by the held folder', () => {
  test('begin, write at offsets, hold, finish: the same file as on Linux, through the folder’s own openat', async () => {
    const w = await world();
    const root = w.open(() => macOsLike());
    const part = named(root, 'up/part');
    const target = named(root, 'done/clip.bin');
    const whole = bytes('0123456789ab');
    expect(await pieces(root).begin(part)).toEqual({ outcome: 'begun' });
    expect((await pieces(root).write(part, 0, whole.subarray(0, 5)))?.size).toBe(5);
    expect((await pieces(root).write(part, 5, whole.subarray(5)))?.size).toBe(12);
    expect(await pieces(root).held(part)).toMatchObject({ size: 12 });
    expect(await pieces(root).finish(part, target, { size: 12, sha256: sha(whole) })).toEqual({ outcome: 'published' });
    expect(await readFile(`${w.folder}/done/clip.bin`, 'utf8')).toBe('0123456789ab');
    expect(await readdir(`${w.folder}/up`)).toEqual([]);
  });

  test('a write to a part that is not there never makes one, and a link in its place is not followed', async () => {
    const w = await world();
    const root = w.open(() => macOsLike());
    await mkdir(`${w.folder}/up`);
    const part = named(root, 'up/part');
    expect(await pieces(root).held(part)).toBeUndefined();
    expect(await refusal(async () => await pieces(root).write(part, 0, bytes('x')))).toBeDefined();
    expect(await readdir(`${w.folder}/up`)).toEqual([]);
    await writeFile(`${w.parent}/outside`, 'OUTSIDE');
    await symlink(`${w.parent}/outside`, `${w.folder}/up/part`);
    expect(await refusal(async () => await pieces(root).write(part, 0, bytes('x')))).toBeDefined();
    expect(await readFile(`${w.parent}/outside`, 'utf8')).toBe('OUTSIDE');
  });

  test('a host with no descriptor calls at all still refuses no_descriptor_reach, and writes nothing', async () => {
    const w = await world();
    const begun = w.open();
    const part = named(begun, 'up/part');
    await pieces(begun).begin(part);
    const blind = w.open(() =>
      nodeFs(() => 'r', {
        descriptorFolder: '/nonexistent-descriptor-folder',
        descriptorCalls: () => {
          throw new Error('the C library could not be loaded');
        },
      }),
    );
    expect(await refusal(async () => await pieces(blind).write(part, 0, bytes('x')))).toBe('no_descriptor_reach');
    expect(await readFile(`${w.folder}/up/part`, 'utf8')).toBe('');
  });
});

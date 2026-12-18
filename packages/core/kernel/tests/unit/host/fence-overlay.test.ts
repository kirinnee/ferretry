import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { err, ok } from '@ferretry/std';
import type { FencedPath, WorkFolders } from '../../../contract/bound.ts';
import type { FerretId } from '../../../contract/ids.ts';
import type { RootHandle, RootName } from '../../../contract/ports.ts';
import { type FileIdentity, type HostFs, nodeFs } from '../../../host/adapters/node-fs.ts';
import { checkHost } from '../../../host/check.ts';
import {
  OVERLAYFS_MAGIC,
  overlayCheckLines,
  overlayFenceNotes,
  unpinnableDevicesOf,
  unpinnableFolders,
} from '../../../host/fence-overlay.ts';
import { composePrivateFiles } from '../../../manifest/privacy.ts';
import { RootError, rootsPortFor } from '../../../host/roots.ts';
import { overlayDisk } from './private-files-overlay.ts';

/**
 * A disk whose FOLDER inode numbers are not persistent (§7.7, `fence-overlay.ts`): an overlayfs whose layers are on
 * different filesystems with `xino` off. A folder answers the overlay's own device and an inode the kernel made up, a
 * file answers the layer's device, and when the kernel drops a folder's in-memory inode the folder gets a NEW number.
 * That cannot be made without privilege in a unit test, so it is simulated at the disk seam, as `private-files-alias`
 * simulates a bind mount.
 */

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const REAL = nodeFs(() => 'r');
/** The overlay's own device: the one every folder under the box answers. */
const OVL = 9_000_001n;
const EXT4 = 0xef53n;
const ENV = 'environment.json';

interface Recycling {
  readonly fs: HostFs;
  /** The kernel dropped this folder's inode: the next look gets a new number. */
  evict(path: string): void;
  /** How many times the filesystem type was asked. */
  readonly typeCalls: () => number;
}

/** A bind mount of the folder `source` at `alias`: everything below the alias is the source, at the source's device and inode. */
function bind(base: HostFs, alias: string, source: string): HostFs {
  const toSource = <T>(value: T): T =>
    typeof value === 'string' && (value === alias || value.startsWith(`${alias}/`))
      ? (`${source}${value.slice(alias.length)}` as T)
      : value;
  return new Proxy(base, {
    get(target, key) {
      const member = (target as never)[key] as unknown;
      if (typeof member !== 'function' || key === 'symlink') return member;
      return async (...args: unknown[]) => {
        const answer = await (member as (...a: unknown[]) => Promise<unknown>).apply(target, args.map(toSource));
        return key === 'realpath' && typeof answer === 'string' && answer.startsWith(source)
          ? `${alias}${answer.slice(source.length)}`
          : answer;
      };
    },
  });
}

/**
 * `base`, as an overlay with split devices under `box`: a folder answers {@link OVL} and an inode it can be made to
 * change, a file answers its layer's device (`+ 7`, as `overlayDisk` does), and the filesystem type is overlayfs.
 * `uniform` makes the devices one (an `xino=on` or same-filesystem overlay); `type` is the number it answers.
 */
function recyclingOverlayDisk(
  base: HostFs,
  box: string,
  options: { readonly uniform?: boolean; readonly type?: bigint } = {},
): Recycling {
  const inodes = new Map<string, bigint>();
  let next = 5_000_000n;
  let typeCalls = 0;
  const under = (path: string): boolean => path === box || path.startsWith(`${box}/`);
  const inodeOf = (path: string): bigint => {
    let inode = inodes.get(path);
    if (inode === undefined) {
      inode = next;
      next += 1n;
      inodes.set(path, inode);
    }
    return inode;
  };
  const shifted = (path: string, found: FileIdentity): FileIdentity => {
    if (!under(path) || options.uniform === true) return found;
    if (found.kind === 'directory') return { ...found, device: OVL, inode: inodeOf(path) };
    if (found.kind === 'file') return { ...found, device: OVL + 7n };
    return found;
  };
  const fs: HostFs = {
    ...base,
    identity: async path => {
      const found = await base.identity(path);
      return found === undefined ? undefined : shifted(path, found);
    },
    openRead: async path => {
      const opened = await base.openRead(path);
      return { ...opened, identity: shifted(path, opened.identity) };
    },
    openDirectory: async path => {
      const opened = await base.openDirectory(path);
      return { ...opened, identity: shifted(path, opened.identity) };
    },
    filesystemType: async path => {
      typeCalls += 1;
      return under(path) ? (options.type ?? OVERLAYFS_MAGIC) : EXT4;
    },
  };
  return {
    fs,
    evict: path => void inodes.set(path, next++),
    typeCalls: () => typeCalls,
  };
}

const LIST = composePrivateFiles([
  { id: 'logins', privacy: { private: ['credentials'] } },
  { id: 'ferrets', privacy: { private: ['tokens.json', 'sessions/*/environment.json'] } },
]);

/** A home with one resting session folder that holds a credential and a note nothing declares private. */
async function layout() {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-fence-overlay-`));
  parents.push(parent);
  const home = `${parent}/home`;
  const work = `${parent}/work`;
  const agentHome = `${home}/state/codex/agent-homes/F1`;
  const target = `${home}/state/ferrets/sessions/s0001`;
  for (const folder of [home, `${home}/config`, work, agentHome, target]) await mkdir(folder, { recursive: true });
  await writeFile(
    `${home}/home.json`,
    JSON.stringify({ format: 1, createdBy: 'test', createdAt: '2026-12-18T00:00:00.000Z' }),
  );
  await writeFile(`${target}/${ENV}`, 'FAKE-credential');
  await writeFile(`${target}/notes.txt`, 'FAKE-note-held-only-by-the-folder-pin');
  for (const folder of [work, agentHome]) await writeFile(`${folder}/own.txt`, 'mine');
  return { parent, home, work, agentHome, target };
}
type Layout = Awaited<ReturnType<typeof layout>>;

const workFolders = (folder: string): WorkFolders => ({
  folderOf: () => folder as FencedPath,
  check: (_ferret, path) => (path.startsWith(folder) ? ok(path as FencedPath) : err('outside')),
});

const rootOf = (
  l: Layout,
  fs: HostFs,
  plugin: string,
  name: RootName,
  scope: { readonly ferret?: FerretId; readonly subfolder?: string },
): RootHandle =>
  rootsPortFor(fs, { home: l.home, plugin, worktrees: `${l.home}-worktrees` }, [name], () => workFolders(l.work), {
    random: () => 'r',
    privateFiles: LIST,
    // The longest interval there is: the snapshot is kept, so the test decides when the index looks again.
    privateRecheckMs: 5000,
  }).root(name, scope);

const ownerRoot = (l: Layout, fs: HostFs): RootHandle => rootOf(l, fs, 'codex', 'work', { ferret: 'F1' as FerretId });

const readOf = async (root: RootHandle, relative: string): Promise<string> => {
  const path = root.resolve(relative);
  if (!path.ok) return `unresolved:${path.error}`;
  try {
    return `served:${await root.readText(path.value)}`;
  } catch (error) {
    return error instanceof RootError ? `refused:${error.refusal}` : `error:${String(error)}`;
  }
};

describe('PF-overlay a home on an overlay that renumbers its folders fails closed', () => {
  test('PF-overlay F1: a bind mount of a session folder whose inode was recycled is refused, not served', async () => {
    const l = await layout();
    const disk = recyclingOverlayDisk(REAL, l.home);
    const alias = `${l.work}/alias`;
    await mkdir(alias, { recursive: true });
    const root = ownerRoot(l, bind(disk.fs, alias, l.target));
    // The first look pins the session folder by the inode it has now.
    expect(await readOf(root, 'own.txt')).toBe('served:mine');
    // The kernel recycles that folder's inode: its new number is the one the alias (a bind mount) answers, and the pin
    // names the old one. The note is held by nothing but the folder pin (it is not a declared private file).
    disk.evict(l.target);
    expect(await readOf(root, 'alias/notes.txt')).toBe('refused:fenced');
    // The control: the declared credential in it is held by its own file pin, and an ordinary file is unaffected.
    expect(await readOf(root, `alias/${ENV}`)).toBe('refused:fenced');
    expect(await readOf(root, 'own.txt')).toBe('served:mine');
  });

  test('PF-overlay an owner root whose base folder is on the overlay is refused; one on another disk is served', async () => {
    const onOverlay = await layout();
    const wide = recyclingOverlayDisk(REAL, onOverlay.parent);
    expect(await readOf(ownerRoot(onOverlay, wide.fs), 'own.txt')).toStartWith('refused:');
    const elsewhere = await layout();
    const narrow = recyclingOverlayDisk(REAL, elsewhere.home);
    expect(await readOf(ownerRoot(elsewhere, narrow.fs), 'own.txt')).toBe('served:mine');
  });

  test('PF-overlay an internal root inside the home on the overlay still reads its own folders', async () => {
    const l = await layout();
    const disk = recyclingOverlayDisk(REAL, l.home);
    const root = rootOf(l, disk.fs, 'codex', 'agent-homes', { subfolder: 'F1' });
    expect(await readOf(root, 'own.txt')).toBe('served:mine');
  });

  test('PF-overlay the F1 repro fails without the closed device (mutation guard)', async () => {
    // The same read as the repro with the overlay finding switched off: the stale pin lets the alias through. This is
    // what the repro looked like before the fence closed the device.
    const l = await layout();
    const disk = recyclingOverlayDisk(REAL, l.home);
    const blind: HostFs = { ...disk.fs, filesystemType: async () => EXT4 };
    const alias = `${l.work}/alias`;
    await mkdir(alias, { recursive: true });
    const root = ownerRoot(l, bind(blind, alias, l.target));
    expect(await readOf(root, 'own.txt')).toBe('served:mine');
    disk.evict(l.target);
    expect(await readOf(root, 'alias/notes.txt')).toStartWith('served:');
  });
});

describe('PF-overlay no false positive', () => {
  test('PF-overlay an overlay whose folders and files share a device (xino=on, one filesystem) is not closed', async () => {
    const l = await layout();
    const disk = recyclingOverlayDisk(REAL, l.home, { uniform: true });
    expect(await unpinnableFolders(disk.fs, l.home)).toEqual([]);
  });

  test('PF-overlay a disk that splits devices but is not an overlay (the existing overlayDisk) is not closed', async () => {
    const l = await layout();
    expect(await unpinnableFolders(overlayDisk(REAL), l.home)).toEqual([]);
    const typed: HostFs = { ...overlayDisk(REAL), filesystemType: async () => EXT4 };
    expect(await unpinnableFolders(typed, l.home)).toEqual([]);
  });

  test('PF-overlay the real disk the tests run on is not closed', async () => {
    const l = await layout();
    expect(await unpinnableFolders(REAL, l.home)).toEqual([]);
  });

  test('PF-overlay a disk without a filesystem type is not an overlay', async () => {
    const l = await layout();
    const bare: HostFs = { ...overlayDisk(REAL), filesystemType: undefined };
    expect(await unpinnableFolders(bare, l.home)).toEqual([]);
    expect(await overlayFenceNotes(bare, l.home)).toEqual([]);
  });
});

describe('PF-overlay what is found', () => {
  test('PF-overlay split devices on an overlay name the home, state and config folders and the device', async () => {
    const l = await layout();
    const disk = recyclingOverlayDisk(REAL, l.home);
    const found = await unpinnableFolders(disk.fs, l.home);
    expect(found.map(one => one.folder).sort()).toEqual([l.home, `${l.home}/config`, `${l.home}/state`].sort());
    expect(new Set(found.map(one => one.reason))).toEqual(new Set(['split-devices']));
    expect(new Set(found.map(one => one.device))).toEqual(new Set([OVL]));
  });

  test('PF-overlay an overlay with no file to compare against is unproven, and closed', async () => {
    const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-fence-overlay-`));
    parents.push(parent);
    const home = `${parent}/home`;
    await mkdir(home, { recursive: true });
    const disk = recyclingOverlayDisk(REAL, home);
    expect((await unpinnableFolders(disk.fs, home)).map(one => one.reason)).toEqual(['unproven']);
  });

  test('PF-overlay a filesystem type that cannot be read is unproven, and closed', async () => {
    const l = await layout();
    const disk = recyclingOverlayDisk(REAL, l.home);
    const failing: HostFs = {
      ...disk.fs,
      filesystemType: async () => {
        throw new Error('statfs failed');
      },
    };
    const found = await unpinnableFolders(failing, l.home);
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found.map(one => one.reason))).toEqual(new Set(['unproven']));
  });

  test('PF-overlay the answer is asked once per disk and home and shared by the fence and the doctor', async () => {
    const l = await layout();
    const disk = recyclingOverlayDisk(REAL, l.home);
    const first = await unpinnableDevicesOf(disk.fs, l.home);
    const asked = disk.typeCalls();
    expect(first).toEqual(new Set([OVL, OVL + 7n]));
    expect(await unpinnableDevicesOf(disk.fs, l.home)).toEqual(first);
    const notes = await overlayFenceNotes(disk.fs, l.home);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ plugin: 'kernel', state: 'fail' });
    expect(notes[0]?.detail).toContain('overlay filesystem');
    expect(notes[0]?.fix).toContain('xino=on');
    expect(disk.typeCalls()).toBe(asked);
  });
});

describe('PF-overlay fyd --check says it and stays read only', () => {
  const tree = async (folder: string): Promise<readonly string[]> =>
    (await readdir(folder, { recursive: true })).sort();

  test('PF-overlay the check prints the fence line, fails, and creates nothing', async () => {
    const l = await layout();
    const disk = recyclingOverlayDisk(REAL, l.home);
    const before = await tree(l.parent);
    const lines: string[] = [];
    const code = await checkHost({
      fs: disk.fs,
      home: l.home,
      host: '127.0.0.1',
      port: 0,
      daemonName: 'fyd',
      probe: async () => 'free',
      alive: () => false,
      say: line => void lines.push(line),
    });
    expect(code).toBe(1);
    const fence = lines.filter(line => line.startsWith('fence'));
    expect(fence).toHaveLength(1);
    expect(fence[0]?.slice(13).startsWith('!')).toBe(true);
    expect(fence[0]).toContain('xino=on');
    expect(await tree(l.parent)).toEqual(before);
  });

  test('PF-overlay the check on an ordinary disk prints no fence line and passes', async () => {
    const l = await layout();
    const lines: string[] = [];
    const code = await checkHost({
      fs: REAL,
      home: l.home,
      host: '127.0.0.1',
      port: 0,
      daemonName: 'fyd',
      probe: async () => 'free',
      alive: () => false,
      say: line => void lines.push(line),
    });
    expect(code).toBe(0);
    expect(lines.some(line => line.startsWith('fence'))).toBe(false);
    expect(overlayCheckLines([])).toEqual([]);
  });
});

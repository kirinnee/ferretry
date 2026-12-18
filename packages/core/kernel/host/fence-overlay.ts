import { basename, dirname, join } from 'node:path';
import { BEFORE_SUFFIX } from '../contract/home.ts';
import type { FileIdentity, HostFs } from './adapters/node-fs.ts';
import type { DoctorLine } from './host.ts';

/**
 * Where folder inode numbers are not persistent (§7.7, the private-files fence).
 *
 * The fence pins a folder by `(device, inode)`. Overlayfs gives a FOLDER the overlay's own device and an inode number
 * it makes up (`get_next_ino()`) when its layers are not on one filesystem and `xino` is off (or an inode overflows
 * it): kernel `Documentation/filesystems/overlayfs.rst`, "Inode properties". When the kernel drops that in-memory
 * inode and looks the folder up again, the folder answers a NEW number, the pin no longer names it, and an alias (a
 * bind mount) of the folder is served until the next look re-pins it. A file keeps the layer's real device and inode,
 * so the same disk answers a folder and the file in it with DIFFERENT devices: that split is the sign.
 *
 * THE RULE. A folder the fence pins is on an overlayfs (`statfs` type) AND answers a device that differs from the
 * device of a regular file inside it. Either alone is not enough: split devices alone also fire on an ordinary disk
 * where the witness is a bind-mounted file, and the type alone would close `xino=on` and same-filesystem overlays whose
 * folder inodes ARE persistent. No overlay, no witness found, or a type that cannot be read: only the last two are a
 * doubt, and every doubt fails closed (`unproven`).
 *
 * WHAT CLOSING MEANS. The fence closes that folder's device AND the devices of the files seen under it (`fence-index.ts`, an
 * extra `ClosedTree` whose path is the home; a file in an aliased folder is judged by its OWN device, so that one has to
 * be named too): every owner and work root refuses them, and every internal root inside the home keeps working.
 * Declared residuals are in docs/design/kernel-fence.md and docs/security/known-gaps.md.
 *
 * Read only: `lstat`, `readdir` and `statfs`, so `fyd --check` can ask too.
 */

/** `statfs` `f_type` of overlayfs (`OVERLAYFS_SUPER_MAGIC`). Linux only: macOS never answers it. */
export const OVERLAYFS_MAGIC = 0x794c7630n;

/** How many identities one device's search for a witness may look at. */
const WITNESS_LOOKS = 64;

/** The folders of the home that the fence holds beside the home itself: today's `NodeStateHomes([home, state, config])`. */
export const HOME_FOLDERS: readonly string[] = ['state', 'config'];

/** Why a folder's device cannot be trusted to keep its folder inode numbers. */
type UnpinnableReason = 'split-devices' | 'unproven';

/** A folder the fence pins, on a device where its pin may stop naming it. */
export interface UnpinnableFolder {
  readonly folder: string;
  readonly device: bigint;
  readonly reason: UnpinnableReason;
  /**
   * The devices the regular files under it answer with (the layer's): a file inside an aliased folder is judged by ITS
   * device, never its folder's, so a closed device that did not name them would let a read of it through.
   */
  readonly fileDevices: ReadonlySet<bigint>;
}

const isAbsent = (error: unknown): boolean => {
  const code = (error as { code?: string }).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

/** The folders the fence pins by their own identity: the real home, its `state` and `config`, and every `-before-` folder. */
async function pinnedFolders(fs: HostFs, real: string): Promise<readonly string[]> {
  const folders = [real];
  const name = basename(real);
  const parent = dirname(real);
  const listed = async (path: string): Promise<readonly string[]> =>
    await fs.list(path).catch((error: unknown) => {
      if (isAbsent(error)) return [];
      throw error;
    });
  const [siblings, stateEntries] = await Promise.all([listed(parent), listed(join(real, 'state'))]);
  for (const entry of siblings)
    if (entry.startsWith(`${name}-before-`) && BEFORE_SUFFIX.test(entry)) folders.push(join(parent, entry));
  for (const entry of stateEntries) if (BEFORE_SUFFIX.test(entry)) folders.push(join(real, 'state', entry));
  for (const folder of HOME_FOLDERS) {
    const place = await fs.realpath(join(real, folder)).catch((error: unknown) => {
      if (isAbsent(error)) return undefined;
      throw error;
    });
    if (place !== undefined) folders.push(place);
  }
  return folders;
}

/**
 * The devices of the regular files with one name below `folders` (their own entries first, then one level of subfolders
 * on the same device), looking at no more than {@link WITNESS_LOOKS} identities. Empty when there is no such file: the
 * disk is then unproven. A file with more than one name may be a file from anywhere and proves nothing.
 */
async function fileDevicesBelow(fs: HostFs, folders: readonly string[], device: bigint): Promise<ReadonlySet<bigint>> {
  let left = WITNESS_LOOKS;
  const devices = new Set<bigint>();
  const subfolders: string[] = [];
  const note = (found: FileIdentity | undefined, path: string, descend: boolean): void => {
    if (found?.kind === 'file' && found.links === 1) devices.add(found.device);
    else if (descend && found?.kind === 'directory' && found.device === device) subfolders.push(path);
  };
  for (const folder of folders) {
    for (const name of await fs.list(folder)) {
      if (left <= 0) return devices;
      left -= 1;
      const path = join(folder, name);
      note(await fs.identity(path), path, true);
    }
  }
  for (const folder of subfolders) {
    for (const name of await fs.list(folder)) {
      if (left <= 0) return devices;
      left -= 1;
      const path = join(folder, name);
      note(await fs.identity(path), path, false);
    }
  }
  return devices;
}

/**
 * The folders the fence pins for the home at `home` (a path that exists) that sit on a device whose folder inode
 * numbers are not persistent, and why. Empty on an ordinary disk, on macOS, and on an overlay whose folders and files
 * share a device. Nothing is kept: every call looks (the fence and the doctor read {@link unpinnableDevicesOf}).
 */
export async function unpinnableFolders(fs: HostFs, home: string): Promise<readonly UnpinnableFolder[]> {
  return await unpinnableUnder(fs, await fs.realpath(home));
}

async function unpinnableUnder(fs: HostFs, real: string): Promise<readonly UnpinnableFolder[]> {
  // Without the call this disk has no filesystem type to read: it is not an overlay (a macOS host, a test disk).
  if (fs.filesystemType === undefined) return [];
  const typeOf = fs.filesystemType.bind(fs);
  const identities = new Map<string, FileIdentity>();
  for (const folder of await pinnedFolders(fs, real)) {
    const identity = await fs.identity(folder);
    if (identity?.kind === 'directory') identities.set(folder, identity);
  }
  const byDevice = new Map<bigint, string[]>();
  for (const [folder, identity] of identities)
    byDevice.set(identity.device, [...(byDevice.get(identity.device) ?? []), folder]);
  const found: UnpinnableFolder[] = [];
  for (const [device, folders] of byDevice) {
    const closed = (reason: UnpinnableReason, files: ReadonlySet<bigint> = new Set()): void => {
      for (const folder of folders) found.push({ folder, device, reason, fileDevices: files });
    };
    let type: bigint;
    try {
      type = await typeOf(folders[0] as string);
    } catch {
      closed('unproven');
      continue;
    }
    if (type !== OVERLAYFS_MAGIC) continue;
    try {
      const files = await fileDevicesBelow(fs, folders, device);
      if (files.size === 0) closed('unproven');
      else if ([...files].some(file => file !== device)) closed('split-devices', files);
    } catch {
      closed('unproven');
    }
  }
  return found;
}

const MEMO = new WeakMap<HostFs, Map<string, Promise<readonly UnpinnableFolder[]>>>();

/**
 * What {@link unpinnableFolders} found for the home whose REAL path is `real`, asked once per disk and home and kept for
 * the process (a remount after boot is seen at the next restart): the fence, the boot log and the doctor read this one
 * answer. A failure to ask is not kept.
 */
function unpinnableOf(fs: HostFs, real: string): Promise<readonly UnpinnableFolder[]> {
  const homes = MEMO.get(fs) ?? new Map<string, Promise<readonly UnpinnableFolder[]>>();
  MEMO.set(fs, homes);
  const kept = homes.get(real);
  if (kept !== undefined) return kept;
  const asked = unpinnableUnder(fs, real);
  homes.set(real, asked);
  asked.catch(() => homes.delete(real));
  return asked;
}

/** The devices of the folders the fence pins that cannot be pinned by identity, for the home at `real`: what the fence closes. */
export async function unpinnableDevicesOf(fs: HostFs, real: string): Promise<ReadonlySet<bigint>> {
  return new Set((await unpinnableOf(fs, real)).flatMap(one => [one.device, ...one.fileDevices]));
}

/** What a person is told, naming the cause and what it costs. */
function sentenceOf(found: readonly UnpinnableFolder[]): string {
  const why = found.some(one => one.reason === 'split-devices')
    ? 'folders change their inode numbers (its layers are on different filesystems and xino is off)'
    : 'folders could not be shown to keep their inode numbers (no file to compare against, or the filesystem could not be read)';
  return (
    `The home is on an overlay filesystem whose ${why}, so the private-files fence cannot pin a folder there by ` +
    'identity: every folder grant and file read on that disk outside the home is refused.'
  );
}

const FIX =
  'Mount the overlay with xino=on, or set FY_HOME to a folder on another filesystem (a volume, a tmpfs or the host disk), then restart the daemon.';

/** The `fyd --check` line for what {@link unpinnableFolders} found: none when nothing is closed. A `!` line, so the check fails. */
export function overlayCheckLines(found: readonly UnpinnableFolder[]): readonly string[] {
  return found.length === 0 ? [] : [`fence        ! ${sentenceOf(found)} ${FIX}`];
}

/** The doctor's line for the same finding, from the memo the fence reads; empty on an ordinary disk. */
export async function overlayFenceNotes(fs: HostFs, home: string): Promise<readonly DoctorLine[]> {
  if (fs.filesystemType === undefined) return [];
  const real = await fs.realpath(home);
  const found = await unpinnableOf(fs, real);
  return found.length === 0 ? [] : [{ plugin: 'kernel', state: 'fail', detail: sentenceOf(found), fix: FIX }];
}

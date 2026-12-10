/**
 * Reading what an instance wrote into its own home (`~/.fy-try/<n>/home`, mounted read-write into the container). That
 * tree and every name in it belong to the container, so a name taken from it is checked before it is part of a host path,
 * and a file under it is read only after every folder on the way is shown to be a real folder.
 *
 * Race: the container can rename entries while the host walks. The walk is `lstat` of each folder (a real directory, owned
 * by this user, not a link), then the leaf is opened `O_NOFOLLOW|O_NONBLOCK` and judged by its own `fstat`; after the open
 * the descriptor must be the very file the path names NOW (same device and inode as `lstat`) and `realpath` of the path
 * must equal the slot home's real path plus the walked names. A folder swapped for a link between the steps either makes
 * the `realpath` differ or makes the inode differ, so the worst outcome is a refusal, or the bytes of a file the container
 * itself inside the slot home. A host file outside it cannot pass: a link is never followed, and a hard link to it is
 * refused (`nlink` must be 1).
 */
import { lstatSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { SLOT_YAML_MAX_BYTES, safeReadFile } from './login-files.ts';
import { tooLargeText } from './lib.ts';

/** The longest a name taken from a container may be, in bytes. */
export const ENTRY_NAME_MAX_BYTES = 128;

/**
 * A sentence when `name` is not ONE directory-entry name safe to put in a host path, else `undefined`. Refused: empty, over
 * 128 bytes, `.` or `..`, a `/` or `\`, NUL or any other control character.
 */
export function entryNameProblem(name: unknown, maxBytes: number = ENTRY_NAME_MAX_BYTES): string | undefined {
  if (typeof name !== 'string' || name === '') return 'the name is empty';
  if (Buffer.byteLength(name, 'utf8') > maxBytes) return `the name is over ${maxBytes} bytes`;
  if (name === '.' || name === '..') return 'the name is a dot entry';
  if (/[/\\]/u.test(name)) return 'the name holds a slash';
  if (/\p{Cc}/u.test(name)) return 'the name holds a control character';
  return undefined;
}

/** What reading one file under the slot home came to: its text, absence, or a sentence saying why it was refused. */
export type SlotRead =
  | { readonly kind: 'ok'; readonly text: string }
  | { readonly kind: 'missing' }
  | { readonly kind: 'refused'; readonly sentence: string };

const isRealFolder = (path: string, uid: number | undefined): 'ok' | 'missing' | 'refused' => {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    return (error as { code?: string }).code === 'ENOENT' ? 'missing' : 'refused';
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return 'refused';
  if (uid !== undefined && stat.uid !== uid) return 'refused';
  return 'ok';
};

/**
 * Read `<slotHome>/<folders…>/<file>`, where `folders` and `file` are fixed names or container-given ones. Every name is
 * checked with `entryNameProblem` first; `slotHome` and each folder must be a real folder owned by `uid`; the leaf is read
 * without following a link and capped at `maxBytes`. Never throws.
 */
export function readSlotFile(
  slotHomeDir: string,
  folders: readonly string[],
  file: string,
  maxBytes: number = SLOT_YAML_MAX_BYTES,
  uid: number | undefined = process.getuid?.(),
): SlotRead {
  for (const name of [...folders, file]) {
    // The leaf may carry an extension on top of a 128-byte id, so it gets the filesystem's own 255.
    const problem = entryNameProblem(name, name === file ? 255 : ENTRY_NAME_MAX_BYTES);
    if (problem !== undefined) return { kind: 'refused', sentence: `${JSON.stringify(name)}: ${problem}` };
  }
  let current = slotHomeDir;
  for (const folder of [undefined, ...folders]) {
    if (folder !== undefined) current = join(current, folder);
    const state = isRealFolder(current, uid);
    if (state === 'missing') return { kind: 'missing' };
    if (state === 'refused')
      return { kind: 'refused', sentence: `${current} is not a real folder of this user (a link or a file is there)` };
  }
  const path = join(current, file);
  let expected: string;
  try {
    expected = join(realpathSync(slotHomeDir), ...folders, file);
  } catch {
    return { kind: 'refused', sentence: `${slotHomeDir} could not be resolved` };
  }
  let before;
  try {
    before = lstatSync(path);
  } catch {
    return { kind: 'missing' };
  }
  const read = safeReadFile(path, maxBytes, open => open.dev === before.dev && open.ino === before.ino);
  if (read.kind === 'missing') return { kind: 'missing' };
  if (read.kind === 'tooLarge') return { kind: 'refused', sentence: tooLargeText(path) };
  if (read.kind === 'tampered') return { kind: 'refused', sentence: `${path} is not a plain file` };
  // After the read: the path still leads where it did, so no folder on the way was swapped for a link meanwhile.
  let after: string;
  try {
    after = realpathSync(path);
  } catch {
    return { kind: 'refused', sentence: `${path} changed while it was read` };
  }
  if (after !== expected) return { kind: 'refused', sentence: `${path} leads outside the slot home; it was not used` };
  return read;
}

/** The login yaml of runtime login `loginId` under a slot home: `<home>/config/logins/<loginId>.yaml`. */
export function readSlotLoginYaml(slotHomeDir: string, loginId: unknown): SlotRead {
  const problem = entryNameProblem(loginId);
  if (problem !== undefined) return { kind: 'refused', sentence: `login id ${JSON.stringify(loginId)}: ${problem}` };
  return readSlotFile(slotHomeDir, ['config', 'logins'], `${loginId as string}.yaml`);
}

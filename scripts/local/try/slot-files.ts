/**
 * Reading what an instance wrote into its own home (`~/.fy-try/<n>/home`, mounted read-write into the container). That
 * tree and every name in it belong to the container, so a name taken from it is checked before it is part of a host path,
 * and a file under it is read by walking down it BY FILE DESCRIPTOR.
 *
 * Race: the container can rename entries while the host walks (even `renameat2(RENAME_EXCHANGE)`, swapping a folder with a
 * link). Any check made through a PATH is a fresh lookup of every name in it, so a folder swapped for a link after a check is
 * followed by the next step; `lstat`-then-open and `realpath` re-checks were measured to let a file OUTSIDE the slot home
 * through in 2.8 % of 200,000 reads. So no step here looks a path up twice:
 *   1. the slot home is opened `O_DIRECTORY|O_NOFOLLOW` and judged by its own `fstat` (a directory owned by this user);
 *   2. each next folder is opened as `/proc/self/fd/<parent>/<name>` with `O_DIRECTORY|O_NOFOLLOW`: that path jumps straight
 *      to the folder already held open and looks up ONE name in it, which a link cannot satisfy (`ELOOP`/`ENOTDIR`); it is
 *      judged by its own `fstat` too, and the parent is closed;
 *   3. the leaf is opened the same way with `O_NOFOLLOW|O_NONBLOCK|O_NOCTTY` and judged by its own `fstat` (a plain file,
 *      `nlink` 1, within the cap), and the bytes are read from THAT descriptor only.
 * Whatever the container swaps meanwhile, each descriptor is a thing that was a real folder (or plain file) at the moment it
 * was opened and sat inside the folder before it, so the worst outcome is a refusal or the bytes of a file the container
 * itself wrote inside the slot home. A host file outside it cannot pass. Linux only (`/proc/self/fd`); where it is absent
 * every read is refused rather than done the unsafe way.
 */
import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { SLOT_YAML_MAX_BYTES, readFdBytes } from './login-files.ts';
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

const DIR_FLAGS = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const FILE_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY;

/** The path of entry `name` inside the already-open folder `fd`: one lookup, in that folder, whatever its name is now. */
const insideFd = (fd: number, name: string): string => `/proc/self/fd/${fd}/${name}`;

/** Thrown inside the walk to end it with a result. */
class Ended extends Error {
  constructor(readonly result: SlotRead) {
    super('slot read ended');
  }
}

const refuse = (sentence: string): Ended => new Ended({ kind: 'refused', sentence });

/** Open `path` with `flags`; an absent entry is `missing`, anything else (a link, a wrong kind, no permission) is a refusal. */
function openStep(path: string, flags: number, shown: string): number {
  try {
    return openSync(path, flags);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'ENOENT') throw new Ended({ kind: 'missing' });
    throw refuse(`${shown} is not a real folder or plain file of this user (a link or another kind is there)`);
  }
}

/**
 * Read `<slotHome>/<folders…>/<file>`, where `folders` and `file` are fixed names or container-given ones. Every name is
 * checked with `entryNameProblem` first; then the tree is walked by descriptor (see the module doc): `slotHome` and each
 * folder must be a real folder owned by `uid`, the leaf a plain single-link file within `maxBytes`. Never throws.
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
  const shown = [slotHomeDir, ...folders, file].join('/');
  const held: number[] = [];
  /** Close the folder held so far and hold `fd` instead; at most one descriptor is open between steps. */
  const hold = (fd: number): void => {
    for (const previous of held.splice(0)) closeSync(previous);
    held.push(fd);
  };
  const ownedBy = (fd: number, what: string): void => {
    const stat = fstatSync(fd);
    if (!stat.isDirectory()) throw refuse(`${what} is not a real folder of this user (a link or a file is there)`);
    if (uid !== undefined && stat.uid !== uid)
      throw refuse(`${what} is not a real folder of this user (not owned by it)`);
  };
  try {
    hold(openStep(slotHomeDir, DIR_FLAGS, slotHomeDir));
    ownedBy(held[0] as number, slotHomeDir);
    let walked = slotHomeDir;
    for (const folder of folders) {
      walked = `${walked}/${folder}`;
      const parent = held[0] as number;
      const next = openStep(insideFd(parent, folder), DIR_FLAGS, walked);
      hold(next);
      ownedBy(next, walked);
    }
    const leaf = openStep(insideFd(held[0] as number, file), FILE_FLAGS, shown);
    try {
      const stat = fstatSync(leaf);
      if (!stat.isFile() || stat.nlink !== 1) throw refuse(`${shown} is not a plain file`);
      if (stat.size > maxBytes) throw refuse(tooLargeText(shown));
      return { kind: 'ok', text: readFdBytes(leaf, stat.size).toString('utf8') };
    } finally {
      closeSync(leaf);
    }
  } catch (error) {
    if (error instanceof Ended) return error.result;
    return {
      kind: 'refused',
      sentence: `${shown} could not be read safely (${(error as { code?: string }).code ?? 'error'})`,
    };
  } finally {
    for (const fd of held.splice(0)) closeSync(fd);
  }
}

/** The login yaml of runtime login `loginId` under a slot home: `<home>/config/logins/<loginId>.yaml`. */
export function readSlotLoginYaml(slotHomeDir: string, loginId: unknown): SlotRead {
  const problem = entryNameProblem(loginId);
  if (problem !== undefined) return { kind: 'refused', sentence: `login id ${JSON.stringify(loginId)}: ${problem}` };
  return readSlotFile(slotHomeDir, ['config', 'logins'], `${loginId as string}.yaml`);
}

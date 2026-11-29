import { closeSync, constants, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import type { PinnedWorkingDirectory } from '../contract/pinned.ts';
import type { GitReadMetadata } from '../contract/ports.ts';
import type { PinRegistry } from './pins.ts';

/** The first subcommand, after Git's global options and their operands. */
export function gitCommandIndex(args: readonly string[]): number {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] as string;
    if (!arg.startsWith('-') || arg === '--') return index;
    if (['-c', '-C', '--config-env', '--git-dir', '--work-tree'].includes(arg)) index++;
  }
  return args.length;
}

/** A name must still reach the exact live object the plugin's root authorized, on Linux and POSIX alike. */
function heldDirectory(plugin: string, cwd: PinnedWorkingDirectory, pins?: Pick<PinRegistry, 'lookup'>): string {
  const pin = pins?.lookup(plugin, cwd);
  if (pin === undefined || (pin.authority !== 'read' && pin.authority !== 'write')) throw new Error('unowned pin');
  const root = pin.hold.root.rootReal;
  const actual = realpathSync.native(root);
  if (actual !== root) throw new Error('metadata path changed');
  const current = statSync(actual, { bigint: true });
  const held = (() => {
    if (pin.alias !== undefined) return statSync(pin.alias, { bigint: true });
    const restore = cwd.install();
    try {
      return statSync('.', { bigint: true });
    } finally {
      restore();
    }
  })();
  if (!current.isDirectory() || current.dev !== held.dev || current.ino !== held.ino)
    throw new Error('metadata identity changed');
  return actual;
}

/** Bounded, nonblocking and no-follow: a hostile commondir is never a FIFO, link or unbounded read. */
function commonPointer(directory: string): string | undefined {
  let fd: number;
  try {
    fd = openSync(`${directory}/commondir`, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined;
    throw error;
  }
  try {
    if (!fstatSync(fd).isFile()) throw new Error('invalid commondir');
    const buffer = Buffer.alloc(4097);
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    if (length === buffer.length) throw new Error('oversized commondir');
    return buffer.subarray(0, length).toString('utf8').trim();
  } finally {
    closeSync(fd);
  }
}

/** Global paths stay inside the cwd pin; only the exact separately held Git metadata can be outside it. */
export function gitReadPathsAllow(
  args: readonly string[],
  pinned: string,
  plugin: string,
  pins?: Pick<PinRegistry, 'lookup'>,
  metadata?: GitReadMetadata,
): boolean {
  try {
    let gitDirectory: string | undefined;
    if (metadata !== undefined) {
      gitDirectory = heldDirectory(plugin, metadata.gitDirectory, pins);
      const commonDirectory = heldDirectory(plugin, metadata.commonDirectory, pins);
      const pointer = commonPointer(gitDirectory);
      const common =
        pointer === undefined
          ? gitDirectory
          : realpathSync.native(isAbsolute(pointer) ? pointer : `${gitDirectory}/${pointer}`);
      if (common !== commonDirectory || commonPointer(commonDirectory) !== undefined) return false;
    }
    const paths: { readonly given: string; readonly metadata: boolean }[] = [];
    let cwd = pinned;
    let root: string | undefined;
    const resolve = (given: string): string => realpathSync.native(isAbsolute(given) ? given : `${cwd}/${given}`);
    const inside = (actual: string): boolean => {
      root ??= realpathSync.native(pinned);
      const rel = relative(root, actual);
      return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
    };
    for (let index = 0; index < args.length; index++) {
      const arg = args[index] as string;
      if (!arg.startsWith('-') || arg === '--') break;
      if (arg === '-c' || arg === '--config-env') {
        index++;
        continue;
      }
      if (arg.startsWith('-C')) {
        const given = arg === '-C' ? args[++index] : arg.slice(2);
        if (given === undefined) return false;
        if (given === '') continue;
        const actual = resolve(given);
        if (!inside(actual)) return false;
        cwd = actual;
      } else if (arg === '--git-dir' || arg === '--work-tree') {
        const given = args[++index];
        if (!given) return false;
        paths.push({ given, metadata: arg === '--git-dir' });
      } else if (arg.startsWith('--git-dir=') || arg.startsWith('--work-tree=')) {
        const given = arg.slice(arg.indexOf('=') + 1);
        if (given === '') return false;
        paths.push({ given, metadata: arg.startsWith('--git-dir=') });
      }
    }
    // Resolve against the FINAL -C directory, preserving symlink/.. traversal until native realpath.
    return paths.every(path => {
      const actual = resolve(path.given);
      return inside(actual) || (path.metadata && gitDirectory !== undefined && actual === gitDirectory);
    });
  } catch {
    return false;
  }
}

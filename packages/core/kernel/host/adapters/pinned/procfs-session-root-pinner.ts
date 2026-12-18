import { constants } from 'node:fs';
import { type FileHandle, lstat, open, opendir, readlink, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import {
  type ComponentIdentity,
  type FsEntryType,
  FsError,
  type PinnedDirectoryEntry,
  type PinnedFileKind,
  type PinnedFileProbe,
  type PinnedListing,
  type PinnedMetadata,
  type PinnedOpenOptions,
  type PinOptions,
  type PinnedRoot,
  type ByteWindow,
  type PinnedStat,
  type PinnedTarget,
  type SessionRootPinner,
  unsupportedPlatform,
  type WorkBudget,
} from '../../../contract/pinned.ts';
import {
  canonicalRel,
  componentIdentity,
  contains,
  direntType,
  SKIPPED_PER_ASK,
  errorCode,
  isMissing,
  leafErrorKind,
  leafKind,
  pinnedMetadata,
  probeSegments,
  refusedKind,
} from './pin-support.ts';

/**
 * Containment by DESCRIPTOR, which is the only containment this subsystem has.
 *
 * WHY NOT A PATHNAME. A validated path string is a claim about the past. `realpath` followed by
 * `open(pathname)` validates one walk and performs a second, and only the second decides which bytes are
 * served: swap an intermediate directory — or the configured cwd itself — for a symlink in between, and
 * the read lands outside the tree having passed containment, the denylist and the gitignore gate on a
 * path that no longer describes the bytes. Here the walk that validates IS the walk that serves. Each
 * component is opened `O_DIRECTORY|O_NOFOLLOW` from its already-open parent, so a component swapped
 * mid-walk fails (ELOOP or ENOTDIR) rather than redirecting us, and one swapped after we opened it
 * cannot affect the descriptor we already hold.
 *
 * WHY INTERIOR SYMLINKS ARE REFUSED OUTRIGHT rather than resolved-and-contained: it costs the ability to
 * browse through an in-tree symlinked directory, and buys a containment proof that does not depend on
 * winning a race.
 *
 * WHY THIS ONE IS LINUX-ONLY. The pin has to be handed to capabilities that only speak paths —
 * `opendir` and Git's working directory — and `/proc/<pid>/fd/<n>` is how a descriptor becomes such a
 * path. Falling back to the configured pathname would re-open the root-swap hole, so this
 * implementation refuses outright anywhere that alias does not exist. Elsewhere the composition root
 * chooses `PosixSessionRootPinner`, which reaches the same guarantee by installing the held directory
 * rather than by naming it; that route works on Linux too, and this one is kept because a plain path
 * alias needs no borrowing of anything global.
 *
 * ACCEPTED RESIDUAL RISKS.
 *
 *  - Hardlinks. A hardlink to a file outside the tree is indistinguishable from a normal file: it has no
 *    link to follow and no separate identity. The daemon and the agent run as the same user, so the
 *    agent can already read anything the daemon can.
 *  - A cwd swapped BEFORE a request begins is not an escape. The configured cwd then honestly names the
 *    other tree, and a viewer shows the tree its cwd names; every gate runs against that same tree. What
 *    the pin guarantees is COHERENCE — gates and bytes always come from one tree, never mixed.
 */

/** True on Linux, where `/proc/<pid>/fd/<n>` is a path alias for an open descriptor. */
const HAS_PROCFS_PIN = process.platform === 'linux';

function procPath(fd: number): string {
  return `/proc/${process.pid}/fd/${fd}`;
}

/** Was this component a symlink? Message fidelity only; the link is already refused. */
async function isSymlinkAt(lstatOf: typeof lstat, parentProcPath: string, segment: string): Promise<boolean> {
  try {
    return (await lstatOf(`${parentProcPath}/${segment}`)).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Which refusal does this symlink deserve — `escapes_root` or `not_a_file`?
 *
 * Purely cosmetic in security terms: the link is refused before this runs. Resolving here is therefore
 * safe, because it decides a MESSAGE and never whether bytes are served — it exists so an out-of-tree
 * link reports "points outside the session" rather than a flat "not a file".
 */
async function symlinkRefusal(
  rootReal: string,
  parentProcPath: string,
  segment: string,
  reportedPath: string,
): Promise<FsError> {
  try {
    const target = await realpath(`${parentProcPath}/${segment}`);
    if (!contains(rootReal, target))
      return new FsError('escapes_root', `path escapes the session root: ${reportedPath}`);
  } catch {
    // A broken link, or resolution raced: refused either way.
  }
  return new FsError('not_a_file', `symlinks are not served: ${reportedPath}`);
}

/** An object opened by the pinned walk, serving only from its own descriptor. */
class ProcfsPinnedTarget implements PinnedTarget {
  constructor(
    private readonly handle: FileHandle,
    readonly metadata: PinnedMetadata,
    readonly canonical: string,
    readonly identities: readonly ComponentIdentity[],
    private readonly rootReal: string,
  ) {}

  /**
   * Bytes of an ALREADY-OPEN regular file.
   *
   * Taking the handle rather than a path is the whole point: `stat` then `readFile` checks one path and
   * reads another, and everything in between can be replaced with a symlink pointing anywhere.
   */
  async read(maxBytes: number, window?: ByteWindow): Promise<Uint8Array | undefined> {
    const size = this.metadata.size;
    if (size > maxBytes) return undefined;
    const start = window === undefined ? 0 : Math.min(window.start, size);
    const bytes = new Uint8Array(window === undefined ? size : Math.min(window.length, size - start));
    let read = 0;
    while (read < bytes.byteLength) {
      const { bytesRead } = await this.handle.read(bytes, read, bytes.byteLength - read, start + read);
      if (bytesRead === 0) break; // truncated under us; serve what exists
      read += bytesRead;
    }
    return read === bytes.byteLength ? bytes : bytes.subarray(0, read);
  }

  async restat(): Promise<PinnedStat> {
    const now = await this.handle.stat({ bigint: true });
    return { identity: componentIdentity(now), size: Number(now.size), mtime: now.mtime.toISOString() };
  }

  /**
   * One level of an already-open directory.
   *
   * Streamed and stopped one dirent past the cap, so the advertised limit bounds real memory and latency.
   * A `readdir` would materialise all million entries of a `node_modules`-scale directory before the
   * slice, which makes the cap decorative and hands a token holder a cheap allocation amplifier.
   */
  async list(maxEntries: number, budget?: WorkBudget): Promise<PinnedListing> {
    const own = procPath(this.handle.fd);
    const kept: PinnedDirectoryEntry[] = [];
    let truncated = false;
    let skipped = 0;
    const dir = await opendir(own);
    try {
      for await (const dirent of dir) {
        if (kept.length >= maxEntries) {
          truncated = true; // one dirent past the cap is all we need to know
          break;
        }
        // A child nothing can show (a fifo, a socket, a device) is skipped before the budget is asked: skipping
        // costs no `lstat`, and asking for it would make how many entries a budget buys depend on the order the
        // filesystem lists them in (tmpfs lists newest first, ext4 by hash).
        // A folder of nothing but such children still stops: the budget is asked once every SKIPPED_PER_ASK of them.
        const type = direntType(dirent);
        if (type === undefined) {
          skipped += 1;
          if (skipped % SKIPPED_PER_ASK === 0 && budget?.expired() === true) {
            truncated = true;
            break;
          }
          continue;
        }
        // Asked before classifying rather than after, because classifying is what costs: a spent budget
        // must not buy one more `lstat` per remaining child of a directory holding thousands.
        if (budget?.expired() === true) {
          truncated = true;
          break;
        }
        kept.push(await this.classify(own, dirent.name, type));
      }
    } finally {
      // Breaking out of `for await` already closes the handle, and a second close then throws — or, in
      // Bun, returns undefined rather than a promise, so this cannot be a `.catch()`.
      try {
        await dir.close();
      } catch {
        // already closed by the iterator
      }
    }
    return { entries: kept, truncated };
  }

  async close(): Promise<void> {
    await this.handle.close().catch(() => undefined);
  }

  /**
   * Describe one child, resolved THROUGH this open directory rather than through a pathname.
   *
   * A symlink's own metadata is useless to a viewer; what matters is whether its target stays inside the
   * tree and what that target IS, since `alias -> .git` must be badged denied even though the name
   * `alias` is innocent.
   */
  private async classify(own: string, name: string, type: FsEntryType): Promise<PinnedDirectoryEntry> {
    const child = path.join(own, name);
    if (type !== 'symlink') {
      try {
        const metadata = await lstat(child);
        return { name, type, size: metadata.size, mtime: metadata.mtime.toISOString() };
      } catch (error) {
        if (!isMissing(error)) throw error;
        return { name, type };
      }
    }
    try {
      const linkReal = await realpath(child);
      if (!contains(this.rootReal, linkReal)) return { name, type, escapes: true };
      const metadata = await stat(linkReal);
      const target = canonicalRel(this.rootReal, linkReal);
      return { name, type, size: metadata.size, mtime: metadata.mtime.toISOString(), ...(target ? { target } : {}) };
    } catch (error) {
      if (!isMissing(error)) throw error;
      return { name, type, escapes: true }; // a broken link: nothing to serve either way
    }
  }
}

/**
 * Many regular-file questions against one pin, sharing every directory walk between them.
 *
 * The same chain as the POSIX probe, held as handles: the directories last walked stay open, a sibling
 * re-walks nothing and a cousin closes back to the shared ancestor. The leaf is described by `lstat`
 * through its held parent's descriptor alias, so a link at the leaf reports as a link and is never
 * followed — and a regular file the daemon may not read is listed rather than opened, for the same
 * reason the POSIX probe gives.
 */
class ProcfsFileProbe implements PinnedFileProbe {
  private readonly chain: { readonly name: string; readonly handle: FileHandle }[] = [];
  /** The last directory that refused, so its remaining children cost no second walk. */
  private refused: { readonly directory: string; readonly kind: PinnedFileKind } | undefined;
  private closed = false;

  constructor(
    private readonly rootPath: string,
    private readonly step: (from: string, segment: string, reported: string) => Promise<FileHandle>,
  ) {}

  async classify(rels: readonly string[], budget?: WorkBudget): Promise<readonly PinnedFileKind[]> {
    if (this.closed) throw new Error('the file probe is closed');
    const kinds: PinnedFileKind[] = [];
    for (const rel of rels) {
      if (budget?.expired() === true) break;
      const split = probeSegments(rel);
      if (split === undefined) {
        kinds.push('unsupported');
        continue;
      }
      const reached = await this.reach(split.directories);
      if (!('from' in reached)) {
        kinds.push(reached.kind);
        continue;
      }
      try {
        kinds.push(leafKind(await lstat(`${reached.from}/${split.leaf}`)));
      } catch (error) {
        kinds.push(leafErrorKind(error));
      }
    }
    return kinds;
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.release(0);
  }

  /** Holds the chain open down to `directories`, or names why it could not be reached. */
  private async reach(
    directories: readonly string[],
  ): Promise<{ readonly from: string } | { readonly kind: PinnedFileKind }> {
    const key = directories.join('/');
    const refused = this.refused;
    if (refused !== undefined && (key === refused.directory || key.startsWith(`${refused.directory}/`)))
      return { kind: refused.kind };
    let kept = 0;
    while (kept < this.chain.length && kept < directories.length && this.chain[kept]?.name === directories[kept])
      kept += 1;
    await this.release(kept);
    for (const [depth, segment] of directories.entries()) {
      if (depth < kept) continue;
      const parent = this.chain.at(-1);
      const reported = directories.slice(0, depth + 1).join('/');
      try {
        const handle = await this.step(
          parent === undefined ? this.rootPath : procPath(parent.handle.fd),
          segment,
          reported,
        );
        this.chain.push({ name: segment, handle });
      } catch (error) {
        this.refused = { directory: reported, kind: refusedKind(error) };
        return { kind: this.refused.kind };
      }
    }
    const top = this.chain.at(-1);
    return { from: top === undefined ? this.rootPath : procPath(top.handle.fd) };
  }

  /** Closes every held directory deeper than `depth`. The root itself belongs to the pin and stays. */
  private async release(depth: number): Promise<void> {
    while (this.chain.length > depth) {
      await this.chain
        .pop()
        ?.handle.close()
        .catch(() => undefined);
    }
  }
}

/** A session root held open, plus the component walk that is the only way to reach anything beneath it. */
class ProcfsPinnedRoot implements PinnedRoot {
  constructor(
    private readonly handle: FileHandle,
    readonly rootReal: string,
    private readonly lstatOf: typeof lstat = lstat,
  ) {}

  get policyCwd(): string {
    return procPath(this.handle.fd);
  }

  async open(rel: string, options: PinnedOpenOptions = {}): Promise<PinnedTarget> {
    const segments = rel === '' ? [] : rel.split('/');
    let current = await open(this.policyCwd, constants.O_RDONLY | constants.O_DIRECTORY);
    let metadata = await current.stat({ bigint: true });
    const identities: ComponentIdentity[] = [componentIdentity(metadata)];
    const walked: string[] = [];

    try {
      for (const [index, segment] of segments.entries()) {
        const isLeaf = index === segments.length - 1;
        const wantDirectory = !isLeaf || options.wantDirectory === true;
        const next = await this.step(procPath(current.fd), segment, [...walked, segment].join('/'), rel, wantDirectory);
        // Adopt the new handle BEFORE describing it. The outer catch closes whatever `current` holds, so a
        // failing `fstat` needs no error path of its own and cannot leak a descriptor.
        await current.close().catch(() => undefined);
        current = next;
        metadata = await current.stat({ bigint: true });
        walked.push(segment);
        identities.push(componentIdentity(metadata));
      }
      return new ProcfsPinnedTarget(current, pinnedMetadata(metadata), walked.join('/'), identities, this.rootReal);
    } catch (error) {
      await current.close().catch(() => undefined);
      throw error;
    }
  }

  probe(): PinnedFileProbe {
    return new ProcfsFileProbe(
      this.policyCwd,
      async (from, segment, reported) => await this.step(from, segment, reported, reported, true),
    );
  }

  async close(): Promise<void> {
    await this.handle.close().catch(() => undefined);
  }

  /**
   * Open ONE component from its already-open parent, never following a link.
   *
   * `ELOOP` means the component IS a symlink and we refused to follow it. `ENOTDIR` where a directory was
   * required is either a plain file mid-path or — with `O_DIRECTORY|O_NOFOLLOW` — a symlink TO a
   * directory, which the kernel reports as `ENOTDIR` rather than `ELOOP`. Both are the swap losing, which
   * is the point; the `lstat` only decides which refusal to name.
   */
  private async step(
    from: string,
    segment: string,
    reported: string,
    rel: string,
    wantDirectory: boolean,
  ): Promise<FileHandle> {
    try {
      const flags = constants.O_RDONLY | constants.O_NOFOLLOW | (wantDirectory ? constants.O_DIRECTORY : 0);
      return await open(`${from}/${segment}`, flags);
    } catch (error) {
      const code = errorCode(error);
      if (code === 'ELOOP') throw await symlinkRefusal(this.rootReal, from, segment, reported);
      if (code === 'ENOTDIR' && wantDirectory) throw await this.notADirectory(from, segment, reported);
      if (isMissing(error)) throw new FsError('not_found', `no such path: ${rel}`);
      throw error;
    }
  }

  private async notADirectory(from: string, segment: string, reported: string): Promise<FsError> {
    if (await isSymlinkAt(this.lstatOf, from, segment))
      return await symlinkRefusal(this.rootReal, from, segment, reported);
    return new FsError('not_a_directory', `not a directory: ${reported}`);
  }
}

/**
 * Pins a session cwd by opening it once and holding the descriptor.
 *
 * `O_NOFOLLOW` is deliberately NOT used on the root itself: a session cwd may legitimately be reached
 * through a symlink (`~/Workspace` pointing elsewhere is ordinary), and the root is configured by the
 * daemon rather than supplied by a request. What matters is that whatever it resolves to is pinned ONCE
 * and never re-walked.
 */
export class ProcfsSessionRootPinner implements SessionRootPinner {
  /** `lstatOf` is the one call a swap can lose a race inside, so a caller can supply a losing one. */
  constructor(private readonly lstatOf: typeof lstat = lstat) {}

  async pin(cwd: string, options: PinOptions = {}): Promise<PinnedRoot> {
    // A security precondition, not an optimisation: listings, Git and the component walk all need a path
    // alias for an already-open descriptor, and using `cwd` as a fallback would validate one tree and
    // serve another after a rename or symlink swap.
    if (!HAS_PROCFS_PIN) throw unsupportedPlatform(process.platform);

    const handle = await this.openRoot(cwd);
    try {
      // Read the identity of the object we actually HOLD, not of the name we were given.
      const rootReal = await readlink(procPath(handle.fd));
      const metadata = await handle.stat();
      if (!metadata.isDirectory()) throw new FsError('not_a_directory', 'session cwd is not a directory');
      // The chokepoint every entry point shares, so a denied root is refused for listings, content, diffs
      // and changes alike.
      if (options.refuseRoot?.(rootReal) === true) throw new FsError('denied', 'session cwd is not served');
      return new ProcfsPinnedRoot(handle, rootReal, this.lstatOf);
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    }
  }

  private async openRoot(cwd: string): Promise<FileHandle> {
    try {
      return await open(cwd, constants.O_RDONLY | constants.O_DIRECTORY);
    } catch (error) {
      // `ENOTDIR` from `O_DIRECTORY` means it exists but is not a directory.
      if (errorCode(error) === 'ENOTDIR') throw new FsError('not_a_directory', 'session cwd is not a directory');
      if (isMissing(error)) throw new FsError('not_found', `session cwd is not available: ${cwd}`);
      throw error;
    }
  }
}

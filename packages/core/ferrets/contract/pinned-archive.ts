import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { milliseconds, seconds } from '@ferretry/std';

/** One release archive a plugin pins: the exact address, its size in bytes and its SHA-256 (hex). */
export interface PinnedArchive {
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

/**
 * How far a download is, as it goes: the bytes received so far and the total the pin names. Told after every chunk, so the one that
 * shows it asks for at most a few reads a second; it can never fail the download (a throw inside it is dropped).
 */
export type DownloadProgress = (received: number, total: number) => void;

export type PinnedArchiveOutcome =
  | { readonly installed: true }
  | { readonly installed: false; readonly sentence: string };

/** The unpacked member is far smaller than this; the cap only stops a runaway `tar` filling memory. */
const MAX_MEMBER_BYTES = 1_073_741_824;
/**
 * The download is ended when NOTHING has arrived for this long (the answer and every byte restart the clock), never after a total
 * time: a slow line that keeps delivering is never cut. The unpack and check steps after it keep their own total limits.
 */
const DOWNLOAD_IDLE_MS = 120_000;
/** One matching entry prints one line; this only stops a listing that matches a huge folder filling memory. */
const MAX_LISTING_BYTES = 65_536;

/**
 * GET the pinned URL and nothing else. The port never follows a redirect and a pinned address does not need one, so any
 * 3xx is refused rather than followed to a place no pin names.
 */
async function get(
  kernel: Pick<KernelPorts, 'fetch'>,
  label: string,
  url: string,
  signal: AbortSignal,
): Promise<Response> {
  const response = await kernel.fetch.request(url, { signal });
  if (response.status >= 300 && response.status < 400)
    throw new Error(`The ${label} download was redirected away from its pinned address, so it was stopped.`);
  return response;
}

/** Web Crypto, not a Node module: this file sits in a contract the browser bundle also reads. */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes as BufferSource));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Downloads the pinned archive into memory, hashing it once it is complete. The buffer is allocated at the pinned size, so a server
 * that sends more is refused the moment it overruns. Only bytes whose size AND SHA-256 equal the pin are returned; anything
 * else is thrown away with one plain sentence and nothing is written.
 */
async function downloadVerified(
  kernel: Pick<KernelPorts, 'fetch'> & Partial<Pick<KernelPorts, 'clock'>>,
  label: string,
  pin: PinnedArchive,
  idleMs: number = DOWNLOAD_IDLE_MS,
  onBytes?: DownloadProgress,
): Promise<Uint8Array> {
  // Every byte (and the answer itself) restarts the clock; when it runs out the request is really aborted, not abandoned.
  const ended = new AbortController();
  let cancel: (() => void) | undefined;
  const watch = (): void => {
    cancel?.();
    cancel = kernel.clock?.after(milliseconds(idleMs), () => ended.abort());
  };
  try {
    watch();
    const response = await get(kernel, label, pin.url, ended.signal);
    watch();
    if (!response.ok || response.body === null)
      throw new Error(`${label} could not be downloaded (the server said ${response.status}).`);
    const refused = `The ${label} download is not the release this version expects, so it was thrown away.`;
    const bytes = new Uint8Array(pin.bytes);
    let received = 0;
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      watch();
      if (received + chunk.byteLength > pin.bytes) throw new Error(refused);
      bytes.set(chunk, received);
      received += chunk.byteLength;
      try {
        onBytes?.(received, pin.bytes);
      } catch {
        /* a surface that cannot show the number never stops the install */
      }
    }
    if (received !== pin.bytes || (await sha256Hex(bytes)) !== pin.sha256) throw new Error(refused);
    return bytes;
  } catch (error) {
    if (ended.signal.aborted)
      throw new Error(
        `${label} could not be installed because the download stopped: nothing arrived for ${Math.round(idleMs / 1000)} seconds, so it was ended.`,
      );
    throw error;
  } finally {
    cancel?.();
  }
}

/**
 * `tar` selects every entry at or under the name it is given, so printing one member can print a folder's child instead.
 * The listing must therefore hold exactly ONE entry, it must be a regular file (the first character of a verbose line is `-`;
 * a folder, symlink, hard link or device is `d`, `l`, `h`, `c`, `b`) and it must be named exactly `member`.
 */
async function isOneRegularFile(
  kernel: Pick<KernelPorts, 'spawn'>,
  archive: Uint8Array,
  member: string,
): Promise<boolean> {
  const listed = await kernel.spawn.runBytes('tar', ['-tvzf', '-', member], {
    sealed: true,
    stdin: archive,
    timeout: seconds(120),
    maxStdoutBytes: MAX_LISTING_BYTES,
    killOnOutputLimit: true,
  });
  if (listed.exitCode !== 0 || listed.stdoutTruncated) return false;
  const lines = new TextDecoder()
    .decode(listed.stdout)
    .split('\n')
    .filter(line => line !== '');
  const [only] = lines;
  return lines.length === 1 && only !== undefined && only.startsWith('-') && only.endsWith(` ${member}`);
}

const PUBLISHED_MODE = 0o700;

/**
 * The root renames the member onto the destination and only THEN syncs the folder, so a publish that throws may already have
 * replaced the old install. Success means the destination holds exactly the verified bytes AND carries the mode they were
 * published with (executable): bytes alone prove nothing, because a failure BEFORE the rename can leave an older file with
 * the same bytes and the wrong mode. Otherwise the publish failed.
 */
async function publishMember(
  kernel: Pick<KernelPorts, 'roots'>,
  destination: FencedPath,
  bytes: Uint8Array,
): Promise<PinnedArchiveOutcome> {
  const root = kernel.roots.root('downloads');
  try {
    await root.publish(destination, bytes, { mode: PUBLISHED_MODE });
  } catch (error) {
    const now = await root.readBytes(destination, bytes.byteLength + 1).catch(() => undefined);
    const stat = await root.stat(destination).catch(() => undefined);
    const holdsBytes =
      now !== undefined && now.byteLength === bytes.byteLength && now.every((byte, at) => byte === bytes[at]);
    if (!holdsBytes || stat === undefined || (stat.mode & 0o777) !== PUBLISHED_MODE) throw error;
  }
  return { installed: true };
}

/**
 * The one way a plugin installs a program from a pinned release archive (`.tar.gz`): download from exactly the pinned URL,
 * check size and SHA-256 BEFORE anything is written, then the system `tar` reads those VERIFIED bytes on its stdin and prints
 * the one named `member` to its stdout. No archive is written and no path is reopened, so nothing unverified is read back.
 * The member is published to `destination` (in the plugin's own `downloads` root) in one atomic step, the only moment an
 * existing install changes: every earlier failure leaves it as it was. The plugin declares the host in `permissions.network`
 * and `tar` in `permissions.spawn`.
 *
 * With `candidate`, the verified bytes are first published to `candidate.path` and `candidate.accept` is asked about THAT
 * file; only a yes promotes the same bytes to `destination`. A no (or a throw) leaves the destination, and any install
 * already there, untouched, and the candidate is removed. This is how a plugin gates an install on its own check (the exact
 * version it prints) before anything discovers the file.
 */
export async function installPinnedArchive(
  kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'> & Partial<Pick<KernelPorts, 'clock'>>,
  options: {
    readonly label: string;
    readonly pin: PinnedArchive;
    readonly member: string;
    readonly destination: FencedPath;
    /** How long without a byte ends the download (default two minutes). */
    readonly idleMs?: number;
    /** Told how far the download is, after every chunk. */
    readonly onBytes?: DownloadProgress;
    readonly candidate?: {
      readonly path: FencedPath;
      readonly accept: (candidate: string) => Promise<boolean>;
      /** What is said when `accept` says no. */
      readonly refusal: string;
    };
  },
): Promise<PinnedArchiveOutcome> {
  const { label } = options;
  try {
    const archive = await downloadVerified(kernel, label, options.pin, options.idleMs, options.onBytes);
    if (!(await isOneRegularFile(kernel, archive, options.member)))
      return { installed: false, sentence: `The ${label} release could not be unpacked.` };
    const unpacked = await kernel.spawn.runBytes('tar', ['-xzOf', '-', options.member], {
      sealed: true,
      stdin: archive,
      timeout: seconds(120),
      maxStdoutBytes: MAX_MEMBER_BYTES,
      killOnOutputLimit: true,
    });
    if (unpacked.exitCode !== 0 || unpacked.stdoutTruncated || unpacked.stdout.byteLength === 0)
      return { installed: false, sentence: `The ${label} release could not be unpacked.` };
    const { candidate } = options;
    if (candidate !== undefined) {
      const accepted = await tryCandidate(kernel, candidate, unpacked.stdout);
      if (!accepted) return { installed: false, sentence: candidate.refusal };
    }
    return await publishMember(kernel, options.destination, unpacked.stdout);
  } catch (error) {
    return { installed: false, sentence: error instanceof Error ? error.message : `${label} could not be installed.` };
  }
}

/** Publishes the verified bytes at the candidate path, asks the plugin about that file, and always removes it again. */
async function tryCandidate(
  kernel: Pick<KernelPorts, 'roots'>,
  candidate: NonNullable<Parameters<typeof installPinnedArchive>[1]['candidate']>,
  bytes: Uint8Array,
): Promise<boolean> {
  const root = kernel.roots.root('downloads');
  try {
    await publishMember(kernel, candidate.path, bytes);
    return await candidate.accept(candidate.path);
  } catch {
    return false;
  } finally {
    await root.remove(candidate.path).catch(() => undefined);
  }
}

/** Printing nothing is expected; a `tar` that talks this much is not unpacking what it was asked to. */
const MAX_TREE_OUTPUT_BYTES = 65_536;
/** One line per entry, twice: a release tree is thousands of entries, and a listing that overruns this is refused, never trusted. */
const MAX_TREE_LISTING_BYTES = 16_777_216;

/** What the caller allows an unpacked tree to become on disk. The bytes are the ones the archive's headers declare. */
export interface UnpackLimits {
  /** Every entry that will be extracted, added together. */
  readonly totalBytes: number;
  /** The largest single file. */
  readonly memberBytes: number;
}

interface Listed {
  readonly kind: string;
  readonly name: string;
  readonly size: number;
}

/**
 * The size field of one `tar -tv` line, from either format: GNU prints `perm owner/group size date time name`, bsdtar prints
 * `perm links owner group size month day time name`. A line that is neither is `undefined`.
 */
function listedSize(line: string): number | undefined {
  const fields = line.split(/\s+/u);
  const size = fields[1]?.includes('/') === true ? fields[2] : fields[4];
  return size !== undefined && /^[0-9]+$/u.test(size) ? Number(size) : undefined;
}

/**
 * The archive's own listing of the requested `members`, read from the VERIFIED bytes: the names (as `tar -t` prints them) and,
 * from the verbose listing of the same archive, each entry's type and size. The two listings must agree line for line.
 * `undefined` is any failure to read them: a failing or cut-off `tar`, listings that disagree, a size that cannot be read.
 */
async function listTree(
  kernel: Pick<KernelPorts, 'spawn'>,
  archive: Uint8Array,
  members: readonly string[],
): Promise<readonly Listed[] | undefined> {
  const run = async (flags: string) =>
    await kernel.spawn.runBytes('tar', [flags, '-', ...members], {
      sealed: true,
      stdin: archive,
      timeout: seconds(120),
      maxStdoutBytes: MAX_TREE_LISTING_BYTES,
      killOnOutputLimit: true,
    });
  const [plain, verbose] = [await run('-tzf'), await run('-tvzf')];
  if (plain.exitCode !== 0 || verbose.exitCode !== 0 || plain.stdoutTruncated || verbose.stdoutTruncated)
    return undefined;
  const lines = (output: Uint8Array) =>
    new TextDecoder()
      .decode(output)
      .split('\n')
      .filter(line => line !== '');
  const [names, details] = [lines(plain.stdout), lines(verbose.stdout)];
  if (names.length !== details.length) return undefined;
  const listed: Listed[] = [];
  for (const [at, name] of names.entries()) {
    const line = details[at] as string;
    const size = listedSize(line);
    // The verbose line must be about THIS entry. A link's line ends in its target, and links are refused by their type anyway.
    if (size === undefined || name === '' || !(/^[lh]/u.test(line) || line.endsWith(` ${name}`))) return undefined;
    listed.push({ kind: line.slice(0, 1), name, size });
  }
  return listed;
}

/** Whether `name` is one of the `members` or lies under one, with no absolute start and no `..` anywhere. */
const staysInside = (name: string, members: readonly string[]): boolean => {
  const bare = name.endsWith('/') ? name.slice(0, -1) : name;
  return (
    !bare.startsWith('/') &&
    !bare.split('/').includes('..') &&
    members.some(member => bare === member || bare.startsWith(`${member}/`))
  );
};

/** Only regular files and folders, only inside the members, and within the caller's caps. */
function allowed(listed: readonly Listed[], members: readonly string[], limits: UnpackLimits): boolean {
  let total = 0;
  for (const entry of listed) {
    if ((entry.kind !== '-' && entry.kind !== 'd') || !staysInside(entry.name, members)) return false;
    if (entry.size > limits.memberBytes) return false;
    total += entry.size;
  }
  return total <= limits.totalBytes;
}

/**
 * The same verified download, unpacked as a TREE: the named `members` (each a file or a folder with everything under it) are
 * written under `destination`, an existing folder in the plugin's own `downloads` root, with the first `strip` path
 * components removed (a release archive's single top folder). It exists for a runtime that is more than one program (Node and
 * the `npm` it ships), where {@link installPinnedArchive}'s one regular file is not enough.
 *
 * It keeps the single-file install's contract: the size and SHA-256 are checked before `tar` is started and `tar` reads those
 * VERIFIED bytes on its stdin. Before a byte is extracted the archive is LISTED (`tar -t`, then `tar -tv`, over the same
 * bytes) and every entry the members select must be a regular file or a folder, named inside a member (no absolute name, no
 * `..` component, no other name), with no file over `limits.memberBytes` and all of them together within
 * `limits.totalBytes`. A symlink, hard link, device, fifo or any other kind, or one entry over a limit, refuses the whole archive
 * and nothing is written. Only then is it extracted, with the same members. A member the archive does not hold, or any other
 * `tar` failure, is one plain sentence. Unlike the single-file install this writes straight into `destination` and is not atomic:
 * the caller gives it a folder nothing else uses yet and publishes that folder as a unit only once everything has been checked.
 */
export async function unpackPinnedArchive(
  kernel: Pick<KernelPorts, 'fetch' | 'spawn'> & Partial<Pick<KernelPorts, 'clock'>>,
  options: {
    readonly label: string;
    readonly pin: PinnedArchive;
    readonly members: readonly string[];
    readonly destination: FencedPath;
    readonly limits: UnpackLimits;
    readonly strip?: number;
    /** How long without a byte ends the download (default two minutes). */
    readonly idleMs?: number;
    /** Told how far the download is, after every chunk. */
    readonly onBytes?: DownloadProgress;
  },
): Promise<PinnedArchiveOutcome> {
  const { label } = options;
  const refused = { installed: false, sentence: `The ${label} release could not be unpacked.` } as const;
  try {
    const archive = await downloadVerified(kernel, label, options.pin, options.idleMs, options.onBytes);
    const listed = await listTree(kernel, archive, options.members);
    if (listed === undefined || !allowed(listed, options.members, options.limits)) return refused;
    const unpacked = await kernel.spawn.runBytes(
      'tar',
      [
        '-xzf',
        '-',
        '-C',
        options.destination,
        '--no-same-owner',
        ...(options.strip === undefined ? [] : [`--strip-components=${options.strip}`]),
        ...options.members,
      ],
      {
        sealed: true,
        stdin: archive,
        timeout: seconds(300),
        maxStdoutBytes: MAX_TREE_OUTPUT_BYTES,
        killOnOutputLimit: true,
      },
    );
    return unpacked.exitCode === 0 && !unpacked.stdoutTruncated ? { installed: true } : refused;
  } catch (error) {
    return { installed: false, sentence: error instanceof Error ? error.message : `${label} could not be installed.` };
  }
}

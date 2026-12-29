import type { FencedPath, KernelPorts, RootHandle, RootOpenedBytes } from '@ferretry/kernel/contract';
import { milliseconds, seconds } from '@ferretry/std';
import { oneFileOfZip } from './pinned-zip.ts';

/** One release archive a plugin pins: the exact address, its size in bytes and its SHA-256 (hex). */
export interface PinnedArchive {
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
  /** The download IS the program, not an archive: nothing is unpacked, everything else is the same road. */
  readonly bare?: true;
  /** The archive is a `.zip` (GitHub's `gh` for a Mac): the one member is taken out in the daemon, no `tar` runs. */
  readonly zip?: true;
  /** The SHA-256 (hex) of the program itself, where the plugin pins it too: the unpacked file is judged by it before anything may run it. */
  readonly programSha256?: string;
  /**
   * The only hosts ONE redirect may land on, each compared whole. A release page that hands every download to a file host of its own
   * (GitHub) needs it; without it any redirect is refused. The size and the SHA-256 decide in the end, wherever the bytes came from.
   */
  readonly landsOn?: readonly string[];
}

/**
 * How far a download is, as it goes: the bytes received so far and the total the pin names. Told after every chunk, so the one that
 * shows it asks for at most a few reads a second; it can never fail the download (a throw inside it is dropped).
 */
export type DownloadProgress = (received: number, total: number) => void;

export type PinnedArchiveOutcome =
  | { readonly installed: true }
  | { readonly installed: false; readonly sentence: string };

/** The unpacked member is far smaller than this; the cap only stops a runaway `tar` filling the disk (or, the older way, memory). */
const MAX_MEMBER_BYTES = 1_073_741_824;
/**
 * The download is ended when NOTHING has arrived for this long (the answer and every byte restart the clock), never after a total
 * time: a slow line that keeps delivering is never cut. The unpack and check steps after it keep their own total limits.
 */
const DOWNLOAD_IDLE_MS = 120_000;
/** One matching entry prints one line; this only stops a listing that matches a huge folder filling memory. */
const MAX_LISTING_BYTES = 65_536;

const isRedirect = (response: Response): boolean => response.status >= 300 && response.status < 400;

/** Where a pin lets its one redirect land: https on its own port, no name or password in it, on a host the pin names. */
function landing(pin: PinnedArchive, response: Response): URL | undefined {
  const next = URL.parse(response.headers.get('location') ?? '');
  return next?.protocol === 'https:' &&
    next.port === '' &&
    next.username === '' &&
    next.password === '' &&
    pin.landsOn?.includes(next.hostname) === true
    ? next
    : undefined;
}

/**
 * GET the pinned URL. The port never follows a redirect, and a 3xx is refused rather than followed to a place no pin names: the one
 * exception is a pin's own `landsOn`, once. That second address can be a signed one, so no sentence and no error ever carries it.
 */
async function get(
  kernel: Pick<KernelPorts, 'fetch'>,
  label: string,
  pin: PinnedArchive,
  signal: AbortSignal,
): Promise<Response> {
  const first = await kernel.fetch.request(pin.url, { signal }).catch(() => {
    throw new Error(
      `${label} could not be downloaded: its server was not reached. Check the connection and try again.`,
    );
  });
  if (!isRedirect(first)) return first;
  const next = landing(pin, first);
  await first.body?.cancel().catch(() => undefined);
  const second =
    next === undefined
      ? undefined
      : await kernel.fetch.request(next, { signal }).catch(() => {
          throw new Error(`${label} could not be downloaded: the server that holds the file was not reached.`);
        });
  if (second !== undefined && !isRedirect(second)) return second;
  await second?.body?.cancel().catch(() => undefined);
  throw new Error(`The ${label} download was redirected away from its pinned address, so it was stopped.`);
}

/** The body as it comes. A line that breaks in the middle is said in our words: the runtime's own are for a programmer. */
async function* arriving(label: string, body: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  try {
    yield* body;
  } catch {
    throw new Error(`${label} could not be installed: the connection broke off during the download. Try again.`);
  }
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
    const response = await get(kernel, label, pin, ended.signal);
    watch();
    if (!response.ok || response.body === null)
      throw new Error(`${label} could not be downloaded (the server said ${response.status}).`);
    const refused = `The ${label} download is not the release this version expects, so it was thrown away.`;
    const bytes = new Uint8Array(pin.bytes);
    let received = 0;
    for await (const chunk of arriving(label, response.body as unknown as AsyncIterable<Uint8Array>)) {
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
 * `tar` selects every entry at or under the name it is given, so unpacking one member can unpack a folder's child instead.
 * The listing must therefore hold exactly ONE entry, it must be a regular file (the first character of a verbose line is `-`;
 * a folder, symlink, hard link or device is `d`, `l`, `h`, `c`, `b`), it must be named exactly `member`, and its size must be
 * readable, over zero and within {@link MAX_MEMBER_BYTES}. Answers that size, or `undefined` for anything else.
 */
async function oneRegularFile(
  kernel: Pick<KernelPorts, 'spawn'>,
  archive: Uint8Array,
  member: string,
): Promise<number | undefined> {
  const listed = await kernel.spawn.runBytes('tar', ['-tvzf', '-', member], {
    sealed: true,
    stdin: archive,
    timeout: seconds(120),
    maxStdoutBytes: MAX_LISTING_BYTES,
    killOnOutputLimit: true,
  });
  if (listed.exitCode !== 0 || listed.stdoutTruncated) return undefined;
  const lines = new TextDecoder()
    .decode(listed.stdout)
    .split('\n')
    .filter(line => line !== '');
  const [only] = lines;
  if (lines.length !== 1 || only === undefined || !only.startsWith('-') || !only.endsWith(` ${member}`))
    return undefined;
  const size = listedSize(only);
  return size !== undefined && size > 0 && size <= MAX_MEMBER_BYTES ? size : undefined;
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

/** A downloads root that can publish a file already on its disk: every root the kernel makes, but not every test double. */
type FileRoot = RootHandle & Required<Pick<RootHandle, 'openBytes' | 'publishFile'>>;
const takesFiles = (root: RootHandle): root is FileRoot =>
  root.openBytes !== undefined && root.publishFile !== undefined;

/**
 * The folder at the top of the plugin's `downloads` root where installs unpack, each in a private folder of its own with a random
 * name. One place for every program and version, so what a killed install left is found by the next one even when the pin moved on.
 */
const STAGES = '.unpacking';
const STAGE_NAME = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

/** The private folders of the installs that run in this process now. */
const running = new Set<string>();

/**
 * Removes what a daemon that was killed while it unpacked left behind: every folder but the ones of installs running in THIS
 * process, which remove their own. One daemon owns a home, so any other belongs to a process that is gone; no clock is asked, since
 * a file's time against the process's start would judge wrong once the machine's clock is set. Best effort: a leftover only costs disk.
 *
 * Only a real folder with a name this installer makes is ever removed. Answers whether an install may unpack here: a link (or a
 * file) at the folder's own name would send the sweep and the unpacking into another folder of the root, the installed program's say.
 *
 * Declared gap: the look and the removal are separate calls, so another program of the SAME user could swap the folder for a link in
 * between. The removal stays inside this root and takes only names of this shape, and that program could delete them itself.
 */
async function sweepStages(root: FileRoot, stages: FencedPath): Promise<boolean> {
  const folder = await root.lstat(stages).catch(() => 'unknown' as const);
  if (folder === undefined) return true;
  if (folder === 'unknown' || folder.kind !== 'directory') return false;
  for (const name of await root.list(stages).catch(() => [] as readonly string[])) {
    const left = `${stages}/${name}` as FencedPath;
    if (!STAGE_NAME.test(name) || running.has(left)) continue;
    if ((await root.lstat(left).catch(() => undefined))?.kind === 'directory')
      await root.remove(left).catch(() => undefined);
  }
  return true;
}

/**
 * What `tar` (asked for English, `LC_ALL=C`) says when the disk ran out. GNU tar names a write that got
 * only partly through, which is how a disk fills up, by its counts alone (measured).
 */
const DISK_FULL = /no space left on device|disk quota exceeded|wrote only \d+ of \d+ bytes/iu;
/** The same of an error the system threw: its code alone counts, since the C library's own calls (macOS) carry no such words. */
const isDiskFull = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && (error.code === 'ENOSPC' || error.code === 'EDQUOT');

/**
 * Moves the held file to `to` with `publishFile`. A throw can come AFTER the one rename (a folder sync): the move is made when the
 * name reaches the very held object with the mode it was given, exactly as {@link publishMember} judges bytes. Otherwise it failed.
 */
async function moveMember(root: FileRoot, held: RootOpenedBytes, to: FencedPath, sha256: string): Promise<void> {
  try {
    await root.publishFile(held, to, { mode: PUBLISHED_MODE, sha256 });
  } catch (error) {
    const now = await root.fileIdentity(to).catch(() => undefined);
    const stat = await root.stat(to).catch(() => undefined);
    const moved = now?.device === held.identity.device && now.inode === held.identity.inode;
    if (!moved || stat === undefined || (stat.mode & 0o777) !== PUBLISHED_MODE) throw error;
  }
}

type InstallOptions = Parameters<typeof installPinnedArchive>[1];

/** The file name of an archive's member, without its folders. */
const nameOf = (member: string): string => member.slice(member.lastIndexOf('/') + 1);

/**
 * The unpack that keeps the program OUT of the daemon's memory (400 MB for Claude Code; read back through `tar`'s stdout and
 * collected it made the daemon reach 5 GB): `tar` itself writes the one member, from the verified bytes on its stdin, into a new
 * private folder (`0700`, random name). That file is opened once and held until the end; its content is hashed through the
 * descriptor, and it is that held object that is moved aside for the check (inside the same folder, so no other install ever
 * meets it and one sweep finds all that is left), is run by the check, and is moved onto the destination, each move hashing it
 * again. So what was checked IS what is installed.
 */
async function installThroughDisk(
  kernel: Pick<KernelPorts, 'spawn'>,
  root: FileRoot,
  options: InstallOptions,
  archive: Uint8Array,
  size: number,
  /** The program itself, when no `tar` is needed to get it. */
  whole: Uint8Array | undefined,
): Promise<PinnedArchiveOutcome> {
  const { label, member, candidate, pin } = options;
  const refused = { installed: false, sentence: `The ${label} release could not be unpacked.` } as const;
  const diskFull = {
    installed: false,
    sentence: `${label} could not be installed: the disk is full. It needs ${Math.ceil(size / 1_000_000)} MB of free space.`,
  } as const;
  const stages = root.resolve(STAGES);
  if (!stages.ok || !(await sweepStages(root, stages.value))) return refused;
  const stage = `${stages.value}/${globalThis.crypto.randomUUID()}` as FencedPath;
  const unpackedAt = `${stage}/unpacked` as FencedPath;
  let held: RootOpenedBytes | undefined;
  running.add(stage);
  try {
    await root.makeDirectory(unpackedAt, { mode: 0o700 });
    const file = `${unpackedAt}/${whole === undefined ? member : nameOf(member)}` as FencedPath;
    if (whole !== undefined) await root.writeBytes(file, whole, { mode: 0o600, exclusive: true });
    else {
      const unpacked = await kernel.spawn.runBytes(
        'tar',
        ['-xzf', '-', '-C', unpackedAt, '--no-same-owner', '--no-same-permissions', member],
        {
          sealed: true,
          env: { LC_ALL: 'C' },
          stdin: archive,
          timeout: seconds(120),
          maxStdoutBytes: MAX_TREE_OUTPUT_BYTES,
          killOnOutputLimit: true,
        },
      );
      if (DISK_FULL.test(unpacked.stderr)) return diskFull;
      if (unpacked.exitCode !== 0 || unpacked.stdoutTruncated) return refused;
    }
    held = await root.openBytes(file);
    const sha256 = await held?.sha256?.();
    if (held === undefined || sha256 === undefined || (await held.stat()).size !== size) return refused;
    // A bare program's own sum is the pin's: the file on the disk is judged by it before anything may run it.
    const expected = pin.bare === true ? pin.sha256 : pin.programSha256;
    if (expected !== undefined && sha256 !== expected) return refused;
    if (candidate !== undefined) {
      const checked = `${stage}/checked/${nameOf(member)}` as FencedPath;
      await moveMember(root, held, checked, sha256);
      const accepted = await candidate.accept(checked).catch(() => false);
      if (!accepted) return { installed: false, sentence: candidate.refusal };
    }
    await moveMember(root, held, options.destination, sha256);
    return { installed: true };
  } catch (error) {
    // The kernel's own words (`root refused: changed`) tell a person nothing they can act on.
    return isDiskFull(error) ? diskFull : { installed: false, sentence: `${label} could not be installed. Try again.` };
  } finally {
    await held?.close().catch(() => undefined);
    await root.remove(stage).catch(() => undefined);
    running.delete(stage);
  }
}

/**
 * The one way a plugin installs a program from a pinned release archive (`.tar.gz`, a `.zip` where the pin says `zip`, or the program itself where it says
 * `bare`: then no `tar` runs and the verified bytes are written as that one file, not executable yet): download from exactly the pinned URL,
 * check size and SHA-256 BEFORE anything is written, then the system `tar` reads those VERIFIED bytes on its stdin and writes the
 * one named `member` into a new private folder of the plugin's own `downloads` root ({@link installThroughDisk}). The archive is
 * never written, so nothing unverified is ever read back. The member is moved to `destination` in one atomic step, the only
 * moment an existing install changes: every earlier failure, a killed daemon included, leaves it as it was. It needs free disk
 * for one copy of the program and memory for the archive. The plugin declares the host in `permissions.network` and `tar` in
 * `permissions.spawn`.
 *
 * With `candidate`, the file is first moved to a place of its own inside that folder and `candidate.accept` is asked about it there;
 * only a yes moves that same file to `destination`. So the check never runs the file `tar` has just written, only the one that was hashed and moved.
 * A no (or a throw) leaves the destination, and any install already there, untouched, and the candidate is removed; `accept` ends
 * a program that hangs itself (its spawn's own time limit), which is a no. This is how a plugin gates an install on its own check
 * (the exact version it prints) before anything discovers the file.
 *
 * A root without `publishFile` (a test double; every root the kernel makes has it) takes the older way: the member comes back
 * through `tar`'s stdout into memory and is published from there, first to `candidate.path` when there is a check.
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
    // Nothing to unpack with `tar`: the download is the program, or a zip, whose one member is taken out here.
    const untarred = options.pin.bare === true || options.pin.zip === true;
    const whole =
      options.pin.zip === true
        ? await oneFileOfZip(archive, options.member, MAX_MEMBER_BYTES)
        : untarred
          ? archive
          : undefined;
    const size = untarred ? whole?.byteLength : await oneRegularFile(kernel, archive, options.member);
    if (size === undefined) return { installed: false, sentence: `The ${label} release could not be unpacked.` };
    const root = kernel.roots.root('downloads');
    if (takesFiles(root)) return await installThroughDisk(kernel, root, options, archive, size, whole);
    const program = whole ?? (await unpackToMemory(kernel, archive, options.member));
    if (program === undefined) return { installed: false, sentence: `The ${label} release could not be unpacked.` };
    const { candidate } = options;
    if (candidate !== undefined) {
      const accepted = await tryCandidate(kernel, candidate, program);
      if (!accepted) return { installed: false, sentence: candidate.refusal };
    }
    return await publishMember(kernel, options.destination, program);
  } catch (error) {
    return { installed: false, sentence: error instanceof Error ? error.message : `${label} could not be installed.` };
  }
}

/** The older way, for a root without `publishFile`: the one member back through `tar`'s stdout, or `undefined` for any failure. */
async function unpackToMemory(
  kernel: Pick<KernelPorts, 'spawn'>,
  archive: Uint8Array,
  member: string,
): Promise<Uint8Array | undefined> {
  const unpacked = await kernel.spawn.runBytes('tar', ['-xzOf', '-', member], {
    sealed: true,
    stdin: archive,
    timeout: seconds(120),
    maxStdoutBytes: MAX_MEMBER_BYTES,
    killOnOutputLimit: true,
  });
  return unpacked.exitCode !== 0 || unpacked.stdoutTruncated || unpacked.stdout.byteLength === 0
    ? undefined
    : unpacked.stdout;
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

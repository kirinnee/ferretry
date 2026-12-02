import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';

/** One release archive a plugin pins: the exact address, its size in bytes and its SHA-256 (hex). */
export interface PinnedArchive {
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
}

export type PinnedArchiveOutcome =
  | { readonly installed: true }
  | { readonly installed: false; readonly sentence: string };

/** The unpacked member is far smaller than this; the cap only stops a runaway `tar` filling memory. */
const MAX_MEMBER_BYTES = 1_073_741_824;
/** One matching entry prints one line; this only stops a listing that matches a huge folder filling memory. */
const MAX_LISTING_BYTES = 65_536;

/**
 * GET the pinned URL and nothing else. The port never follows a redirect and a pinned address does not need one, so any
 * 3xx is refused rather than followed to a place no pin names.
 */
async function get(kernel: Pick<KernelPorts, 'fetch'>, label: string, url: string): Promise<Response> {
  const response = await kernel.fetch.request(url);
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
  kernel: Pick<KernelPorts, 'fetch'>,
  label: string,
  pin: PinnedArchive,
): Promise<Uint8Array> {
  const response = await get(kernel, label, pin.url);
  if (!response.ok || response.body === null)
    throw new Error(`${label} could not be downloaded (the server said ${response.status}).`);
  const refused = `The ${label} download is not the release this version expects, so it was thrown away.`;
  const bytes = new Uint8Array(pin.bytes);
  let received = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    if (received + chunk.byteLength > pin.bytes) throw new Error(refused);
    bytes.set(chunk, received);
    received += chunk.byteLength;
  }
  if (received !== pin.bytes || (await sha256Hex(bytes)) !== pin.sha256) throw new Error(refused);
  return bytes;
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
 */
export async function installPinnedArchive(
  kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>,
  options: {
    readonly label: string;
    readonly pin: PinnedArchive;
    readonly member: string;
    readonly destination: FencedPath;
  },
): Promise<PinnedArchiveOutcome> {
  const { label } = options;
  try {
    const archive = await downloadVerified(kernel, label, options.pin);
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
    return await publishMember(kernel, options.destination, unpacked.stdout);
  } catch (error) {
    return { installed: false, sentence: error instanceof Error ? error.message : `${label} could not be installed.` };
  }
}

/** Printing nothing is expected; a `tar` that talks this much is not unpacking what it was asked to. */
const MAX_TREE_OUTPUT_BYTES = 65_536;

/**
 * The same verified download, unpacked as a TREE: the named `members` (each a file or a folder with everything under it) are
 * written under `destination`, an existing folder in the plugin's own `downloads` root, with the first `strip` path
 * components removed (a release archive's single top folder). It exists for a runtime that is more than one program (Node and
 * the `npm` it ships), where {@link installPinnedArchive}'s one regular file is not enough. The size and SHA-256 are checked
 * before `tar` is started and `tar` reads those VERIFIED bytes on its stdin, so nothing unverified is ever written. A member the
 * archive does not hold, or any other `tar` failure, is one plain sentence. Unlike the single-file install this writes straight
 * into `destination` and is not atomic: the caller gives it a folder nothing else uses yet and publishes that folder as a unit
 * only once everything has been checked.
 */
export async function unpackPinnedArchive(
  kernel: Pick<KernelPorts, 'fetch' | 'spawn'>,
  options: {
    readonly label: string;
    readonly pin: PinnedArchive;
    readonly members: readonly string[];
    readonly destination: FencedPath;
    readonly strip?: number;
  },
): Promise<PinnedArchiveOutcome> {
  const { label } = options;
  try {
    const archive = await downloadVerified(kernel, label, options.pin);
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
    return unpacked.exitCode === 0 && !unpacked.stdoutTruncated
      ? { installed: true }
      : { installed: false, sentence: `The ${label} release could not be unpacked.` };
  } catch (error) {
    return { installed: false, sentence: error instanceof Error ? error.message : `${label} could not be installed.` };
  }
}

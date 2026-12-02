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
    const unpacked = await kernel.spawn.runBytes('tar', ['-xzOf', '-', options.member], {
      sealed: true,
      stdin: archive,
      timeout: seconds(120),
      maxStdoutBytes: MAX_MEMBER_BYTES,
      killOnOutputLimit: true,
    });
    if (unpacked.exitCode !== 0 || unpacked.stdoutTruncated || unpacked.stdout.byteLength === 0)
      return { installed: false, sentence: `The ${label} release could not be unpacked.` };
    await kernel.roots.root('downloads').publish(options.destination, unpacked.stdout, { mode: 0o700 });
    return { installed: true };
  } catch (error) {
    return { installed: false, sentence: error instanceof Error ? error.message : `${label} could not be installed.` };
  }
}

import { createHash } from 'node:crypto';
import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { KIRO_BINARY_PATH, KIRO_VERSION, releaseFor, type KiroRelease } from './release.ts';

/** The unpacked program is far smaller than this; the cap only stops a runaway `tar` filling memory. */
const MAX_PROGRAM_BYTES = 1_073_741_824;

/**
 * GET the pinned URL and nothing else. The port never follows a redirect and the vendor's pinned address does not need
 * one, so any 3xx is refused rather than followed to a place no pin names.
 */
async function get(kernel: Pick<KernelPorts, 'fetch'>, url: string): Promise<Response> {
  const response = await kernel.fetch.request(url);
  if (response.status >= 300 && response.status < 400)
    throw new Error('The Kiro download was redirected away from its pinned address, so it was stopped.');
  return response;
}

/**
 * Downloads the pinned release into memory, hashing as it arrives. The buffer is allocated at the pinned size, so a server
 * that sends more is refused the moment it overruns. Only bytes whose size AND SHA-256 equal the pin are returned; anything
 * else is thrown away with one plain sentence and nothing is written.
 */
export async function downloadVerified(kernel: Pick<KernelPorts, 'fetch'>, release: KiroRelease): Promise<Uint8Array> {
  const response = await get(kernel, release.url);
  if (!response.ok || response.body === null)
    throw new Error(`Kiro could not be downloaded (the server said ${response.status}).`);
  const bytes = new Uint8Array(release.bytes);
  const hash = createHash('sha256');
  let received = 0;
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    if (received + chunk.byteLength > release.bytes)
      throw new Error('The Kiro download is not the release this version expects, so it was thrown away.');
    bytes.set(chunk, received);
    hash.update(chunk);
    received += chunk.byteLength;
  }
  if (received !== release.bytes || hash.digest('hex') !== release.sha256)
    throw new Error('The Kiro download is not the release this version expects, so it was thrown away.');
  return bytes;
}

/** Where the pinned release's program is (or would be) under this plugin's own `downloads` root. */
function installedBinary(kernel: Pick<KernelPorts, 'roots'>): FencedPath | undefined {
  const at = kernel.roots.root('downloads').resolve(`kiro/${KIRO_VERSION}/${KIRO_BINARY_PATH}`);
  return at.ok ? at.value : undefined;
}

/** The pinned release's program when this plugin installed it, else `undefined`. */
export async function installedProgram(kernel: Pick<KernelPorts, 'roots'>): Promise<string | undefined> {
  const at = installedBinary(kernel);
  if (at === undefined) return undefined;
  return (await kernel.roots.root('downloads').lstat(at))?.kind === 'file' ? at : undefined;
}

export type InstallOutcome =
  | { readonly installed: true; readonly binary: string }
  | { readonly installed: false; readonly sentence: string };

/**
 * Installs the pinned Kiro release for this machine: download, size and SHA-256 check, then the system `tar` reads those
 * VERIFIED bytes on its stdin and prints the one program to its stdout. No archive is written and no path is reopened, so
 * nothing unverified is ever read back. The program is published into the version folder in one atomic step, which is the
 * only moment an existing install changes: any earlier failure leaves it as it was. No shell rc file is touched.
 */
export async function installRelease(
  kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>,
  pick: (uname: string) => KiroRelease | undefined = releaseFor,
): Promise<InstallOutcome> {
  const machine = await kernel.spawn
    .run('uname', ['-sm'], { sealed: true, timeout: seconds(5) })
    .catch(() => undefined);
  const release = machine?.exitCode === 0 ? pick(machine.stdout) : undefined;
  if (release === undefined)
    return {
      installed: false,
      sentence: 'Ferretry has no pinned Kiro release for this machine; install Kiro yourself and set its path.',
    };
  const target = installedBinary(kernel);
  if (target === undefined) return { installed: false, sentence: 'The Kiro install folder could not be placed.' };
  try {
    const archive = await downloadVerified(kernel, release);
    const unpacked = await kernel.spawn.runBytes('tar', ['-xzOf', '-', KIRO_BINARY_PATH], {
      sealed: true,
      stdin: archive,
      timeout: seconds(120),
      maxStdoutBytes: MAX_PROGRAM_BYTES,
      killOnOutputLimit: true,
    });
    if (unpacked.exitCode !== 0 || unpacked.stdoutTruncated || unpacked.stdout.byteLength === 0)
      return { installed: false, sentence: 'The Kiro release could not be unpacked.' };
    await kernel.roots.root('downloads').publish(target, unpacked.stdout, { mode: 0o700 });
    const binary = await installedProgram(kernel);
    return binary === undefined
      ? { installed: false, sentence: 'The Kiro release could not be unpacked.' }
      : { installed: true, binary };
  } catch (error) {
    return { installed: false, sentence: error instanceof Error ? error.message : 'Kiro could not be installed.' };
  }
}

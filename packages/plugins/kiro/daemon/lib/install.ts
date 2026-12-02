import { createHash } from 'node:crypto';
import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { KIRO_BINARY_PATH, KIRO_VERSION, releaseFor, type KiroRelease } from './release.ts';

const MAX_REDIRECTS = 5;

/** GET `url`, following redirects by hand (the port never follows one), each hop through the same declared-host guard. */
async function get(kernel: Pick<KernelPorts, 'fetch'>, url: string): Promise<Response> {
  let target = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await kernel.fetch.request(target);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (location === null) break;
      target = new URL(location, target).href;
      continue;
    }
    return response;
  }
  throw new Error('The Kiro download kept redirecting; it was stopped.');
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
 * Installs the pinned Kiro release for this machine: download, size and SHA-256 check, then unpack ONLY the program with the
 * system `tar`. Nothing is run from the archive before its hash matched, and no shell rc file is touched.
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
  const downloads = kernel.roots.root('downloads');
  const folder = downloads.resolve(`kiro/${KIRO_VERSION}`);
  const archive = downloads.resolve(`kiro/${KIRO_VERSION}/release.tar.gz`);
  if (!folder.ok || !archive.ok) return { installed: false, sentence: 'The Kiro install folder could not be placed.' };
  try {
    const bytes = await downloadVerified(kernel, release);
    await downloads.makeDirectory(folder.value, { mode: 0o700 });
    await downloads.writeBytes(archive.value, bytes, { mode: 0o600 });
    const unpacked = await kernel.spawn.run('tar', ['-xzf', archive.value, '-C', folder.value, KIRO_BINARY_PATH], {
      sealed: true,
      timeout: seconds(120),
    });
    await downloads.remove(archive.value);
    const binary = await installedProgram(kernel);
    if (unpacked.exitCode !== 0 || binary === undefined)
      return { installed: false, sentence: 'The Kiro release could not be unpacked.' };
    return { installed: true, binary };
  } catch (error) {
    await downloads.remove(folder.value).catch(() => undefined);
    return { installed: false, sentence: error instanceof Error ? error.message : 'Kiro could not be installed.' };
  }
}

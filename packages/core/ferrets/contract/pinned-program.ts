import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { type DownloadProgress, installPinnedArchive, type PinnedArchive } from './pinned-archive.ts';

/** One pinned archive for one machine kind; `target` is `<linux|darwin>-<x64|arm64>`, what {@link pickRelease} derives from `uname -sm`. */
export interface PinnedRelease extends PinnedArchive {
  readonly target: string;
  /** Where the program is inside THIS archive, when that differs from machine to machine; it is installed under the program's own `member`. */
  readonly member?: string;
}

/** What a plugin pins about one program shipped in a release archive; its own `release.ts` is the only owner of these values. */
export interface PinnedProgram {
  /** The plugin's folder name under its `downloads` root. */
  readonly key: string;
  /** What a person calls the program, for sentences. */
  readonly label: string;
  readonly version: string;
  readonly releases: readonly PinnedRelease[];
  /** The one program inside every archive (a release may name its own place), and the name it is installed under. */
  readonly member: string;
}

export type PinnedProgramOutcome =
  | { readonly installed: true; readonly binary: string }
  | { readonly installed: false; readonly sentence: string };

/**
 * The release for `uname -sm` output, or `undefined` for a machine the plugin pins nothing for. Only the two systems and two
 * CPU kinds below are ever named; a musl Linux looks like a glibc one here, so its binary is refused by the version check
 * that follows an install, not here.
 */
export function pickRelease(uname: string, releases: readonly PinnedRelease[]): PinnedRelease | undefined {
  const [system, machine] = uname.trim().split(/\s+/u);
  const os = system === 'Linux' ? 'linux' : system === 'Darwin' ? 'darwin' : undefined;
  const arch =
    machine === 'x86_64' || machine === 'amd64'
      ? 'x64'
      : machine === 'aarch64' || machine === 'arm64'
        ? 'arm64'
        : undefined;
  return os === undefined || arch === undefined
    ? undefined
    : releases.find(release => release.target === `${os}-${arch}`);
}

/** Where the pinned program is (or would be) under the plugin's own `downloads` root. */
function destinationOf(kernel: Pick<KernelPorts, 'roots'>, pinned: PinnedProgram): FencedPath | undefined {
  const at = kernel.roots.root('downloads').resolve(`${pinned.key}/${pinned.version}/${pinned.member}`);
  return at.ok ? at.value : undefined;
}

/** The pinned program's path when this plugin installed it, else `undefined`. */
export async function installedPinnedProgram(
  kernel: Pick<KernelPorts, 'roots'>,
  pinned: Pick<PinnedProgram, 'key' | 'version' | 'member'>,
): Promise<string | undefined> {
  const at = destinationOf(kernel, pinned as PinnedProgram);
  if (at === undefined) return undefined;
  return (await kernel.roots.root('downloads').lstat(at))?.kind === 'file' ? at : undefined;
}

/**
 * Installs the pinned program for this machine through {@link installPinnedArchive}: size and SHA-256 are checked before `tar`
 * starts, nothing runs from the package, and the one member is published in a single step. A machine with no pinned release
 * is a plain sentence, never a guess. The plugin declares `tar` and `uname` in `permissions.spawn`, its registry host in
 * `permissions.network` and `downloads` in `permissions.roots`.
 *
 * `accept` is the plugin's own check (the exact version the program prints, say) and is REQUIRED: it is asked about
 * the verified program at a place of its own, the very file that is then installed, and only a yes moves it to where
 * {@link installedPinnedProgram} and discovery find it. A no leaves any earlier install exactly as it was and answers with `refusal`.
 */
export async function installPinnedProgram(
  kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>,
  pinned: PinnedProgram,
  gate: { readonly accept: (candidate: string) => Promise<boolean>; readonly refusal: string },
  /** Told how far the download is (received, total), after every chunk. */
  onBytes?: DownloadProgress,
): Promise<PinnedProgramOutcome> {
  const machine = await kernel.spawn
    .run('uname', ['-sm'], { sealed: true, timeout: seconds(5) })
    .catch(() => undefined);
  const release = machine?.exitCode === 0 ? pickRelease(machine.stdout, pinned.releases) : undefined;
  if (release === undefined)
    return {
      installed: false,
      sentence: `Ferretry has no pinned ${pinned.label} release for this machine; install ${pinned.label} yourself and set its path.`,
    };
  const destination = destinationOf(kernel, pinned);
  if (destination === undefined)
    return { installed: false, sentence: `The ${pinned.label} install folder could not be placed.` };
  const candidatePath = kernel.roots
    .root('downloads')
    .resolve(`${pinned.key}/${pinned.version}/candidate/${pinned.member}`);
  if (!candidatePath.ok)
    return { installed: false, sentence: `The ${pinned.label} install folder could not be placed.` };
  const done = await installPinnedArchive(kernel, {
    label: pinned.label,
    pin: release,
    member: release.member ?? pinned.member,
    destination,
    candidate: { path: candidatePath.value, ...gate },
    ...(onBytes === undefined ? {} : { onBytes }),
  });
  if (!done.installed) return done;
  const binary = await installedPinnedProgram(kernel, pinned);
  return binary === undefined
    ? { installed: false, sentence: `The ${pinned.label} release could not be unpacked.` }
    : { installed: true, binary };
}

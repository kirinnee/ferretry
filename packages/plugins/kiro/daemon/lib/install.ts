import { type DownloadProgress, installPinnedArchive } from '@ferretry/core-ferrets/contract';
import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { KIRO_BINARY_PATH, KIRO_VERSION, releaseFor, type KiroRelease } from './release.ts';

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

/** Installs the pinned Kiro release for this machine through the shared pinned-archive install (see there for the guarantees). */
export async function installRelease(
  kernel: Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>,
  pick: (uname: string) => KiroRelease | undefined = releaseFor,
  onBytes?: DownloadProgress,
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
  const destination = installedBinary(kernel);
  if (destination === undefined) return { installed: false, sentence: 'The Kiro install folder could not be placed.' };
  const done = await installPinnedArchive(kernel, {
    label: 'Kiro',
    pin: release,
    member: KIRO_BINARY_PATH,
    destination,
    ...(onBytes === undefined ? {} : { onBytes }),
  });
  if (!done.installed) return done;
  const binary = await installedProgram(kernel);
  return binary === undefined
    ? { installed: false, sentence: 'The Kiro release could not be unpacked.' }
    : { installed: true, binary };
}

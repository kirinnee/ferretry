/**
 * The Codex release Ferretry itself installs: the npm platform package's TREE, unpacked under this plugin's own `downloads`
 * root as `codex/<version>-<id>/vendor/<triple>/` (`bin/codex`, `bin/codex-code-mode-host`, `codex-path/rg`, `codex-resources/`).
 *
 * Nothing runs from the package: the size and SHA-256 are checked before `tar` starts (`unpackPinnedArchive`), the tree is
 * listed and may hold only plain files, and no npm, Node or install script is involved. One install is ONE new folder, and
 * `codex/current` names the folder in use: the tree is unpacked, the program in it is asked for its version, and only a yes
 * replaces `current` (one atomic, durable file publish). A failed or interrupted install therefore never leaves something
 * discovery can find, and an earlier install is never half replaced. (The downloads root takes no directory rename.)
 */
import {
  type DownloadProgress,
  pickRelease,
  unpackPinnedArchive,
  type PinnedRelease,
  type UnpackLimits,
} from '@ferretry/core-ferrets/contract';
import type { FencedPath, KernelPorts } from '@ferretry/kernel/contract';
import { seconds } from '@ferretry/std';
import { CODEX_RELEASES, CODEX_TRIPLES, CODEX_VERSION } from './release.ts';

/** The folder under the `downloads` root this plugin owns, and the pointer in it that names the install in use. */
const BASE = 'codex';
const CURRENT = `${BASE}/current`;
/** An install folder is `<x.y.z>-<16 hex>`; anything else under `codex/` is never swept or read. */
const FOLDER = /^\d+\.\d+\.\d+-[0-9a-f]{16}$/u;
/** The folder of the executables Codex puts first on `PATH` (`rg`, ...), beside `bin/` in the tree (`codex-package.json` `pathDir`). */
const PATH_DIRECTORY = 'codex-path';

/** The tree is about 410 MB on disk, one program about 290 MB; these caps leave room for the next release and stop a runaway. */
const LIMITS: UnpackLimits = { totalBytes: 671_088_640, memberBytes: 419_430_400 };

type Kernel = Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;

export type PinnedCodexOutcome =
  | { readonly installed: true; readonly binary: string }
  | { readonly installed: false; readonly sentence: string };

const binaryIn = (folder: string, triple: string): string => `${BASE}/${folder}/vendor/${triple}/bin/codex`;

/** The install folder `codex/current` names, of ANY release this plugin installed (a pin bump leaves the old one in use). */
async function pointerFolder(kernel: Pick<KernelPorts, 'roots'>): Promise<string | undefined> {
  const root = kernel.roots.root('downloads');
  const pointer = root.resolve(CURRENT);
  if (!pointer.ok || (await root.lstat(pointer.value))?.kind !== 'file') return undefined;
  const named = (await root.readText(pointer.value, 64).catch(() => undefined))?.trim();
  return named !== undefined && FOLDER.test(named) ? named : undefined;
}

/** The install folder in use, when it is of THIS release (the pin this build carries). */
async function currentFolder(kernel: Pick<KernelPorts, 'roots'>): Promise<string | undefined> {
  const named = await pointerFolder(kernel);
  return named?.startsWith(`${CODEX_VERSION}-`) === true ? named : undefined;
}

/** The `codex` inside an install folder, when it is there. */
async function binaryOfFolder(kernel: Pick<KernelPorts, 'roots'>, folder: string): Promise<string | undefined> {
  const root = kernel.roots.root('downloads');
  for (const triple of Object.values(CODEX_TRIPLES)) {
    const at = root.resolve(binaryIn(folder, triple));
    if (at.ok && (await root.lstat(at.value).catch(() => undefined))?.kind === 'file') return at.value;
  }
  return undefined;
}

/** The pinned `codex` of THIS release when this plugin installed it, else `undefined`. A look at the disk: nothing is run. */
export async function pinnedCodexPath(kernel: Pick<KernelPorts, 'roots'>): Promise<string | undefined> {
  const folder = await currentFolder(kernel).catch(() => undefined);
  return folder === undefined ? undefined : await binaryOfFolder(kernel, folder);
}

/**
 * The copy discovery uses: this release's, else the one an earlier release left in use. A daemon update that moves the pin
 * therefore never turns a working Codex into "not installed"; the new pin is installed over it by `pinIsStale`'s boot job.
 */
export async function verifiedPinnedCodexPath(kernel: Pick<KernelPorts, 'roots'>): Promise<string | undefined> {
  const folder = await pointerFolder(kernel).catch(() => undefined);
  return folder === undefined ? undefined : await binaryOfFolder(kernel, folder);
}

/** Whether the install in use is of an earlier release than this build's pin (so the new pin should be installed). */
export async function pinIsStale(kernel: Pick<KernelPorts, 'roots'>): Promise<boolean> {
  const folder = await pointerFolder(kernel).catch(() => undefined);
  return folder !== undefined && !folder.startsWith(`${CODEX_VERSION}-`);
}

/** The `codex-path` folder beside a pinned `bin/codex`. */
export function codexPathDirectory(binary: string): string {
  return `${binary.slice(0, binary.lastIndexOf('/bin/codex'))}/${PATH_DIRECTORY}`;
}

/** Whether `binary` is a copy this plugin installed (a `bin/codex` inside a `vendor/<triple>/` tree). */
const isPinnedTree = (binary: string): boolean => /\/vendor\/[^/]+\/bin\/codex$/u.test(binary);

/**
 * The command words that put the pinned tree's `codex-path` first on `PATH` and then run the rest, as Codex's own npm launcher
 * does, so `rg` and the code-mode host are found. `sh` takes the folder as its first argument, so no path is ever spliced into
 * the script text. Empty for any other copy of Codex.
 */
export function pinnedLaunchPrefix(binary: string): readonly string[] {
  if (!isPinnedTree(binary)) return [];
  return ['sh', '-c', 'PATH="$1${PATH:+:$PATH}"; export PATH; shift; exec "$@"', 'sh', codexPathDirectory(binary)];
}

/**
 * Removes every install folder but `keep`, the one `current` names right now, and `previous` (the generation in use just
 * before this install: wrappers baked at boot and running ferrets still point into it, so the NEXT install sweeps it).
 * Best effort: a leftover only costs disk.
 */
async function sweep(kernel: Pick<KernelPorts, 'roots'>, keep: string, previous: string | undefined): Promise<void> {
  const root = kernel.roots.root('downloads');
  const base = root.resolve(BASE);
  if (!base.ok) return;
  const names = await root.list(base.value).catch(() => [] as readonly string[]);
  const named = await currentFolder(kernel).catch(() => undefined);
  if (named === undefined) return;
  for (const name of names) {
    if (name === keep || name === named || name === previous || !FOLDER.test(name)) continue;
    const old = root.resolve(`${BASE}/${name}`);
    if (old.ok) await root.remove(old.value).catch(() => undefined);
  }
}

/**
 * Installs the pinned Codex for this machine. `accept` is asked about the program inside the NEW tree (the exact version it
 * prints, say) and only a yes publishes it; a no removes the tree and answers with `refusal`. A machine with no pinned release
 * is a plain sentence, never a guess.
 */
export async function installPinnedCodex(
  kernel: Kernel,
  gate: { readonly accept: (candidate: string) => Promise<boolean>; readonly refusal: string },
  releases: readonly PinnedRelease[] = CODEX_RELEASES,
  onBytes?: DownloadProgress,
): Promise<PinnedCodexOutcome> {
  const machine = await kernel.spawn
    .run('uname', ['-sm'], { sealed: true, timeout: seconds(5) })
    .catch(() => undefined);
  const release = machine?.exitCode === 0 ? pickRelease(machine.stdout, releases) : undefined;
  const triple = release === undefined ? undefined : CODEX_TRIPLES[release.target];
  if (release === undefined || triple === undefined)
    return {
      installed: false,
      sentence: 'Ferretry has no pinned Codex release for this machine; install Codex yourself and set its path.',
    };
  const root = kernel.roots.root('downloads');
  const folder = `${CODEX_VERSION}-${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
  const place = (relative: string): FencedPath | undefined => {
    const at = root.resolve(relative);
    return at.ok ? at.value : undefined;
  };
  const stage = place(`${BASE}/${folder}`);
  const candidate = place(binaryIn(folder, triple));
  const current = place(CURRENT);
  if (stage === undefined || candidate === undefined || current === undefined)
    return { installed: false, sentence: 'The Codex install folder could not be placed.' };
  const abandon = async (sentence: string): Promise<PinnedCodexOutcome> => {
    // Best effort: a folder that cannot be removed here is never read (`current` does not name it) and is swept by the next install.
    await root.remove(stage).catch(() => undefined);
    return { installed: false, sentence };
  };
  try {
    await root.makeDirectory(stage, { mode: 0o700 });
    const unpacked = await unpackPinnedArchive(kernel, {
      label: 'Codex',
      pin: release,
      members: [`package/vendor/${triple}`],
      destination: stage,
      strip: 1,
      limits: LIMITS,
      ...(onBytes === undefined ? {} : { onBytes }),
    });
    if (!unpacked.installed) return await abandon(unpacked.sentence);
    if ((await root.lstat(candidate))?.kind !== 'file')
      return await abandon('The Codex release could not be unpacked.');
    if (!(await gate.accept(candidate))) return await abandon(gate.refusal);
  } catch (error) {
    return await abandon(error instanceof Error ? error.message : 'Codex could not be installed.');
  }
  // Read before the publish moves the pointer: this is the generation the sweep must leave in place.
  const previous = await pointerFolder(kernel).catch(() => undefined);
  try {
    // THE publish: every earlier step wrote only into the new folder.
    await root.publish(current, new TextEncoder().encode(`${folder}\n`), { mode: 0o600 });
  } catch (error) {
    // The root renames the pointer into place and only THEN syncs its folder, so a throw may come after the new pointer is
    // already the one in use. What the pointer says now decides; the folder it names is never removed on a guess.
    if ((await currentFolder(kernel).catch(() => undefined)) !== folder)
      return await abandon(error instanceof Error ? error.message : 'Codex could not be installed.');
  }
  await sweep(kernel, folder, previous);
  const binary = await pinnedCodexPath(kernel);
  return binary === undefined
    ? { installed: false, sentence: 'The Codex release could not be unpacked.' }
    : { installed: true, binary };
}
